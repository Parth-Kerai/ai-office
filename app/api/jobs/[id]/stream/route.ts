import type { OfficeEvent } from "@/lib/agents/runner";
import { getDb, getJob } from "@/lib/db";
import { subscribe } from "@/lib/orchestrator";
import { sseFromSubscription } from "@/lib/sse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Live progress of the team on this job (Server-Sent Events). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!getJob(getDb(), id)) return Response.json({ error: "Job not found" }, { status: 404 });
  return sseFromSubscription<OfficeEvent>(req, (emit) => subscribe(id, emit));
}
