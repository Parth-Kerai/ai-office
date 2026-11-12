import { getDb, getJob, updateJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { transition, TransitionError, type JobState } from "@/lib/job-state";

export const dynamic = "force-dynamic";

/** Owner approves Maya's brief → job moves to Requirements (Arjun, Phase 3). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const db = getDb();
  const job = getJob(db, id);
  if (!job) return Response.json({ error: "Job not found" }, { status: 404 });
  try {
    const next = transition(job as unknown as JobState, { type: "brief_approved" });
    updateJob(db, id, { stage: next.stage, status: next.status });
    return Response.json({ ok: true, stage: next.stage });
  } catch (err) {
    if (err instanceof TransitionError) return Response.json({ error: err.message }, { status: 409 });
    throw err;
  }
}
