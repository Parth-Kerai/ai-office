/**
 * The two tools of a finished job (the owner's request of 2026-11-15):
 * "Fix or change this job" and "Delete". This file is the part both offices
 * share: the shapes the server answers with and the exact words of the
 * questions. It is pure (no database, no n8n), so the 2D and the 3D buttons
 * can both use it and stay twins.
 */

// ---------- Fix or change this job ----------

export const CHANGE_NOTE_MIN = 3;
export const CHANGE_NOTE_MAX = 2000;

/** Where a "Fix or change" stands. Kept on the job (`flow.change`). */
export interface ChangeState {
  /** The owner's own words. */
  note: string;
  at: string;
  /**
   * rebuilding: Kai and Rosa are at it. testing: "Test and fix" took over (its card shows the rest).
   * rebuild_failed: the rebuild did not pass Rosa's review, so no test ran. needs_answers: the new build has
   * steps the once-per-job test questions never covered. failed: something else stopped it.
   */
  status: "rebuilding" | "testing" | "rebuild_failed" | "needs_answers" | "failed";
  summary: string;
}

export const CHANGE_HELP =
  "Say what is wrong or what you want changed. Kai changes his build with your note (he keeps the rest as it is), Rosa reviews it and writes her tests again, " +
  "and then “Test and fix” runs by itself. Your real workflow in n8n is only changed at the finish line, by its own rules. " +
  "This costs money (a rebuild is usually US$0.20 to $0.50) and counts toward the job's cap. " +
  "The security review, the guides and the proposal are not redone, so they may describe the old build. " +
  "For a different process, start a new job instead.";

/** The one line the job bar shows about the last "Fix or change", or null when there is nothing to say. */
export function changeLine(change: ChangeState | null | undefined, running: boolean): { text: string; tone: "bad" | "warn" } | null {
  if (!change || running) return null;
  if (change.status === "rebuild_failed") return { text: `Your change was not finished: ${change.summary} No test was run. You can try again with a clearer note.`, tone: "bad" };
  if (change.status === "needs_answers") return { text: change.summary, tone: "warn" };
  if (change.status === "failed") return { text: `Your change stopped: ${change.summary}`, tone: "bad" };
  if (change.status === "rebuilding") return { text: "Your change stopped when the app was restarted. Press “Fix or change this job” to try again.", tone: "warn" };
  return null; // testing: the "Test and fix" card in Rosa's panel shows how it ended
}

// ---------- Delete ----------

/** One workflow in n8n that the office has on this job's record. */
export interface DeleteItem {
  id: string;
  /** What it is on the job's record, in plain words. */
  what: string;
  /** Its name in n8n now (null: it is gone, or could not be read). */
  name: string | null;
  url: string;
  state: "on" | "off" | "archived" | "gone" | "unreadable";
  /** n8n's "last changed" time. */
  updatedAt: string | null;
  /** Changed in n8n after the office last saved it. Null: the office has nothing to compare with. */
  changedByYou: boolean | null;
  /** What "office AND n8n" does with it. "none": it is left alone, and `note` says why. */
  action: "archive" | "delete" | "none";
  note: string;
}

/** What the office shows before anything is deleted. */
export interface DeletePreview {
  title: string;
  client: string;
  /** Deleting this job also removes the client, because it has no other job. */
  lastJobOfClient: boolean;
  /** The job's folder on this computer (null: it has none). */
  folder: string | null;
  /** Where the backup goes. */
  backups: string;
  workflows: DeleteItem[];
  /** Null: n8n was read. Otherwise why the n8n choice is not offered. */
  n8nProblem: string | null;
  /**
   * n8n's data tables on the job's record, by name: the ones the office made or took for it, and its "[TEST]" tables.
   * They always stay in n8n: the office never deletes a table (the owner's rule of 2026-12-08).
   */
  tables?: TableLeft[];
}

/**
 * A data table that stays in n8n. With `usedBy`: a table the office made for its tests that a workflow uses now
 * (the owner turned a [TEST] copy into a live app once), so it may hold real data and gets a warning beside its name.
 */
export type TableLeft = string | { name: string; usedBy: string };

export interface DeleteResult {
  deleted: true;
  mode: "office" | "office_and_n8n";
  backupDir: string;
  n8n: Array<{ id: string; name: string; did: "archived" | "deleted" }>;
  notes: string[];
  /** The job's data tables, which stay in n8n. */
  tables?: TableLeft[];
}

/** What the owner is told about the job's data tables: they stay, and how to remove them by hand. */
export function tablesLeftLine(tables: TableLeft[] | undefined): string {
  if (!tables?.length) return "";
  const names = tables.map((t) => (typeof t === "string" ? `“${t}”` : `“${t.name}” (now used by ${t.usedBy}: do not delete this one while that workflow needs it)`));
  return `${tables.length === 1 ? "This data table stays" : `These ${tables.length} data tables stay`} in your n8n, with ${tables.length === 1 ? "its" : "their"} rows: ${names.join(", ")}. The office never deletes a table. To remove one: in n8n, open the “Data tables” tab of your project and delete the table there.`;
}

/** The workflows the n8n choice acts on, and the ones of those that are switched on. */
export const acting = (items: DeleteItem[]): DeleteItem[] => items.filter((i) => i.action !== "none");
export const switchedOn = (items: DeleteItem[]): DeleteItem[] => acting(items).filter((i) => i.state === "on");

const day = (iso: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
};

/** One workflow, as the list shows it. */
export function itemLine(i: DeleteItem): string {
  const name = i.name ? `“${i.name}”` : `(id ${i.id})`;
  if (i.action === "none") return `${i.what}: ${name}. Left alone: ${i.note}`;
  const facts = [
    i.state === "on" ? "SWITCHED ON" : "switched off",
    day(i.updatedAt) && `last changed ${day(i.updatedAt)}`,
    i.changedByYou === true && "changed by you since the office made it",
  ].filter(Boolean).join(", ");
  return `${i.what}: ${name} (${facts}). ${i.action === "archive" ? "Will be ARCHIVED in n8n (you can bring it back there)." : "Will be DELETED for good (a test copy)."}`;
}

export function officeOnlyQuestion(p: DeletePreview): string {
  return [
    `Delete “${p.title}” (${p.client}) from the office?`,
    "The job, its chat, its documents in the office, its costs and its log are removed.",
    p.lastJobOfClient ? `It is the only job of ${p.client}, so the client leaves the list too.` : "",
    "Nothing is touched in n8n: every workflow stays exactly as it is. Hana keeps watching them, as “Not built by the office”.",
    tablesLeftLine(p.tables),
    `A backup is saved first in ${p.backups} (a copy of the database, and the job's folder is moved there, not erased).`,
  ].filter(Boolean).join("\n\n");
}

export function n8nQuestion(p: DeletePreview): string {
  const act = acting(p.workflows);
  const left = p.workflows.filter((i) => i.action === "none");
  return [
    `Are you sure? Delete “${p.title}” (${p.client}) from the office AND remove these ${act.length} workflow${act.length === 1 ? "" : "s"} in n8n:`,
    act.map((i) => `- ${itemLine(i)}`).join("\n"),
    left.length ? `Not touched:\n${left.map((i) => `- ${itemLine(i)}`).join("\n")}` : "",
    "No other workflow in your n8n is touched.",
    tablesLeftLine(p.tables),
    `A backup is saved first in ${p.backups}: a copy of the database, each of these workflows as a file, and the job's folder.`,
  ].filter(Boolean).join("\n\n");
}

/** The second, separate warning. Only asked when a workflow is switched on. */
export function switchedOnWarning(p: DeletePreview): string {
  const on = switchedOn(p.workflows);
  return [
    `WARNING: ${on.length === 1 ? "this workflow is" : "these workflows are"} SWITCHED ON and may be doing real work for a client right now:`,
    on.map((i) => `- “${i.name ?? i.id}”`).join("\n"),
    "Archiving switches it off at once: it stops receiving and sending. Whatever calls it will fail until you bring it back in n8n and switch it on again.",
    "Go ahead anyway?",
  ].join("\n\n");
}

/** What is said once the job is gone. */
export function deletedMessage(r: DeleteResult): string {
  return [
    r.mode === "office" ? "The job was deleted from the office. Nothing was touched in n8n." : "The job was deleted from the office.",
    r.n8n.length ? `In n8n: ${r.n8n.map((d) => `“${d.name}” ${d.did}`).join(", ")}.` : "",
    tablesLeftLine(r.tables),
    `The backup is in ${r.backupDir}.`,
    ...r.notes,
  ].filter(Boolean).join("\n\n");
}
