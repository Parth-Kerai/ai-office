import { anthropicStreamer } from "@/lib/agents/llm";
import { getDb, getJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { ActionError, resumeJob } from "@/lib/orchestrator";

export const dynamic = "force-dynamic";

/** Continue the pipeline after a failure, an app restart, or a raised cost cap. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  try {
    resumeJob(db, id, anthropicStreamer);
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof ActionError) return Response.json({ error: err.message }, { status: 409 });
    throw err;
  }
}
