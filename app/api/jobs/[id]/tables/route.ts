import { z } from "zod";
import { loadJobFiles } from "@/lib/agents/team";
import { getDb, getJob } from "@/lib/db";
import { makeMissingTables } from "@/lib/handover/save";
import { forbidden, isSameOrigin } from "@/lib/http";
import { N8nError, n8nFromEnv } from "@/lib/n8n-client";
import { publish } from "@/lib/orchestrator";

export const dynamic = "force-dynamic";

/**
 * The exact list the owner said yes to: each table's name, its columns with
 * their kinds, and the number of first rows. The limits are those of a table
 * a build may declare (lib/schemas/team.ts), with room for the longer name a
 * job's own table gets.
 */
const Body = z.object({
  tables: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        columns: z.array(z.object({ name: z.string().min(1).max(63), type: z.string().min(1).max(20) })).min(1).max(500),
        rows: z.number().int().min(0).max(50),
      }),
    )
    .min(1)
    .max(20),
});

/**
 * "Create missing tables" (the owner's request of 2026-12-08): the data
 * tables the last check offered are made in the owner's n8n now, and every
 * step is checked again right away, so each new table is filled into every
 * step that names it. No workflow is saved, here or in n8n.
 *
 * The request names exactly what the owner was shown before saying yes. The
 * server reads n8n again, and when what it would make now is not exactly
 * that list it makes nothing (lib/handover/save.ts); it does not rely on the
 * button. It only ever makes NEW tables: nothing is changed, renamed or
 * deleted, and no row is read. Free: no AI call.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  if (!loadJobFiles(db, id).build) return Response.json({ error: "Kai hasn't built a workflow yet." }, { status: 409 });
  try {
    const prepared = await makeMissingTables(db, id, n8nFromEnv(), body.data.tables, (e) => publish(id, e));
    // Nothing was made (the list changed, the team is at work, n8n could not be asked): said as plainly as a failure.
    if (!prepared.checked) return Response.json({ error: prepared.why, prepared }, { status: 409 });
    return Response.json({ prepared });
  } catch (err) {
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
}
