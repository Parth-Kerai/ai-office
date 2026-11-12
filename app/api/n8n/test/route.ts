import { checkN8n } from "@/lib/key-checks";
import { forbidden, isSameOrigin } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return forbidden();
  const result = await checkN8n(process.env);
  return Response.json({ result });
}
