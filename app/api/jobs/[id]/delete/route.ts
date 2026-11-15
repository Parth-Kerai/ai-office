import { z } from "zod";
import { getDb, getJob } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { DeleteError, deleteJob, deletePreview } from "@/lib/job-delete";
import { N8nError, n8nFromEnv, type N8nClient } from "@/lib/n8n-client";

export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("office") }),
  // The exact list the owner was shown, and the ones of it shown as switched on (the second warning).
  z.object({ mode: z.literal("office_and_n8n"), workflows: z.array(z.string().min(1)).max(50), switchedOn: z.array(z.string().min(1)).max(50) }),
]);

function client(): { client: N8nClient | null; reason: string } {
  try {
    return { client: n8nFromEnv(), reason: "" };
  } catch (err) {
    return { client: null, reason: err instanceof Error ? err.message : "n8n is not set up." };
  }
}

/**
 * What "Delete" would do, before anything is deleted: the job, whether its
 * client goes too, and the n8n workflows the office has on this job's record,
 * read from n8n as they are now. Read-only.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  const n8n = client();
  return Response.json(await deletePreview(db, id, n8n.client, n8n.reason));
}

/**
 * Deletes a finished job (lib/job-delete.ts): from the office only, or from
 * the office and n8n. A backup is saved first; real workflows are archived,
 * never deleted for good; only workflows on this job's own record are named.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  try {
    // "Office only" never contacts n8n: it is not even given the line to it.
    return Response.json(await deleteJob(db, id, body.data, body.data.mode === "office" ? null : client().client));
  } catch (err) {
    if (err instanceof DeleteError) return Response.json({ error: err.message }, { status: 409 });
    if (err instanceof N8nError) return Response.json({ error: `${err.message} Nothing was deleted.` }, { status: 502 });
    throw err;
  }
}
