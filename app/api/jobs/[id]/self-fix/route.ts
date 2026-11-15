import { z } from "zod";
import { anthropicStreamer } from "@/lib/agents/llm";
import { getDb, getFlow, getJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { n8nFromEnv } from "@/lib/n8n-client";
import { N8nError, TestRunError, ownerTestEmail, testSheet } from "@/lib/n8n-jobs";
import { N8nMcpError, mcpFromEnv } from "@/lib/n8n-mcp";
import { isRunning } from "@/lib/orchestrator";
import { CHANGE_NOTE_MAX, CHANGE_NOTE_MIN } from "@/lib/job-tools";
import { RebuildError } from "@/lib/rebuild";
import { ChangeError, startChange, testThenFinish } from "@/lib/self-fix/change";
import { FinishError, finishJob, rollbackFinish } from "@/lib/self-fix/finish";
import { SelfFixError, answerAsk, needsAnswers, prepareAsk, raiseLoopLimit, recoverInterruptedGo } from "@/lib/self-fix/loop";

export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("answer"), allowWrites: z.boolean(), channels: z.record(z.string(), z.string().nullable()) }),
  // The finish line. `approve`: yes to changing a workflow that is switched on or was changed by hand. `create`: make the real workflow.
  z.object({ action: z.literal("finish"), approve: z.boolean().optional(), create: z.boolean().optional() }),
  z.object({ action: z.literal("rollback") }),
  // The owner adds US$1.00 to this job's testing limit (inside the job's cost cap). Nothing is spent by it.
  z.object({ action: z.literal("raise_limit") }),
  // "Fix or change this job": the owner's note. Kai changes his build with it, Rosa reviews, then the tests run by themselves.
  z.object({ action: z.literal("change"), note: z.string().trim().min(CHANGE_NOTE_MIN).max(CHANGE_NOTE_MAX) }),
]);

/**
 * "Test and fix": the office runs the job's tests in n8n by itself and fixes
 * what fails (lib/self-fix/loop.ts). "start" first asks, once per job, what
 * tests may write and where message steps may send; "answer" keeps the
 * owner's answers. The loop then runs in the background; its progress is
 * part of the job's state. Only ever a switched-off [TEST] copy is run or
 * changed in n8n.
 *
 * "change" ("Fix or change this job") first has Kai change the build with
 * the owner's note and Rosa review it (lib/self-fix/change.ts), and then
 * runs the same loop. It needs everything the loop needs, checked before
 * anything is paid for.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const db = getDb();
  const job = getJob(db, id);
  if (!job) return Response.json({ error: "Job not found" }, { status: 404 });
  try {
    if (body.data.action === "answer") {
      return Response.json({ setup: answerAsk(db, id, { allowWrites: body.data.allowWrites, channels: body.data.channels }) });
    }
    if (job.status !== "done") throw new SelfFixError("The office tests and fixes by itself once a job is finished.");
    recoverInterruptedGo(db, id); // a go cut off by a restart never blocks the next one
    if (isRunning(id)) throw new SelfFixError("The team is still working on this job.");
    if (body.data.action === "raise_limit") return Response.json({ limitUsd: raiseLoopLimit(db, id) });
    if (body.data.action === "finish") return Response.json({ finish: await finishJob(db, id, n8nFromEnv(), { approve: body.data.approve === true, create: body.data.create === true }) });
    if (body.data.action === "rollback") return Response.json({ finish: await rollbackFinish(db, id, n8nFromEnv()) });
    const mcp = mcpFromEnv(); // throws with the exact clicks when the token is missing
    const client = n8nFromEnv();
    const ownerEmail = ownerTestEmail();
    const deps = { client, mcp, ownerEmail, sheet: testSheet(db, id) ?? null, tools: mcp };
    if (body.data.action === "change") {
      // Runs on in the server (a rebuild, then the tests); where it stands is saved on the job as `change`.
      void startChange(db, id, anthropicStreamer, body.data.note, deps).catch(() => {});
      return Response.json({ started: true });
    }
    if (!getFlow(db, id).testAsk) await prepareAsk(db, id, mcp);
    const flow = getFlow(db, id);
    if (needsAnswers(flow)) return Response.json({ needsAnswers: true, ask: flow.testAsk });
    // Runs on in the server; what it does is saved on the job and sent over the job's event stream.
    // All tests pass: the finish line. Without the owner's click it only ever changes a real workflow that is
    // switched off and untouched since the office saved it; anything else waits for the owner (see finishJob).
    void testThenFinish(db, id, anthropicStreamer, deps).catch(() => {});
    return Response.json({ started: true });
  } catch (err) {
    if (err instanceof SelfFixError || err instanceof ChangeError || err instanceof RebuildError || err instanceof FinishError || err instanceof TestRunError || err instanceof N8nMcpError) return Response.json({ error: err.message }, { status: 409 });
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
}
