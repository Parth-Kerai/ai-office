/**
 * npm run check:delete
 * Does "Delete" keep its rules in your real n8n? Free (no AI call).
 *
 * It never touches a real job, your real database or a real workflow:
 * - It works on a scratch COPY of the office database, in a temporary folder.
 * - In n8n it creates four throwaway workflows, all switched off and all
 *   named "[TEST] Delete check (throwaway) ...": a "workflow", its "error
 *   workflow", a "[TEST] copy", and a bystander the office has NOT on the
 *   job's record. At the end it deletes all of them again.
 *
 *  1. The list: the three on the record, each with what would happen to it;
 *     the bystander is not on it.
 *  2. A request that does not name exactly that list is refused, and so is
 *     one that adds the bystander. Nothing changes in n8n.
 *  3. "From the office only": the job leaves the scratch office, n8n is not
 *     contacted, the backup is there.
 *  4. "From the office AND n8n": the workflow and the error workflow are
 *     ARCHIVED (still in n8n), the [TEST] copy is deleted, the bystander is
 *     untouched, each workflow is saved as a file first, the job is gone and
 *     every other job in the scratch office is as it was.
 *
 * Not checked here, because the office cannot switch a workflow on: a
 * workflow that is switched on (the second warning). That part is covered by
 * the unit tests with a stand-in for n8n.
 */
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "dotenv";
import { createClient, createJob, getFlow, getJob, openDb, setFlow, updateJob, type DB, type JobFlowState } from "../lib/db";
import { deleteJob, deletePreview } from "../lib/job-delete";
import { acting, itemLine } from "../lib/job-tools";
import { N8nError, n8nFromEnv, pushAndVerify, type N8nClient, type N8nWorkflowInput } from "../lib/n8n-client";

config({ path: ".env", quiet: true });

let failed = 0;
const say = (part: string, ok: boolean, detail: string) => {
  if (!ok) failed++;
  console.log(`  ${ok ? "OK     " : "FAILED "}  ${part}`);
  for (const line of detail.split("\n")) console.log(`           ${line}`);
};
const why = (err: unknown) => (err instanceof Error ? err.message : String(err));
const pause = (ms = 400) => new Promise((r) => setTimeout(r, ms)); // n8n limits how fast it may be asked
const mark = randomBytes(3).toString("hex");
const wf = (what: string): N8nWorkflowInput => ({
  name: `[TEST] Delete check (throwaway) ${what} ${mark}`,
  nodes: [
    { id: "a", name: "Start", type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
    { id: "b", name: "Note", type: "n8n-nodes-base.stickyNote", typeVersion: 1, position: [0, 200], parameters: { content: "Made by `npm run check:delete`. Safe to delete." } },
  ],
  connections: {},
  settings: { executionOrder: "v1" },
});

/** What n8n says about a workflow now. */
async function stateOf(client: N8nClient, id: string): Promise<"there" | "archived" | "gone"> {
  await pause();
  try {
    return (await client.getWorkflow(id)).isArchived === true ? "archived" : "there";
  } catch (err) {
    if (err instanceof N8nError && err.status === 404) return "gone";
    throw err;
  }
}

function scratchJob(db: DB, name: string, flow: Partial<JobFlowState>, projects: string) {
  const client = createClient(db, name);
  const job = createJob(db, client.id, `${name}: delete check`);
  updateJob(db, job.id, { stage: "done", status: "done" });
  setFlow(db, job.id, { ...getFlow(db, job.id), ...flow });
  const dir = path.join(projects, client.slug, job.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "workflow.json"), "{}\n");
  return { job, client, dir };
}

async function main() {
  console.log("\nDelete check: throwaway workflows in your n8n, a scratch copy of the office database. No real job is touched.\n");
  const client = n8nFromEnv();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-delete-check-"));
  process.env.PROJECTS_DIR = path.join(tmp, "projects");
  process.env.BACKUPS_DIR = path.join(tmp, "backups");

  // A scratch copy of the real database: the delete runs beside real-looking jobs, which must come out untouched.
  const real = process.env.DB_PATH || path.join(process.cwd(), "data", "ai-office.db");
  const scratchFile = path.join(tmp, "scratch.db");
  if (fs.existsSync(real)) {
    const source = new Database(real, { readonly: true }); // the real database is only read
    await source.backup(scratchFile);
    source.close();
  }
  const db = openDb(scratchFile);
  const othersBefore = JSON.stringify(db.prepare("SELECT id, title, status, state_json FROM jobs ORDER BY id").all());
  const otherCount = (db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n;

  const made: Record<string, string> = {};
  try {
    for (const what of ["workflow", "errors", "copy", "bystander"]) {
      made[what] = (await pushAndVerify(client, wf(what))).id;
      await pause();
    }
    const record: Partial<JobFlowState> = {
      n8n: { workflowId: made.workflow, url: client.workflowUrl(made.workflow), errorWorkflowId: made.errors, errorUrl: client.workflowUrl(made.errors), verified: true, pushedAt: new Date().toISOString(), versionId: null, errorVersionId: null },
      testRun: { workflowId: made.copy, url: client.workflowUrl(made.copy), trigger: "manual", webhookPath: null, httpMethod: "POST", changes: [], createdAt: new Date().toISOString(), results: {} },
    };
    const withN8n = scratchJob(db, `Delete Check ${mark} A`, record, process.env.PROJECTS_DIR!);
    const officeOnly = scratchJob(db, `Delete Check ${mark} B`, {}, process.env.PROJECTS_DIR!);

    // ---- 1. the list ----
    const p = await deletePreview(db, withN8n.job.id, client);
    const byId = Object.fromEntries(p.workflows.map((w) => [w.id, w]));
    say(
      "1. The list names exactly the three workflows on the job's record",
      p.n8nProblem === null && p.workflows.length === 3 && byId[made.workflow]?.action === "archive" && byId[made.errors]?.action === "archive" && byId[made.copy]?.action === "delete" && !byId[made.bystander],
      `${p.workflows.map((w) => `- ${itemLine(w)}`).join("\n")}\nThe bystander (not on the record) is ${byId[made.bystander] ? "ON THE LIST" : "not on the list"}.`,
    );

    // ---- 2. a request that is not exactly that list ----
    const all = acting(p.workflows).map((w) => w.id);
    const tries: Array<[string, string[], string[]]> = [
      ["one workflow left out", all.slice(1), []],
      ["the bystander added", [...all, made.bystander], []],
      ["a workflow claimed to be switched on", all, [made.workflow]],
    ];
    const refused: string[] = [];
    for (const [label, workflows, switchedOn] of tries) {
      const err = await deleteJob(db, withN8n.job.id, { mode: "office_and_n8n", workflows, switchedOn }, client).catch((e: Error) => e);
      refused.push(`${label}: ${err instanceof Error ? `refused ("${err.message.slice(0, 70)}...")` : "NOT REFUSED"}`);
      await pause();
    }
    const after2: string[] = [];
    for (const what of ["workflow", "errors", "copy", "bystander"]) after2.push(await stateOf(client, made[what]));
    say("2. A request that does not name exactly the list is refused, and nothing changes", refused.every((r) => r.includes("refused (")) && after2.every((s) => s === "there") && !!getJob(db, withN8n.job.id), `${refused.join("\n")}\nIn n8n afterwards: all four ${after2.every((s) => s === "there") ? "still there, not archived" : after2.join(", ")}. The job is ${getJob(db, withN8n.job.id) ? "still in the scratch office" : "GONE"}.`);

    // ---- 3. from the office only ----
    const r3 = await deleteJob(db, officeOnly.job.id, { mode: "office" }, null);
    say(
      "3. From the office only: the job is gone, with a backup; n8n was not given a line at all",
      !getJob(db, officeOnly.job.id) && fs.existsSync(path.join(r3.backupDir, "ai-office.db")) && fs.existsSync(path.join(r3.backupDir, "folder", "workflow.json")) && !fs.existsSync(officeOnly.dir) && r3.n8n.length === 0,
      `Backup folder holds: ${fs.readdirSync(r3.backupDir).join(", ")}. The job's own folder was moved into it.`,
    );

    // ---- 4. from the office and n8n ----
    const r4 = await deleteJob(db, withN8n.job.id, { mode: "office_and_n8n", workflows: all, switchedOn: [] }, client);
    const now: Record<string, string> = {};
    for (const what of ["workflow", "errors", "copy", "bystander"]) now[what] = await stateOf(client, made[what]);
    const files = fs.existsSync(path.join(r4.backupDir, "n8n")) ? fs.readdirSync(path.join(r4.backupDir, "n8n")) : [];
    const othersAfter = JSON.stringify(db.prepare("SELECT id, title, status, state_json FROM jobs ORDER BY id").all());
    say(
      "4. From the office AND n8n: archived, not deleted; the [TEST] copy deleted; the bystander untouched; every other job as it was",
      now.workflow === "archived" && now.errors === "archived" && now.copy === "gone" && now.bystander === "there" && files.length === 3 && !getJob(db, withN8n.job.id) && othersAfter === othersBefore,
      [
        `The office reports: ${r4.n8n.map((d) => `"${d.name}" ${d.did}`).join("; ")}.`,
        `n8n says now: the workflow is ${now.workflow}, the error workflow is ${now.errors}, the [TEST] copy is ${now.copy}, the bystander is ${now.bystander === "there" ? "still there, not archived" : now.bystander}.`,
        `Saved as files before removal: ${files.length} of 3. The job is ${getJob(db, withN8n.job.id) ? "STILL THERE" : "gone from the scratch office"}.`,
        `The ${otherCount} job${otherCount === 1 ? "" : "s"} copied from your real office ${othersAfter === othersBefore ? "are exactly as before" : "CHANGED"}.`,
      ].join("\n"),
    );
  } catch (err) {
    say("The check itself", false, why(err));
  } finally {
    // ---- tidy up: every throwaway is deleted again (they are all named [TEST] and switched off) ----
    const left: string[] = [];
    for (const [what, id] of Object.entries(made)) {
      await pause();
      try {
        await client.deleteTestWorkflow(id);
        if ((await stateOf(client, id)) !== "gone") left.push(`${what} (${id})`);
      } catch (err) {
        left.push(`${what} (${id}): ${why(err)}`);
      }
    }
    say("Tidy up: the throwaway workflows are deleted from your n8n again", left.length === 0, left.length ? `Still in n8n, delete by hand (search for "Delete check (throwaway)", with archived workflows shown):\n${left.join("\n")}` : "None is left, archived or not.");
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failed ? `\n${failed} part${failed === 1 ? "" : "s"} FAILED.\n` : "\nAll parts OK. Your real jobs, database and workflows were not touched.\n");
  process.exit(failed ? 1 : 0);
}

void main();
