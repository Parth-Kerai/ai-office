import { forbidden, isSameOrigin } from "@/lib/http";
import { N8nError, n8nFromEnv } from "@/lib/n8n-client";
import { newRunsMemo, readRecentRuns } from "@/lib/studio/runs";

export const dynamic = "force-dynamic";

// One memo per server process: the wall screens of every open tab share one answer from n8n.
const memo = newRunsMemo();

/**
 * The newest runs in the owner's n8n, for the wall screens of the 3D office. Read-only:
 * it lists runs (name of the workflow, n8n's status, start time) and never opens a run's data.
 */
export async function GET(req: Request) {
  if (!isSameOrigin(req)) return forbidden();
  try {
    return Response.json({ runs: await readRecentRuns(n8nFromEnv(), memo) });
  } catch (err) {
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
}
