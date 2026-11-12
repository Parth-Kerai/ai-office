import { z } from "zod";
import { anthropicStreamer } from "@/lib/agents/llm";
import { getDb, getJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { ActionError, answerQuestion } from "@/lib/orchestrator";

export const dynamic = "force-dynamic";

const Body = z.object({ text: z.string().trim().min(1).max(4000) });

/** The owner answers the question an agent asked; the pipeline resumes. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Type an answer first." }, { status: 400 });
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  try {
    answerQuestion(db, id, anthropicStreamer, body.data.text);
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof ActionError) return Response.json({ error: err.message }, { status: 409 });
    throw err;
  }
}
