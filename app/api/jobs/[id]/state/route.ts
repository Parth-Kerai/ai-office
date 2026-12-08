import { loadJobFiles } from "@/lib/agents/team";
import { costByAgent, getClient, getDb, getFlow, getJob, latestOutput, listEvents } from "@/lib/db";
import { testTablesOf, testTablesUsed } from "@/lib/handover/tables";
import { existingJobDir } from "@/lib/package";
import { proposalTierIsCurrent } from "@/lib/render";
import type { Proposal } from "@/lib/schemas/team";
import { keyStatus } from "@/lib/key-checks";
import type { N8nWorkflowInput } from "@/lib/n8n-client";
import { TestRunError, testTrigger } from "@/lib/test-run";
import { isRunning } from "@/lib/orchestrator";
import { recoverInterruptedGo } from "@/lib/self-fix/loop";
import { buildTested } from "@/lib/self-fix/proven";
import { projectsRoot } from "@/lib/project-files";
import path from "node:path";

export const dynamic = "force-dynamic";

/** Everything the UI needs about one job's progress: gate, question, error, log, cost per agent. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = getDb();
  const job = getJob(db, id);
  if (!job) return Response.json({ error: "Job not found" }, { status: 404 });
  // A go that was cut off when the app stopped is ended here, so its card never stays on "Working…".
  recoverInterruptedGo(db, id);
  const flow = getFlow(db, id);
  const client = getClient(db, job.client_id)!;
  // What the n8n buttons need: is there a build, can it be test-run, which payloads exist.
  const files = loadJobFiles(db, id);
  const proposal = latestOutput<Proposal>(db, id, "leo");
  let testable: { ok: true; trigger: "webhook" | "manual" } | { ok: false; reason: string } = { ok: false, reason: "Kai hasn't built a workflow yet." };
  if (files.build) {
    try {
      testable = { ok: true, trigger: testTrigger(files.build.workflow as N8nWorkflowInput).kind };
    } catch (err) {
      testable = { ok: false, reason: err instanceof TestRunError ? err.message : "This workflow can't be test-run." };
    }
  }
  return Response.json({
    hasBuild: files.build !== null,
    hasFiles: existingJobDir(client.slug, job.id) !== null,
    proposal: proposal ? { tierIsCurrent: proposalTierIsCurrent(proposal) } : null,
    n8n: flow.n8n ?? null,
    testRun: flow.testRun ?? null,
    // Kai's check of every step (the owner's list, the address to paste) and the self-fix loop.
    handover: flow.handover ?? null,
    // The job's own data tables in n8n (made by the office, or the owner's own that nothing else uses): names only.
    tables: (flow.tables ?? []).map((t) => ({ name: t.name, made: t.made })),
    // Every "[TEST]" table the office made for this job's test copies that is still in n8n: names only. The owner deletes old ones by hand.
    testTables: testTablesOf(flow),
    // Tables the office made for its tests that another workflow uses now: shown with "do not delete".
    testTablesUsed: testTablesUsed(flow),
    selfFix: { available: keyStatus(process.env).N8N_MCP_TOKEN, ask: flow.testAsk ?? null, answered: flow.testSetup ?? null, state: flow.selfFix ?? null },
    // The finish line: the tested build in the real workflow (or why not yet), and the go-live list.
    finish: flow.finish ?? null,
    // "Fix or change this job": the owner's last change request and where it stands.
    change: flow.change ?? null,
    // Is the job's build the one its tests passed on? Push asks first when it is not.
    tested: buildTested(db, id),
    testable,
    payloads: (files.qa?.payloads ?? []).map((p) => ({ fileName: p.fileName, description: p.description })),
    ownerEmailSet: keyStatus(process.env).OWNER_TEST_EMAIL,
    testSheetSet: keyStatus(process.env).TEST_SHEET_ID,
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
