/**
 * npm run drill -- --job <job id> --fault <tab|test-sheet|field> [--budget 0.50]
 *
 * A fault drill for "Test and fix": one thing is broken on purpose and the
 * REAL loop is left to find it, explain it and fix it (or to stop and say
 * that only you can), against your real n8n and with the real AI. It costs
 * money: the AI calls of Rosa and Kai. `--budget` is the most this drill may
 * spend (US dollars, default 0.50); the job's cost cap in the scratch copy is
 * set to exactly that much more, so the loop pauses there.
 *
 * What it touches, and what it never touches:
 * - It works on a scratch COPY of the office database in a temporary folder.
 *   The real database, the real job, its folder and its costs are not changed.
 * - The scratch job has no real workflow on its record, and the finish line
 *   is never called: the job's real workflow in n8n cannot be reached.
 * - In n8n it makes ONE new workflow, a switched-off [TEST] copy of its own,
 *   runs it, and deletes it at the end. The job's own [TEST] copy is not used.
 * - Test emails go to your own address; sheet rows go to the test sheet's tab.
 * - The office's "Can't do yet" list and lessons are written to the scratch
 *   copy only; what they would have been is printed.
 * - It refuses any job of a client named BrightPath (the owner's rule).
 *
 * The faults (written for a workflow like the Sunrise Cafe enquiry form):
 *   tab         the sheet step points at a tab that does not exist
 *   test-sheet  the test spreadsheet itself does not exist (a "not found"
 *               at run time, where the tests really write)
 *   field       a step reads a form field under a name in the wrong capitals
 */
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "dotenv";
import { anthropicStreamer } from "../lib/agents/llm";
import { loadJobFiles } from "../lib/agents/team";
import { getClient, getFlow, getJob, insertRun, listEvents, openDb, setFlow, updateJob } from "../lib/db";
import { isLive, n8nFromEnv } from "../lib/n8n-client";
import { ownerTestEmail, testSheet } from "../lib/n8n-jobs";
import { mcpFromEnv } from "../lib/n8n-mcp";
import type { Build } from "../lib/schemas/team";
import { runSelfFix } from "../lib/self-fix/loop";
import type { TestSheet } from "../lib/test-run";

config({ path: ".env", quiet: true });

type Step = Build["workflow"]["nodes"][number];
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const mark = randomBytes(3).toString("hex");

interface Fault {
  what: string;
  /** Breaks the scratch build. Returns what was changed, or throws when this workflow has no such step. */
  apply(build: Build): string;
  /** The test sheet the loop is told to use (default: the job's own test tab). */
  sheet?(real: TestSheet | null): TestSheet | null;
  /** After the go: is the broken thing right again in the scratch build? */
  repaired(build: Build): string;
}
const sheetStep = (b: Build): Step => {
  const n = b.workflow.nodes.find((x) => x.type === "n8n-nodes-base.googleSheets");
  if (!n) throw new Error("This workflow has no Google Sheets step, so this fault does not apply to it.");
  return n;
};
const FAULTS: Record<string, Fault> = {
  tab: {
    what: 'The sheet step points at a tab that does not exist ("Enquiries 2027").',
    apply(b) {
      const n = sheetStep(b);
      const before = JSON.stringify(n.parameters.sheetName);
      n.parameters.sheetName = { __rl: true, mode: "name", value: "Enquiries 2027" };
      return `"${n.name}": sheetName ${before} -> ${JSON.stringify(n.parameters.sheetName)}`;
    },
    repaired: (b) => `sheetName is now ${JSON.stringify(sheetStep(b).parameters.sheetName)}`,
  },
  "test-sheet": {
    what: "The test spreadsheet the tests write to does not exist (as when TEST_SHEET_ID is wrong, or the sheet was deleted or is not shared with the login).",
    apply: () => "The build is not changed. The loop is told to use a test spreadsheet that does not exist.",
    sheet: (real) => (real ? { id: `drill-no-such-spreadsheet-${mark}`, tab: real.tab } : null),
    repaired: () => "Nothing in the build was broken, so there is nothing to repair.",
  },
  field: {
    what: 'A step reads the form field "phone" in small letters; the form calls it "Phone".',
    apply(b) {
      for (const n of b.workflow.nodes) {
        const list = (n.parameters as { assignments?: { assignments?: Array<{ name?: string; value?: unknown }> } }).assignments?.assignments ?? [];
        const a = list.find((x) => typeof x.value === "string" && x.value.includes("$json.Phone"));
        if (!a) continue;
        const before = String(a.value);
        a.value = before.replace("$json.Phone", "$json.phone");
        return `"${n.name}": ${a.name} ${JSON.stringify(before)} -> ${JSON.stringify(a.value)}`;
      }
      throw new Error('No step reads "$json.Phone", so this fault does not apply to this workflow.');
    },
    repaired: (b) => (JSON.stringify(b.workflow).includes("$json.phone") ? 'The build still reads "$json.phone".' : 'The build reads "$json.Phone" again.'),
  },
};

async function main() {
  const jobId = arg("job");
  const fault = FAULTS[arg("fault") ?? ""];
  const budget = Number(arg("budget") ?? "0.5");
  if (!jobId || !fault || !(budget > 0 && budget <= 1.5)) {
    console.log("Usage: npm run drill -- --job <job id> --fault <tab|test-sheet|field> [--budget 0.50]   (budget in US dollars, at most 1.50)");
    process.exit(2);
  }
  const realFile = process.env.DB_PATH || path.join(process.cwd(), "data", "ai-office.db");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-drill-"));
  process.env.PROJECTS_DIR = path.join(tmp, "projects");
  process.env.CANT_DO_FILE = ""; // the real "Can't do yet" list is not rewritten from a scratch copy
  const scratchFile = path.join(tmp, "scratch.db");
  const real = new Database(realFile, { readonly: true });
  const realRow = () => real.prepare("SELECT cost_usd, updated_at, state_json FROM jobs WHERE id = ?").get(jobId) as { cost_usd: number; updated_at: string; state_json: string } | undefined;
  const realBefore = realRow();
  if (!realBefore) throw new Error("Job not found.");
  await real.backup(scratchFile);

  const db = openDb(scratchFile);
  const job = getJob(db, jobId)!;
  const client = getClient(db, job.client_id)!;
  if (/bright\s*path/i.test(client.name)) throw new Error("Refused: no drill is ever run on a BrightPath job.");
  if (job.status !== "done") throw new Error("The drill needs a finished job.");
  const n8n = n8nFromEnv();
  const mcp = mcpFromEnv();
  const realFlow = JSON.parse(realBefore.state_json) as { n8n?: { workflowId?: string }; testRun?: { workflowId?: string } };
  const realWorkflow = realFlow.n8n?.workflowId ? await n8n.getWorkflow(realFlow.n8n.workflowId).catch(() => null) : null;
  const realVersion = realWorkflow ? `${realWorkflow.versionId} | last changed ${realWorkflow.updatedAt} | switched on: ${isLive(realWorkflow)}` : "(no real workflow in n8n)";

  // ---- the scratch job: no real workflow on its record, no [TEST] copy of the real job, a cap of exactly the budget ----
  const flow = getFlow(db, jobId);
  delete flow.n8n;
  delete flow.earlierPushes;
  delete flow.testRun;
  delete flow.finish;
  delete flow.selfFix;
  delete flow.change;
  setFlow(db, jobId, flow);
  updateJob(db, jobId, { cost_cap_usd: Number((job.cost_usd + budget).toFixed(4)) });
  const build = structuredClone(loadJobFiles(db, jobId).build!);
  const changed = fault.apply(build);
  insertRun(db, { job_id: jobId, agent_id: "kai", status: "done", summary: "(drill) the build, broken on purpose", output_json: JSON.stringify(build, null, 2), finished_at: new Date().toISOString() });
  const realSheet = testSheet(db, jobId) ?? null;
  const sheet = fault.sheet ? fault.sheet(realSheet) : realSheet;
  const lessonsBefore = (db.prepare("SELECT COUNT(*) AS n FROM hana_lessons").get() as { n: number }).n;
  const started = new Date().toISOString();

  console.log(`\nFAULT DRILL on a scratch copy of "${job.title}" (${client.name})`);
  console.log(`Fault: ${fault.what}`);
  console.log(`What was broken: ${changed}`);
  console.log(`Most this drill may spend: US$${budget.toFixed(2)}. Your real job, its folder and its real workflow are not touched.\n`);

  // The loop's own lines, as the office's bottom bar would show them.
  let shown = 0;
  const lines = () => {
    const all = listEvents(db, jobId).filter((e) => e.created_at >= started);
    for (const e of all.slice(shown)) console.log(`  ${e.created_at.slice(11, 19)}  ${e.agent_id.padEnd(5)} ${e.message.replace(/\s+/g, " ").slice(0, 330)}`);
    shown = all.length;
  };
  const ticker = setInterval(lines, 3_000);
  let copyId: string | undefined;
  try {
    const state = await runSelfFix(db, jobId, anthropicStreamer, { client: n8n, mcp, ownerEmail: ownerTestEmail(), sheet, tools: mcp });
    clearInterval(ticker);
    lines();
    copyId = getFlow(db, jobId).testRun?.workflowId;

    console.log(`\n=== HOW IT ENDED: ${state.status.toUpperCase()}`);
    console.log(state.summary);
    for (const t of state.tries) {
      console.log(`\n- ${t.status.toUpperCase()} ${t.test}, run ${t.run}${t.executionId ? ` (n8n run ${t.executionId})` : ""}${t.status === "pass" ? "" : `: ${t.message.replace(/\s+/g, " ").slice(0, 300)}`}`);
      if (t.checked?.length) console.log(`  What was checked:\n${t.checked.map((c) => `    . ${c.slice(0, 420)}`).join("\n")}`);
      if (t.cause) console.log(`  Cause (${t.fixBy === "kai" ? "for Kai" : t.fixBy === "owner" ? "for you" : "sample data"}): ${t.cause}`);
      if (t.fix) console.log(`  ${t.fixBy === "kai" ? "Kai's fix" : "Result"}: ${t.fix}`);
    }
    if (state.ownerSteps.length && state.status !== "passed") console.log(`\nWhat you would be told to do:\n${state.ownerSteps.map((s, i) => `  ${i + 1}. ${s.slice(0, 520)}`).join("\n")}`);
    if (state.notTested.length) console.log(`\nNot tested:\n${state.notTested.map((s) => `  - ${s.slice(0, 300)}`).join("\n")}`);
    if (state.cantDo?.length) console.log(`\nWould be counted on the "Can't do yet" list:\n${state.cantDo.map((s) => `  - ${s}`).join("\n")}`);

    console.log(`\nThe fault afterwards: ${fault.repaired(loadJobFiles(db, jobId).build!)}`);
    const costs = db.prepare("SELECT agent_id, ROUND(SUM(cost_usd), 4) AS usd, COUNT(*) AS calls FROM token_usage WHERE job_id = ? AND created_at >= ? GROUP BY agent_id").all(jobId, started) as Array<{ agent_id: string; usd: number; calls: number }>;
    const spent = costs.reduce((s, c) => s + c.usd, 0);
    console.log(`Cost of this drill: US$${spent.toFixed(4)}${costs.length ? ` (${costs.map((c) => `${c.agent_id} $${c.usd} in ${c.calls} call${c.calls === 1 ? "" : "s"}`).join(", ")})` : " (no AI call was made)"}.`);
    const lessons = db.prepare("SELECT error_type, node_type, problem, cause, fix, how_fixed FROM hana_lessons ORDER BY rowid DESC LIMIT ?").all(Math.max(0, (db.prepare("SELECT COUNT(*) AS n FROM hana_lessons").get() as { n: number }).n - lessonsBefore)) as Array<Record<string, string>>;
    console.log(lessons.length ? `Lessons learned (in the scratch copy only):\n${lessons.map((l) => `  - [${l.error_type} | ${(l.node_type ?? "-").split(".").pop()} | ${l.how_fixed}] ${l.problem} CAUSE: ${l.cause} FIX: ${l.fix}`).join("\n")}` : "No new lesson.");
  } finally {
    clearInterval(ticker);
    copyId ??= getFlow(db, jobId).testRun?.workflowId;
    // ---- tidy up: the drill's own [TEST] copy is deleted (only ever a switched-off workflow named [TEST]) ----
    if (copyId && copyId !== realFlow.testRun?.workflowId) {
      try {
        await n8n.deleteTestWorkflow(copyId);
        console.log(`\nTidy up: the drill's [TEST] copy (${copyId}) was deleted from n8n.`);
      } catch (err) {
        console.log(`\nTidy up: the drill's [TEST] copy (${copyId}) could NOT be deleted: ${err instanceof Error ? err.message : err}. Delete it by hand in n8n.`);
      }
    }
    // ---- proof that nothing real was touched ----
    const realAfter = realRow()!;
    const wfAfter = realFlow.n8n?.workflowId ? await n8n.getWorkflow(realFlow.n8n.workflowId).catch(() => null) : null;
    const versionAfter = wfAfter ? `${wfAfter.versionId} | last changed ${wfAfter.updatedAt} | switched on: ${isLive(wfAfter)}` : "(no real workflow in n8n)";
    console.log(`The real job in the office: ${realAfter.cost_usd === realBefore.cost_usd && realAfter.updated_at === realBefore.updated_at && realAfter.state_json === realBefore.state_json ? "exactly as before (cost, state and time of last change)" : "CHANGED"}.`);
    console.log(`The real workflow in n8n: ${versionAfter === realVersion ? `exactly as before (${versionAfter})` : `CHANGED: before ${realVersion}; after ${versionAfter}`}.`);
    real.close();
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(`\nThe drill stopped: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
