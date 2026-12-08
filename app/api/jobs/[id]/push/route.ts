import { getDb, getJob } from "@/lib/db";
import { prepareSave, stillOpen } from "@/lib/handover/save";
import { forbidden, isSameOrigin } from "@/lib/http";
import { n8nFromEnv } from "@/lib/n8n-client";
import { N8nError, pushJobToN8n } from "@/lib/n8n-jobs";
import { publish } from "@/lib/orchestrator";
import { NOT_TESTED_NOTE, buildTested } from "@/lib/self-fix/proven";

export const dynamic = "force-dynamic";

/**
 * "Push to my n8n": creates the workflow(s) inactive and confirms they saved.
 * A build that the office tested or changed and that did not pass its tests
 * is only pushed when the owner said "push it anyway" (`untested: true`):
 * the button asks first, and the server does not rely on the button.
 *
 * Before the workflow is saved, the data tables it declares are made where
 * they do not exist yet, and Kai's check of every step runs again against
 * n8n as it is now, so every table, file, login and ID that can be filled in
 * is filled in (lib/handover/save.ts; the owner's request of 2026-12-08).
 *
 * While something is still open after that (an empty setting, a stand-in, a
 * login or a thing that does not exist), nothing is pushed and the owner is
 * shown the list. It is pushed as it is only when the owner said "save
 * anyway" (`unfilled`: how many open things they were shown).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as { untested?: unknown; unfilled?: unknown } | null;
  if (buildTested(db, id) === "not_passed" && body?.untested !== true) {
    return Response.json({ error: `${NOT_TESTED_NOTE} Nothing was pushed.`, notTested: true }, { status: 409 });
  }
  try {
    const client = n8nFromEnv();
    const prepared = await prepareSave(db, id, client, (e) => publish(id, e));
    // What the check filled in just now makes this a build the tests have not seen: the owner is asked, as for any untested build.
    if (buildTested(db, id) === "not_passed" && body?.untested !== true) {
      return Response.json({ error: `The check filled in new values just now, so this is no longer exactly the build the tests passed on. ${NOT_TESTED_NOTE} Nothing was pushed.`, notTested: true, prepared }, { status: 409 });
    }
    const stop = stillOpen(prepared, body?.unfilled);
    if (stop) return Response.json({ error: stop, unfilled: true, prepared }, { status: 409 });
    return Response.json({ ...(await pushJobToN8n(db, id, client)), prepared });
  } catch (err) {
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
}
