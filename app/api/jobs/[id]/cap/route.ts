import { z } from "zod";
import { getDb, getJob, updateJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { transition, TransitionError, type JobState } from "@/lib/job-state";

export const dynamic = "force-dynamic";

const Body = z.object({ capUsd: z.number().finite().positive() });

/** Raises the job's cost cap (un-pauses a job stopped by the cap). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "capUsd must be a positive number" }, { status: 400 });
  const db = getDb();
  const job = getJob(db, id);
  if (!job) return Response.json({ error: "Job not found" }, { status: 404 });
  try {
    const next = transition(job as unknown as JobState, { type: "cap_raised", newCapUsd: body.data.capUsd });
    updateJob(db, id, { cost_cap_usd: next.cost_cap_usd, status: next.status });
    return Response.json({ ok: true, cost_cap_usd: next.cost_cap_usd, status: next.status });
  } catch (err) {
    if (err instanceof TransitionError) return Response.json({ error: err.message }, { status: 409 });
    throw err;
  }
}
