import { getDb, getJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { n8nFromEnv } from "@/lib/n8n-client";
import { N8nError, pushJobToN8n } from "@/lib/n8n-jobs";

export const dynamic = "force-dynamic";

/** "Push to my n8n": creates the workflow(s) inactive and confirms they saved. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  try {
    return Response.json(await pushJobToN8n(db, id, n8nFromEnv()));
  } catch (err) {
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
}
