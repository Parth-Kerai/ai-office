import { loadJobFiles } from "@/lib/agents/team";
import { getDb, getJob } from "@/lib/db";
import { checkAgain } from "@/lib/handover/save";
import { forbidden, isSameOrigin } from "@/lib/http";
import { publish } from "@/lib/orchestrator";

export const dynamic = "force-dynamic";

/**
 * "Check again" (the owner's request of 2026-12-08): Kai's check of every
 * step, against n8n as it is now. What exists today is filled in, also what
 * did not exist yet when the team built, and the list of what is still open
 * is written again.
 *
 * It is free (no AI) and it only reads n8n: it makes no table and saves no
 * workflow there. The job's build may change (a name gets its real ID), so
 * it is a request that changes something in the office, and is checked like one.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  if (!loadJobFiles(db, id).build) return Response.json({ error: "Kai hasn't built a workflow yet." }, { status: 409 });
  const prepared = await checkAgain(db, id, (e) => publish(id, e));
  // A check that could not run is said as plainly as one that failed.
  if (!prepared.checked) return Response.json({ error: prepared.why, prepared }, { status: 409 });
  return Response.json({ prepared });
}
