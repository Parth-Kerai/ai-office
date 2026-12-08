/**
 * npm run proof:autofill [-- --budget 1.00] [--scratch <folder>]
 *
 * The proof of the "autofill" work (the owner's request of 2026-12-08, point
 * 8: "Prove it with one small test build"). Kai builds one small made-up job
 * for real, the office saves it to your n8n as a switched-off [TEST] copy
 * exactly as the "Upload [TEST] copy" button does, the copy is read back from
 * n8n and checked step by step, and then it is deleted again.
 *
 * It costs money: one build by Kai and one review by Rosa (US$0.20 on
 * 2026-12-08, when the first build passed the review; more when a second
 * round is needed).
 * `--budget` is the most it may spend (US dollars, default and most: 1.00).
 * No AI call is started that could take the total over it. It needs the
 * owner's yes each time.
 *
 * What it touches, and what it never touches:
 * - It works on a scratch COPY of the office database in a temporary folder.
 *   The real database is opened read-only, for that copy alone.
 * - The job is made up (lib/handover/proof.ts): no real client, no real
 *   person, no real address. It is never one of your jobs.
 * - In n8n it makes, through the office's own save and nothing else: the
 *   made-up job's data table and its "[TEST]" twin, and ONE switched-off
 *   workflow named "[TEST] ...". The workflow is deleted at the end. The
 *   tables STAY, because the office never deletes a table: they are listed
 *   at the end by their exact names, for you to delete by hand.
 * - Nothing is run, switched on or published. No email is sent.
 * - Every other workflow and data table in your n8n is read before and
 *   after, and the two are compared.
 * - The office's "Can't do yet" list and lessons are written to the scratch
 *   copy only.
 *
 * `--scratch <folder>` keeps the scratch copy there instead of removing it,
 * and a second run with the same folder goes on from it: a build that is
 * already there is not paid for again, and tables that were already made
 * are not made again.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "dotenv";
import { PRICING } from "../config/models";
import { anthropicStreamer, type ModelStreamer } from "../lib/agents/llm";
import { loadJobFiles } from "../lib/agents/team";
import { createClient, createJob, dbFile, getFlow, getJob, insertRun, listEvents, openDb, updateJob, type DB } from "../lib/db";
import { lessonsForSteps, ready } from "../lib/hana/store";
import { checkHandover } from "../lib/handover/check";
import { PROOF_CLIENT, freeProofTable, judgeCopy, proofJob } from "../lib/handover/proof";
import { handoverTools } from "../lib/handover/run";
import { prepareSave, stillOpen } from "../lib/handover/save";
import { isLive, n8nFromEnv, type N8nClient } from "../lib/n8n-client";
import { createTestCopy, ownerTestEmail } from "../lib/n8n-jobs";
import { rebuildWorkflow } from "../lib/rebuild";
import { BriefSchema } from "../lib/schemas/maya";
import { ArchitectureSchema, RequirementsSchema, qaPassed, type Build } from "../lib/schemas/team";

config({ path: ".env", quiet: true });

/** The owner's live Timesheet app (the owner's rule of 2026-12-08). Nothing here can reach it; it is named to refuse it and to read that it is as before. */
const NEVER_TOUCH = "cKdGosy0b8Olnmai";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
let failed = 0;
/** Words that must never be printed: the owner's own address and the job's secret. Set as soon as they are known. */
const hidden: Array<[string, string]> = [];
const hide = (text: string) => hidden.reduce((t, [what, as]) => (what ? t.split(what).join(as) : t), text);
const out = (text: string) => console.log(hide(text));
const say = (part: string, ok: boolean, detail: string) => {
  if (!ok) failed++;
  out(`  ${ok ? "OK     " : "FAILED "}  ${part}`);
  for (const line of detail.split("\n").filter(Boolean)) out(`           ${line}`);
};
const head = (title: string) => out(`\n=== ${title}`);
/** An error in words, without an address (n8n's address is the owner's). */
const why = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/https?:\/\/\S+/g, "(address)").slice(0, 400);
const list = (items: string[]) => items.map((s) => `- ${s}`).join("\n");

/**
 * The spending stop. Before every AI call: what the call can cost at most (its input, counted generously, plus the
 * longest answer it may give) must fit into what is left. The answer's length is shortened to what is left, and a
 * call that has no room is not started.
 */
function withinBudget(inner: ModelStreamer, db: DB, jobId: string, limit: number): ModelStreamer {
  return {
    async stream(req, onText) {
      const spent = getJob(db, jobId)?.cost_usd ?? 0;
      const price = PRICING[req.model] ?? PRICING["claude-opus-5-5"];
      const letters = req.system.length + JSON.stringify(req.tools).length + JSON.stringify(req.messages).length;
      const inputAtMost = ((letters / 2.5) * price.cacheWrite) / 1_000_000;
      const answerAtMost = Math.floor(((limit - spent - inputAtMost) / price.output) * 1_000_000);
      if (answerAtMost < 3_000) throw new Error(`The proof's spending limit of US$${limit.toFixed(2)} leaves no room for another AI call (US$${spent.toFixed(2)} spent so far).`);
      return inner.stream({ ...req, maxTokens: Math.min(req.maxTokens ?? 16_000, answerAtMost) }, onText);
    },
  };
}

interface Seen {
  name: string;
  /** What must not differ afterwards: the name, the saved version, on or off, archived or not. */
  state: string;
  /** n8n's own time stamp of the last save, for the owner to read. */
  saved: string;
}

/** Every workflow in n8n: what it is called, its saved version, and whether it is switched on. Read-only: the list, never a run. */
async function workflowsNow(n8n: N8nClient): Promise<Map<string, Seen>> {
  const seen = new Map<string, Seen>();
  let cursor: string | undefined;
  for (let page = 0; page < 40; page++) {
    const res = await n8n.listWorkflows({ limit: 100, cursor });
    for (const w of res.data ?? []) {
      seen.set(w.id, { name: w.name, state: `${w.name} | version ${w.versionId ?? "?"} | switched ${isLive(w) ? "ON" : "off"}${w.isArchived ? " | archived" : ""}`, saved: w.updatedAt ?? "?" });
    }
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return seen;
}

async function main() {
  const budget = Number(arg("budget") ?? "1");
  if (!(budget > 0 && budget <= 1)) {
    out("Usage: npm run proof:autofill [-- --budget 1.00] [--scratch <folder>]   (budget in US dollars, at most 1.00)");
    process.exit(2);
  }
  const kept = arg("scratch");
  const tmp = kept ? path.resolve(kept) : fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-proof-"));
  fs.mkdirSync(tmp, { recursive: true });
  process.env.PROJECTS_DIR = path.join(tmp, "projects");
  process.env.CANT_DO_FILE = ""; // the real "Can't do yet" list is not rewritten from a scratch copy
  const scratchFile = path.join(tmp, "scratch.db");
  const resumed = fs.existsSync(scratchFile);
  if (!resumed) {
    const real = new Database(dbFile(), { readonly: true });
    await real.backup(scratchFile);
    real.close();
  }
  const db = openDb(scratchFile);
  const n8n = n8nFromEnv();
  const tools = handoverTools();
  if (!tools) throw new Error("N8N_MCP_TOKEN is not set in .env, so the office cannot look anything up in your n8n. Run: npm run check:mcp");
  const email = ownerTestEmail();
  hidden.push([email, "(your own email address)"]);

  out("\nAUTOFILL PROOF: one small made-up job, built for real and saved to your n8n as a switched-off [TEST] copy");
  out(`Most this proof may spend: US$${budget.toFixed(2)}. It works on a scratch copy of the office database${resumed ? " (kept from an earlier go)" : ""}.`);

  // ---- n8n as it is before anything is done (read-only) ----
  const workflowsBefore = await workflowsNow(n8n);
  const tablesBefore = await n8n.listDataTables();

  // ---- the made-up job ----
  let jobId = resumed
    ? (db.prepare("SELECT j.id FROM jobs j JOIN clients c ON c.id = j.client_id WHERE c.name = ? ORDER BY j.created_at DESC LIMIT 1").get(PROOF_CLIENT) as { id: string } | undefined)?.id
    : undefined;
  if (!jobId) {
    const table = freeProofTable(tablesBefore.map((t) => t.name));
    if (!table) throw new Error('Your n8n already has ten data tables named "Autofill proof orders ...". Delete the old ones first (the "Data tables" tab of your project).');
    const docs = proofJob(table);
    // The made-up documents must be ones the office itself accepts, before anything is paid for.
    const brief = BriefSchema.parse(docs.brief);
    const requirements = RequirementsSchema.parse(docs.requirements);
    const architecture = ArchitectureSchema.parse(docs.architecture);
    const client = createClient(db, PROOF_CLIENT);
    const job = createJob(db, client.id, brief.jobTitle);
    const at = new Date().toISOString();
    const doc = (agent_id: string, summary: string, output: unknown) =>
      insertRun(db, { job_id: job.id, agent_id, status: "done", summary, output_json: JSON.stringify(output, null, 2), finished_at: at });
    doc("maya", "Brief written (made up for the proof).", brief);
    doc("arjun", requirements.summary, requirements);
    doc("lena", architecture.summary, architecture);
    updateJob(db, job.id, { stage: "done", status: "done", cost_cap_usd: budget });
    jobId = job.id;
  }
  const job = getJob(db, jobId)!;
  const plan = loadJobFiles(db, jobId).architecture!;
  /** The job's secret is made during the build: from the moment it exists, no line may show it. */
  const learnSecret = () => {
    const secret = getFlow(db, jobId!).webhookSecret;
    if (secret && !hidden.some(([what]) => what === secret)) hidden.push([secret, "(the job's secret)"]);
  };
  learnSecret();
  out(`The job: "${job.title}" for "${PROOF_CLIENT}" (made up). ${plan.steps.length} planned steps, two webhooks, one data table, one email step.`);

  // ---- 1. Kai builds, his check runs, Rosa reviews (the only part that costs money) ----
  head("1. The build (Kai), his check of every step, and the review (Rosa)");
  const lessons = lessonsForSteps(ready(db), plan.steps.map((s) => s.nodeType));
  out(`  Before he builds, Kai is handed ${lessons.length} lesson${lessons.length === 1 ? "" : "s"} from Hana's list for these kinds of step:`);
  for (const l of lessons) out(`    [${(l.node_type ?? "any step").split(".").pop()}] ${l.problem}`);
  if (!loadJobFiles(db, jobId).build) {
    const started = new Date().toISOString();
    let shown = 0;
    const lines = () => {
      learnSecret();
      const all = listEvents(db, jobId!).filter((e) => e.created_at >= started);
      for (const e of all.slice(shown)) out(`  ${e.created_at.slice(11, 19)}  ${e.agent_id.padEnd(5)} ${e.message.replace(/\s+/g, " ").slice(0, 300)}`);
      shown = all.length;
    };
    const ticker = setInterval(lines, 3_000);
    try {
      const result = await rebuildWorkflow(db, jobId, withinBudget(anthropicStreamer, db, jobId, budget));
      clearInterval(ticker);
      lines();
      say("Kai built the workflow and it passed Rosa's review", result.ok, `${result.summary}\nRounds: ${result.rounds}.`);
    } finally {
      clearInterval(ticker);
    }
  } else {
    const qa = loadJobFiles(db, jobId).qa;
    say("The build of the earlier go is used (nothing is paid again)", !!qa && qaPassed(qa), qa ? qa.summary : "There is no review of it.");
  }
  const costs = db.prepare("SELECT agent_id, ROUND(SUM(cost_usd), 4) AS usd, COUNT(*) AS calls FROM token_usage WHERE job_id = ? GROUP BY agent_id").all(jobId) as Array<{ agent_id: string; usd: number; calls: number }>;
  const spent = costs.reduce((s, c) => s + c.usd, 0);
  const costLine = `Cost of this proof: US$${spent.toFixed(4)}${costs.length ? ` (${costs.map((c) => `${c.agent_id} $${c.usd} in ${c.calls} call${c.calls === 1 ? "" : "s"}`).join(", ")})` : " (no AI call was made)"}. The limit was US$${budget.toFixed(2)}.`;

  learnSecret();
  const built = loadJobFiles(db, jobId);
  let copyId: string | undefined;
  try {
    if (!built.build || !built.qa || !qaPassed(built.qa)) {
      say("Nothing was sent to n8n", true, "Without a build that passed the review there is nothing to save.");
      return;
    }
    const b = built.build;
    out(`  Kai's build: "${b.workflow.name}", ${b.workflow.nodes.length} steps. Data tables he declared: ${b.dataTables.map((t) => `"${t.name}" (${t.columns.map((c) => `${c.name}: ${c.type}`).join(", ")})`).join("; ") || "none"}.`);
    out(`  Secrets he asked the office to make: ${b.generatedSecrets.map((g) => `"${g.webhookNode}" (${g.sentAs} "${g.name}")`).join(", ") || "none"}.`);

    // ---- 2. the save, as the "Upload [TEST] copy" button does it ----
    head('2. The save to n8n, exactly as the button "Upload [TEST] copy" does it');
    const prepared = await prepareSave(db, jobId, n8n, () => {}, tools);
    learnSecret();
    if (!prepared.checked) {
      say("The office looked everything up before the save", false, prepared.why ?? "The check was not repeated.");
      return;
    }
    say(
      "The data tables the build declares are in n8n before the workflow is saved",
      prepared.tables.problems.length === 0,
      [...prepared.tables.notes, ...prepared.tables.problems].join("\n") || "The tables of this job were already made in an earlier go.",
    );
    if (prepared.changed.length) out(`           Filled in by the office just now:\n${prepared.changed.map((c) => `             . ${c.slice(0, 300)}`).join("\n")}`);
    const stop = stillOpen(prepared, undefined);
    say("Nothing is left open, so the workflow may be saved", stop === null, stop ? `${stop}\n${list(prepared.open)}` : "The office's list of things only you can do is empty.");
    if (stop) return;

    const testRun = await createTestCopy(db, jobId, n8n, email);
    copyId = testRun.workflowId;
    if (copyId === NEVER_TOUCH) throw new Error("Refused: this is the owner's live Timesheet app.");
    say("A switched-off [TEST] copy was saved to n8n", true, `What differs from the real workflow in this copy:\n${list(testRun.changes)}`);

    // ---- 3. read back from n8n and judged step by step ----
    head("3. The copy, read back from n8n and checked step by step");
    const copy = await n8n.getWorkflow(copyId);
    const flow = getFlow(db, jobId);
    const stored = loadJobFiles(db, jobId).build!;
    learnSecret();
    const facts = {
      copy, build: stored, secret: flow.webhookSecret ?? null,
      logins: await n8n.listCredentials(), tables: await n8n.listDataTables(),
      jobTables: flow.tables ?? [], testTables: flow.testTables ?? [],
      ownerEmail: email, mustStayOff: testRun.switchedOff ?? [],
    };
    for (const l of judgeCopy(facts)) say(l.part, l.ok, l.detail);

    // n8n's own check of every step, and its real lists, asked for the copy as it is in n8n now.
    const shell = { ...stored, errorWorkflow: null, workflow: { name: copy.name, nodes: copy.nodes, connections: copy.connections, settings: copy.settings ?? {} } } as unknown as Build;
    const report = await checkHandover(shell, tools, { owns: "not judged" });
    say(
      "n8n's own check of every step of the copy finds nothing to fill in or to fix",
      report.live && report.items.length === 0 && report.changed.length === 0,
      !report.live
        ? "n8n could not be asked."
        : [
            `${report.steps} steps were checked against n8n's own definitions and your real lists; ${report.confirmed.length} thing${report.confirmed.length === 1 ? " was" : "s were"} confirmed in your accounts.`,
            ...report.items.map((i) => `${i.kind}: ${i.problem}`),
            ...report.changed.map((c) => `Not filled in: ${c}`),
            ...(report.notChecked.length ? [`Could not be checked: ${report.notChecked.join(" | ")}`] : []),
          ].join("\n").slice(0, 2_500),
    );
  } catch (err) {
    // An error is a line that failed, so the end can never say "passed" after one.
    say("The proof ran to its end without an error", false, why(err));
  } finally {
    // ---- tidy up: the proof's own [TEST] copy is deleted (only ever a switched-off workflow named [TEST]) ----
    head("4. Afterwards");
    if (copyId && copyId !== NEVER_TOUCH) {
      try {
        const gone = await n8n.deleteTestWorkflow(copyId);
        say("The proof's [TEST] copy was deleted from n8n again", true, gone ? "It is gone." : "It was already gone.");
      } catch (err) {
        say("The proof's [TEST] copy was deleted from n8n again", false, `It could NOT be deleted (${why(err)}). Delete it by hand in n8n: it is named "[TEST] ..." and is switched off.`);
      }
    }
    // ---- what stays in n8n, by exact name ----
    const flow = getFlow(db, jobId);
    const mine = [...(flow.tables ?? []).filter((t) => t.made).map((t) => ({ id: t.id, name: t.name, what: "the made-up job's own table" })), ...(flow.testTables ?? []).map((t) => ({ id: t.id, name: t.name, what: `the test table of "${t.of}"` }))];
    const tablesAfter = await n8n.listDataTables();
    const left: string[] = [];
    for (const t of mine) {
      const there = tablesAfter.find((x) => x.id === t.id);
      if (!there) continue;
      const users = await n8n.dataTableUsers(t.id).catch(() => null);
      left.push(`"${there.name}" (${t.what}; columns ${there.columns.map((c) => c.name).join(", ")}; n8n names ${users ? (users.users.length ? `as using it: ${users.users.map((u) => `"${u.name}"`).join(", ")}` : "nothing that uses it") : "could not say what uses it"})`);
    }
    out(left.length ? `  These data tables stay in your n8n. The office never deletes a table: delete them by hand (the "Data tables" tab of your project):\n${left.map((l) => `    - ${l}`).join("\n")}` : "  No data table was made.");

    // ---- proof that nothing else in n8n was touched ----
    const workflowsAfter = await workflowsNow(n8n);
    const changed = [...workflowsBefore].filter(([id, w]) => workflowsAfter.get(id)?.state !== w.state).map(([, w]) => w.name);
    const added = [...workflowsAfter].filter(([id]) => !workflowsBefore.has(id)).map(([, w]) => w.name);
    const resaved = [...workflowsBefore].filter(([id, w]) => workflowsAfter.get(id)?.state === w.state && workflowsAfter.get(id)?.saved !== w.saved).map(([, w]) => w.name);
    say(
      "Every workflow in your n8n is exactly as before",
      changed.length === 0 && added.length === 0,
      changed.length || added.length
        ? [changed.length ? `Changed or gone: ${changed.map((n) => `"${n}"`).join(", ")}` : "", added.length ? `New: ${added.map((n) => `"${n}"`).join(", ")}` : ""].filter(Boolean).join("\n")
        : `${workflowsBefore.size} workflows: same names, same saved versions, same on and off. None added, none removed.` +
          (resaved.length ? `\nn8n's own time stamp moved on ${resaved.map((n) => `"${n}"`).join(", ")} (same version: n8n does that by itself for a workflow that keeps a memory between runs).` : ""),
    );
    const timesheet = workflowsAfter.get(NEVER_TOUCH);
    const timesheetBefore = workflowsBefore.get(NEVER_TOUCH);
    say(
      "Your live Timesheet app is exactly as before",
      !!timesheet && !!timesheetBefore && timesheet.state === timesheetBefore.state,
      timesheet ? `${timesheet.state.split(" | ").slice(1).join(", ")}, last saved ${timesheet.saved}${timesheetBefore && timesheetBefore.saved !== timesheet.saved ? ` (before: ${timesheetBefore.saved})` : ""}` : "It is not in the list n8n gave.",
    );
    const ownIds = new Set(mine.map((t) => t.id));
    const shape = (t: { name: string; columns: Array<{ name: string; type: string }> }) => `${t.name} | ${t.columns.map((c) => `${c.name}:${c.type}`).join(",")}`;
    const shapeAfter = new Map(tablesAfter.map((t) => [t.id, shape(t)]));
    const tablesChanged = tablesBefore.filter((t) => !ownIds.has(t.id) && shapeAfter.get(t.id) !== shape(t)).map((t) => t.name);
    const strangers = tablesAfter.filter((t) => !ownIds.has(t.id) && !tablesBefore.some((b) => b.id === t.id)).map((t) => t.name);
    say(
      "Every data table that was in your n8n before is exactly as before (names and columns; no row was read or written)",
      tablesChanged.length === 0 && strangers.length === 0,
      tablesChanged.length || strangers.length ? `Changed or gone: ${tablesChanged.join(", ") || "none"}. New and not the proof's: ${strangers.join(", ") || "none"}.` : `${tablesBefore.filter((t) => !ownIds.has(t.id)).length} tables: same names, same columns.`,
    );
    out(`\n${costLine}`);
    out("The real office database was only read, to make the scratch copy. Nothing was run, switched on or published, and no email was sent.");
    db.close();
    if (kept) out(`The scratch copy is kept in ${tmp}`);
    else fs.rmSync(tmp, { recursive: true, force: true });
    out(failed === 0 ? "\nPROOF PASSED: every line above is OK." : `\nPROOF NOT PASSED: ${failed} line${failed === 1 ? "" : "s"} above FAILED.`);
  }
}

main().then(() => process.exit(failed === 0 ? 0 : 1)).catch((err) => {
  console.error(hide(`\nThe proof stopped: ${why(err)}`));
  process.exit(1);
});
