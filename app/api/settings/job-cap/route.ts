import { getDb, setDefaultJobCap } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { checkJobCap } from "@/lib/job-cap";

export const dynamic = "force-dynamic";

/**
 * Saves "Spending cap for new jobs" (Settings, both offices). It decides only where jobs started from now on
 * begin: no existing job's cap changes here. Body: `{ capUsd: number }`, US$1 to US$50.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return forbidden();
  const body = (await req.json().catch(() => null)) as { capUsd?: unknown } | null;
  const c = checkJobCap(body?.capUsd);
  if (!c.ok) return Response.json({ error: c.error }, { status: 400 });
  const capUsd = setDefaultJobCap(getDb(), c.usd);
  return Response.json({ ok: true, capUsd });
}
