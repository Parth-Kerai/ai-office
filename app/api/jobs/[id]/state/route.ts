import { costByAgent, getClient, getDb, getFlow, getJob, listEvents } from "@/lib/db";
import { isRunning } from "@/lib/orchestrator";
import { projectsRoot } from "@/lib/project-files";
import path from "node:path";

export const dynamic = "force-dynamic";

/** Everything the UI needs about one job's progress: gate, question, error, log, cost per agent. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = getDb();
  const job = getJob(db, id);
  if (!job) return Response.json({ error: "Job not found" }, { status: 404 });
  const flow = getFlow(db, id);
  const client = getClient(db, job.client_id)!;
  return Response.json({
    job: { id: job.id, stage: job.stage, status: job.status, cost_usd: job.cost_usd, cost_cap_usd: job.cost_cap_usd, title: job.title },
    running: isRunning(id),
    gate: flow.gate,
    question: flow.question,
    error: flow.error,
    qaLoops: flow.qaLoops,
    events: listEvents(db, id).slice(-200),
    costs: costByAgent(db, id),
    folder: path.join(/*turbopackIgnore: true*/ projectsRoot(), client.slug, job.id),
  });
}
