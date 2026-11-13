import { forbidden, isSameOrigin } from "@/lib/http";
import { checkNow, hanaOverview } from "@/lib/hana/service";

export const dynamic = "force-dynamic";

/** "Check now": one read-only pass over the owner's n8n workflows and executions. */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return forbidden();
  const result = await checkNow();
  return Response.json({ result, overview: hanaOverview() });
}
