import { z } from "zod";
import { anthropicStreamer } from "@/lib/agents/llm";
import { getDb, getFlow, getJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { n8nFromEnv } from "@/lib/n8n-client";
import { N8nError, TestRunError, ownerTestEmail, testSheet } from "@/lib/n8n-jobs";
import { N8nMcpError, mcpFromEnv } from "@/lib/n8n-mcp";
import { isRunning, publish } from "@/lib/orchestrator";
import { FinishError, finishJob, rollbackFinish } from "@/lib/self-fix/finish";
import { SelfFixError, answerAsk, needsAnswers, prepareAsk, runSelfFix } from "@/lib/self-fix/loop";

export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("answer"), allowWrites: z.boolean(), channels: z.record(z.string(), z.string().nullable()) }),
  // The finish line. `approve`: yes to changing a workflow that is switched on or was changed by hand. `create`: make the real workflow.
  z.object({ action: z.literal("finish"), approve: z.boolean().optional(), create: z.boolean().optional() }),
  z.object({ action: z.literal("rollback") }),
]);

/**
 * "Test and fix": the office runs the job's tests in n8n by itself and fixes
 * what fails (lib/self-fix/loop.ts). "start" first asks, once per job, what
 * tests may write and where message steps may send; "answer" keeps the
 * owner's answers. The loop then runs in the background; its progress is
 * part of the job's state. Only ever a switched-off [TEST] copy is run or
 * changed in n8n.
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
    if (isRunning(id)) throw new SelfFixError("The team is still working on this job.");
    if (body.data.action === "finish") return Response.json({ finish: await finishJob(db, id, n8nFromEnv(), { approve: body.data.approve === true, create: body.data.create === true }) });
    if (body.data.action === "rollback") return Response.json({ finish: await rollbackFinish(db, id, n8nFromEnv()) });
    const mcp = mcpFromEnv(); // throws with the exact clicks when the token is missing
    const client = n8nFromEnv();
    const ownerEmail = ownerTestEmail();
    if (!getFlow(db, id).testAsk) await prepareAsk(db, id, mcp);
    const flow = getFlow(db, id);
    if (needsAnswers(flow)) return Response.json({ needsAnswers: true, ask: flow.testAsk });
    // Runs on in the server; what it does is saved on the job and sent over the job's event stream.
    void runSelfFix(db, id, anthropicStreamer, { client, mcp, ownerEmail, sheet: testSheet(db, id) ?? null, tools: mcp })
      // All tests pass: the finish line. Without the owner's click it only ever changes a real workflow that is
      // switched off and untouched since the office saved it; anything else waits for the owner (see finishJob).
      .then((state) => (state.status === "passed" ? finishJob(db, id, client) : null))
      .then((finish) => { if (finish) publish(id, { type: "job", message: finish.status === "applied" ? "The tested build is in your real workflow. Your go-live list is ready." : "All tests pass. The real workflow was not changed: see the finish line." }); })
      .catch(() => {});
    return Response.json({ started: true });
  } catch (err) {
    if (err instanceof SelfFixError || err instanceof FinishError || err instanceof TestRunError || err instanceof N8nMcpError) return Response.json({ error: err.message }, { status: 409 });
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
}
