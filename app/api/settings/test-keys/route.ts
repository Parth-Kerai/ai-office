import { checkAllKeys } from "@/lib/key-checks";
import { forbidden, isSameOrigin } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Tests every key. Response contains OK/FAILED + advice only, never key values. */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return forbidden();
  const results = await checkAllKeys(process.env);
  return Response.json({ results });
}
