import { anthropicStreamer } from "@/lib/agents/llm";
import { getDb, getJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { ActionError, redoProposal } from "@/lib/orchestrator";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Leo writes the proposal again with the current price list. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  try {
    return Response.json({ ok: true, message: await redoProposal(db, id, anthropicStreamer) });
  } catch (err) {
    if (err instanceof ActionError) return Response.json({ error: err.message }, { status: 409 });
    throw err;
  }
}
