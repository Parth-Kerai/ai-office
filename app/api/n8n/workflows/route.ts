import { listExamples } from "@/lib/examples";
import { N8nError, n8nFromEnv } from "@/lib/n8n-client";

export const dynamic = "force-dynamic";

/** Workflows in the owner's n8n (to pick an example from), plus what is already imported. */
export async function GET() {
  try {
    const client = n8nFromEnv();
    const workflows: Array<{ id: string; name: string; active: boolean; nodeCount: number }> = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await client.listWorkflows({ limit: 100, cursor });
      for (const w of res.data) if ((w as { isArchived?: boolean }).isArchived !== true) workflows.push({ id: w.id, name: w.name, active: w.active === true, nodeCount: w.nodes?.length ?? 0 });
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    return Response.json({ workflows, examples: listExamples() });
  } catch (err) {
    if (err instanceof N8nError) return Response.json({ error: err.message, examples: listExamples() }, { status: 502 });
    throw err;
  }
}
