import { getDb, getJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { n8nFromEnv } from "@/lib/n8n-client";
import { N8nError, pushJobToN8n } from "@/lib/n8n-jobs";
import { NOT_TESTED_NOTE, buildTested } from "@/lib/self-fix/proven";

export const dynamic = "force-dynamic";

/**
 * "Push to my n8n": creates the workflow(s) inactive and confirms they saved.
 * A build that the office tested or changed and that did not pass its tests
 * is only pushed when the owner said "push it anyway" (`untested: true`):
 * the button asks first, and the server does not rely on the button.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as { untested?: unknown } | null;
  if (buildTested(db, id) === "not_passed" && body?.untested !== true) {
    return Response.json({ error: `${NOT_TESTED_NOTE} Nothing was pushed.`, notTested: true }, { status: 409 });
  }
  try {
    return Response.json(await pushJobToN8n(db, id, n8nFromEnv()));
  } catch (err) {
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
}
