import { z } from "zod";
import { saveExample } from "@/lib/examples";
import { forbidden, isSameOrigin } from "@/lib/http";
import { N8nError, n8nFromEnv } from "@/lib/n8n-client";

export const dynamic = "force-dynamic";

const Body = z.object({ workflowId: z.string().min(1).max(64) });

/** "Import my example": saves one of the owner's workflows into /knowledge/examples and updates the node catalog. */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return forbidden();
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Pick a workflow to import." }, { status: 400 });
  try {
    const wf = await n8nFromEnv().getWorkflow(body.data.workflowId);
    return Response.json(saveExample(wf));
  } catch (err) {
    if (err instanceof N8nError) return Response.json({ error: err.message }, { status: 502 });
    throw err;
  }
}
