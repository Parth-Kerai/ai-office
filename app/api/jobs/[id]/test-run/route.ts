import { z } from "zod";
import { getDb, getJob } from "@/lib/db";
import { prepareSave, stillOpen } from "@/lib/handover/save";
import { forbidden, isSameOrigin } from "@/lib/http";
import { n8nFromEnv } from "@/lib/n8n-client";
import { N8nError, TestRunError, createTestCopy, ownerTestEmail, runTest } from "@/lib/n8n-jobs";
import { publish } from "@/lib/orchestrator";

export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [
  // `unfilled`: the owner said "upload anyway" although that many things were still open.
  z.object({ action: z.literal("create"), unfilled: z.number().int().min(1).max(10_000).optional() }),
  z.object({ action: z.literal("run"), test: z.string().min(1).max(120) }),
]);

/**
 * Test run. "create" uploads the safe [TEST] copy (inactive). "run" sends one
 * sample payload (webhook trigger) or reads the latest manual run, and
 * returns pass/fail. One test at a time per job.
 */
const busy = new Set<string>();

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  if (busy.has(id)) return Response.json({ error: "A test is already running for this job." }, { status: 409 });
  busy.add(id);
  try {
    const email = ownerTestEmail();
    const client = n8nFromEnv();
    if (body.data.action === "create") {
      // As before any save to n8n: the tables the build declares are made, and everything that can be filled in is filled in.
      const prepared = await prepareSave(db, id, client, (e) => publish(id, e));
      // While something is still open, nothing is uploaded unless the owner said so.
      const stop = stillOpen(prepared, body.data.unfilled);
      if (stop) return Response.json({ error: stop, unfilled: true, prepared }, { status: 409 });
      return Response.json({ testRun: await createTestCopy(db, id, client, email), prepared });
    }
    return Response.json({ result: await runTest(db, id, client, email, body.data.test) });
  } catch (err) {
    if (err instanceof TestRunError) return Response.json({ error: err.message }, { status: 409 });
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  } finally {
    busy.delete(id);
  }
}
