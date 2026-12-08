import fs from "node:fs";
import path from "node:path";
import { backupsRoot } from "./backup";
import { addEvent, getClient, getFlow, getJob, type DB, type JobFlowState } from "./db";
import { acting, switchedOn, type DeleteItem, type DeletePreview, type DeleteResult, type TableLeft } from "./job-tools";
import { N8nError, isLive, type N8nClient, type N8nWorkflow } from "./n8n-client";
import { holdJob } from "./orchestrator";
import { existingJobDir } from "./package";
import { projectsRoot } from "./project-files";

/**
 * Deleting a finished job (the owner's request of 2026-11-15). Two choices:
 *
 * - "office": the job leaves the office. n8n is not contacted at all.
 * - "office_and_n8n": the workflows the office made for this job are removed
 *   in n8n first, then the job leaves the office.
 *
 * The owner's rules, kept here on the server (the buttons only ask):
 * - A backup first, always: a copy of the database, each n8n workflow as a
 *   file, and the job's folder is MOVED into the backup, never erased.
 * - Only workflows on this job's own record are ever named (`officeRecord`):
 *   what "Push to my n8n" and the finish line made, and the [TEST] copy.
 *   Nothing is found by name or by search, so a workflow the office did not
 *   make can never be on the list.
 * - A real workflow is ARCHIVED (n8n's soft delete: one click brings it
 *   back), never deleted for good. Only a switched-off copy named [TEST] is
 *   deleted.
 * - The request must name exactly the list the owner was shown, and exactly
 *   the switched-on workflows the owner was warned about. If n8n differs by
 *   then, nothing is removed.
 * - n8n first, each one checked afterwards. If one fails, it stops: the job
 *   stays in the office and the answer says what was and was not removed.
 */

export class DeleteError extends Error {}

export { backupsRoot };
const deletedRoot = (): string => path.join(backupsRoot(), "deleted-jobs");

type Kind = "workflow" | "error_workflow" | "test_copy" | "earlier" | "earlier_error";
const WHAT: Record<Kind, string> = {
  workflow: "The job's workflow",
  error_workflow: "Its error workflow",
  test_copy: "The [TEST] copy",
  earlier: "An earlier push of the workflow",
  earlier_error: "An earlier push of the error workflow",
};
/** Removed in this order: copies first, the workflow before the error workflow it points at. */
const ORDER: Kind[] = ["test_copy", "earlier", "earlier_error", "workflow", "error_workflow"];

/** Every n8n workflow the office has on record as made for this job. The only source of the delete list. */
export function officeRecord(flow: JobFlowState): Array<{ id: string; kind: Kind }> {
  const out: Array<{ id: string; kind: Kind }> = [];
  const add = (id: unknown, kind: Kind) => {
    if (typeof id === "string" && id && !out.some((r) => r.id === id)) out.push({ id, kind });
  };
  add(flow.n8n?.workflowId, "workflow");
  add(flow.n8n?.errorWorkflowId, "error_workflow");
  if (flow.finish?.created) add(flow.finish.workflowId, "workflow");
  add(flow.testRun?.workflowId, "test_copy");
  for (const p of flow.earlierPushes ?? []) {
    add(p.workflowId, "earlier");
    add(p.errorWorkflowId, "earlier_error");
  }
  return out;
}

/**
 * n8n's data tables on the job's record, by name: what the office made or took for the job, and every "[TEST]" table
 * it made for the job's test copies. They are only ever NAMED here: the office never deletes a table (the owner's rule
 * of 2026-12-08), so they stay in n8n and the owner is told which ones.
 */
export function tablesOnRecord(flow: JobFlowState): TableLeft[] {
  const out: TableLeft[] = [];
  const named = new Set<string>();
  const add = (name: string, usedBy?: string[]) => {
    if (!name || named.has(name)) return;
    named.add(name);
    out.push(usedBy?.length ? { name, usedBy: usedBy.join(", ") } : name);
  };
  for (const t of flow.tables ?? []) add(t.name);
  // A test table the owner already deleted is no longer in n8n. One that a workflow uses now is named with that warning.
  for (const t of flow.testTables ?? []) if (!t.gone) add(t.name, t.inUse?.by);
  return out;
}

/** Workflow ids on the record of any OTHER job: those are never removed with this one. */
function onOtherJobs(db: DB, jobId: string): Set<string> {
  const ids = new Set<string>();
  for (const row of db.prepare("SELECT id FROM jobs WHERE id != ?").all(jobId) as Array<{ id: string }>) {
    for (const r of officeRecord(getFlow(db, row.id))) ids.add(r.id);
  }
  return ids;
}

interface Found { item: DeleteItem; kind: Kind; workflow: N8nWorkflow | null }

/** The job's record, read against n8n as it is now. Read-only. */
async function readRecord(db: DB, jobId: string, client: N8nClient): Promise<Found[]> {
  const flow = getFlow(db, jobId);
  const shared = onOtherJobs(db, jobId);
  const found: Found[] = [];
  for (const { id, kind } of officeRecord(flow)) {
    const item: DeleteItem = { id, what: WHAT[kind], name: null, url: client.workflowUrl(id), state: "gone", updatedAt: null, changedByYou: null, action: "none", note: "" };
    let wf: N8nWorkflow | null = null;
    try {
      wf = await client.getWorkflow(id);
    } catch (err) {
      if (err instanceof N8nError && err.status === 404) item.note = "it is no longer in your n8n.";
      else {
        item.state = "unreadable";
        item.note = err instanceof Error ? err.message : "n8n could not be read.";
      }
    }
    if (wf) {
      item.name = wf.name;
      item.updatedAt = wf.updatedAt ?? null;
      item.state = wf.isArchived === true ? "archived" : isLive(wf) ? "on" : "off";
      const saved = id === flow.n8n?.workflowId ? flow.n8n.versionId : id === flow.n8n?.errorWorkflowId ? flow.n8n.errorVersionId : undefined;
      item.changedByYou = saved ? wf.versionId !== saved : null;
      if (item.state === "archived") item.note = "it is already archived in n8n.";
      else if (shared.has(id)) item.note = "another job in the office uses it too.";
      // Deleted for good only when it is what the office's own test copies are: named [TEST] and switched off.
      else item.action = kind === "test_copy" && wf.name.startsWith("[TEST]") && item.state === "off" ? "delete" : "archive";
    }
    found.push({ item, kind, workflow: wf });
  }
  return found;
}

function officePart(db: DB, jobId: string) {
  const job = getJob(db, jobId);
  if (!job) throw new DeleteError("Job not found.");
  const client = getClient(db, job.client_id)!;
  const others = (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE client_id = ? AND id != ?").get(job.client_id, jobId) as { n: number }).n;
  return { job, client, lastJobOfClient: others === 0, folder: existingJobDir(client.slug, jobId) };
}

/**
 * What the owner is shown before choosing. `client` null: n8n is not asked
 * (no key), and only "office only" is offered.
 */
export async function deletePreview(db: DB, jobId: string, client: N8nClient | null, noClientReason = "N8N_API_KEY is not set, so n8n cannot be read."): Promise<DeletePreview> {
  const o = officePart(db, jobId);
  const tables = tablesOnRecord(getFlow(db, jobId));
  const base = { title: o.job.title, client: o.client.name, lastJobOfClient: o.lastJobOfClient, folder: o.folder, backups: deletedRoot(), ...(tables.length ? { tables } : {}) };
  const record = officeRecord(getFlow(db, jobId));
  if (record.length === 0) return { ...base, workflows: [], n8nProblem: "The office has no record of making a workflow in n8n for this job, so there is nothing to remove there." };
  if (!client) return { ...base, workflows: [], n8nProblem: noClientReason };
  const workflows = (await readRecord(db, jobId, client)).map((f) => f.item);
  const unreadable = workflows.find((w) => w.state === "unreadable");
  const n8nProblem = unreadable
    ? `n8n could not be read just now (${unreadable.note}). Nothing can be removed there until it answers.`
    : acting(workflows).length === 0
      ? "Every workflow the office made for this job is already gone from n8n or archived, so there is nothing to remove there."
      : null;
  return { ...base, workflows, n8nProblem };
}

export type DeleteAsk =
  | { mode: "office" }
  /** `workflows`: the ids the owner was shown as "will be removed". `switchedOn`: the ones of those shown as switched on (the second warning). */
  | { mode: "office_and_n8n"; workflows: string[]; switchedOn: string[] };

const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/**
 * Deletes a finished job. See the rules at the top of this file. `client` is
 * only used for "office_and_n8n".
 */
export async function deleteJob(db: DB, jobId: string, ask: DeleteAsk, client: N8nClient | null, now: Date = new Date()): Promise<DeleteResult> {
  const o = officePart(db, jobId);
  if (o.job.status !== "done") throw new DeleteError("Only a finished job can be deleted here. This job is still with the team.");
  const release = holdJob(jobId);
  if (!release) throw new DeleteError("The team is still working on this job. Wait until it has finished.");
  // The job's data tables stay in n8n whatever is chosen: they are written down, so the owner can find them later.
  const jobFlow = getFlow(db, jobId);
  const tables = tablesOnRecord(jobFlow);
  try {
    // ---- the list, read again now: it must be exactly what the owner was shown ----
    let found: Found[] = [];
    if (ask.mode === "office_and_n8n") {
      if (!client) throw new DeleteError("N8N_API_KEY is not set, so nothing can be removed in n8n.");
      found = await readRecord(db, jobId, client);
      const items = found.map((f) => f.item);
      const unreadable = items.find((i) => i.state === "unreadable");
      if (unreadable) throw new DeleteError(`n8n could not be read just now (${unreadable.note}). Nothing was deleted.`);
      if (acting(items).length === 0) throw new DeleteError("There is nothing to remove in n8n for this job. Nothing was deleted. Choose “From the office only” instead.");
      if (!same(ask.workflows, acting(items).map((i) => i.id)) || !same(ask.switchedOn, switchedOn(items).map((i) => i.id))) {
        throw new DeleteError("Something changed in n8n after the list was shown to you (a workflow was switched on or off, removed or archived). Nothing was deleted. Open “Delete” again to see the list as it is now.");
      }
    }

    // ---- the backup, before anything is removed ----
    const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const dir = path.join(deletedRoot(), `${stamp}-${o.client.slug}-${jobId.slice(0, 8)}`);
    fs.mkdirSync(dir, { recursive: true });
    await db.backup(path.join(dir, "ai-office.db"));
    const todo = found.filter((f) => f.item.action !== "none").sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    if (todo.length) {
      fs.mkdirSync(path.join(dir, "n8n"), { recursive: true });
      for (const f of todo) fs.writeFileSync(path.join(dir, "n8n", `${f.item.id}.json`), JSON.stringify(f.workflow, null, 2) + "\n", "utf8");
    }
    const record = {
      deletedAt: now.toISOString(), mode: ask.mode,
      job: { id: o.job.id, title: o.job.title, stage: o.job.stage, status: o.job.status, cost_usd: o.job.cost_usd, created_at: o.job.created_at },
      client: { id: o.client.id, name: o.client.name, slug: o.client.slug, removedWithJob: o.lastJobOfClient },
      n8n: [] as DeleteResult["n8n"],
      leftAloneInN8n: found.filter((f) => f.item.action === "none").map((f) => ({ id: f.item.id, name: f.item.name, why: f.item.note })),
      // Never deleted by the office: the owner removes them by hand in n8n ("Data tables") when they are no longer needed.
      dataTablesLeftInN8n: [
        ...(jobFlow.tables ?? []).map((t) => ({ id: t.id, name: t.name, what: t.made ? "made by the office for this job" : "your own table, used by this job" })),
        ...(jobFlow.testTables ?? [])
          .filter((t) => !t.gone)
          .map((t) => ({
            id: t.id, name: t.name,
            what: t.inUse
              ? `a [TEST] table the office made for this job's test copies, now used by ${t.inUse.by.join(", ")}: do not delete it while that workflow needs it`
              : "a [TEST] table the office made for this job's test copies",
          })),
      ],
      notes: [] as string[],
    };
    const writeRecord = () => fs.writeFileSync(path.join(dir, "deleted.json"), JSON.stringify(record, null, 2) + "\n", "utf8");
    fs.writeFileSync(path.join(dir, "HOW-TO-BRING-IT-BACK.txt"), howToRestore(ask.mode), "utf8");
    writeRecord();

    // ---- n8n first: each one removed, then looked at again ----
    for (const f of todo) {
      const name = f.item.name ?? f.item.id;
      try {
        if (f.item.action === "delete") {
          await client!.deleteTestWorkflow(f.item.id);
          const still = await client!.getWorkflow(f.item.id).catch((err) => (err instanceof N8nError && err.status === 404 ? null : Promise.reject(err)));
          if (still && still.isArchived !== true) throw new N8nError("n8n still lists it after the delete.");
          record.n8n.push({ id: f.item.id, name, did: "deleted" });
        } else {
          await client!.archiveWorkflow(f.item.id, { name, live: f.item.state === "on" });
          const after = await client!.getWorkflow(f.item.id);
          if (after.isArchived !== true) throw new N8nError("n8n does not show it as archived.");
          if (isLive(after)) throw new N8nError("n8n still shows it as switched on after archiving. Switch it off in n8n.");
          record.n8n.push({ id: f.item.id, name, did: "archived" });
        }
      } catch (err) {
        const why = err instanceof Error ? err.message : "error";
        const done = record.n8n.length ? `Already removed in n8n: ${record.n8n.map((d) => `“${d.name}” (${d.did})`).join(", ")}.` : "Nothing was removed in n8n.";
        record.notes.push(`Stopped at "${name}": ${why}`);
        writeRecord();
        addEvent(db, jobId, "owner", "delete", `Delete stopped at "${name}": ${why} ${done} The job was kept.`);
        throw new DeleteError(`Stopped: “${name}” could not be removed in n8n (${why}). ${done} The job is still in the office. The backup is in ${dir}.`);
      }
    }

    // ---- then the office: the job's rows, and its folder moved into the backup ----
    db.transaction(() => {
      db.prepare("DELETE FROM jobs WHERE id = ?").run(jobId); // messages, runs, costs and the log go with it (ON DELETE CASCADE)
      if (o.lastJobOfClient) db.prepare("DELETE FROM clients WHERE id = ?").run(o.client.id);
    })();
    if (o.folder) {
      const to = path.join(dir, "folder");
      try {
        moveDir(o.folder, to);
      } catch (err) {
        record.notes.push(`The job's folder could not be moved (${err instanceof Error ? err.message : "error"}). It is still at ${o.folder}.`);
      }
      if (o.lastJobOfClient) {
        try {
          fs.rmdirSync(path.join(projectsRoot(), o.client.slug)); // only when it is empty
        } catch {
          /* it holds something else: left as it is */
        }
      }
    }
    writeRecord();
    return { deleted: true, mode: ask.mode, backupDir: dir, n8n: record.n8n, notes: record.notes, ...(tables.length ? { tables } : {}) };
  } finally {
    release();
  }
}

/** Moves a folder. Where a plain move is refused (a file in use, another drive), it is copied and the original removed. */
function moveDir(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch {
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

function howToRestore(mode: DeleteAsk["mode"]): string {
  return [
    "This folder is the backup of a job that was deleted from the AI Office.",
    "",
    "What is here",
    "- deleted.json: which job it was, when, what was removed in n8n, and which data tables of the job stay in n8n (the office never deletes a table).",
    "- ai-office.db: a copy of the whole office database, taken just before the delete.",
    "- folder: the job's own folder (workflow.json, guides, proposal, test data), moved here.",
    ...(mode === "office_and_n8n" ? ["- n8n: each workflow that was removed in n8n, as a file, exactly as n8n had it."] : []),
    "",
    "To bring a workflow back in n8n",
    "- An archived workflow: open n8n, Workflows, turn on the filter \"Show archived workflows\", open the workflow's menu and choose \"Unarchive\". It comes back switched off, with its address and history.",
    "- A deleted [TEST] copy: in n8n choose \"Import from file\" and pick its file in the n8n folder here. (Or press \"Test and fix\" on a job: the office makes a fresh copy.)",
    "",
    "To bring the job back in the office",
    "- Ask Claude Code: \"Bring back the deleted job from this backup folder\". It copies the job's rows from ai-office.db here into the office database and puts the folder back.",
    "- Do not simply replace the office's database with this copy: that would undo everything done in the office since the delete.",
    "",
  ].join("\r\n");
}
