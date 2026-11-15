import { randomUUID } from "node:crypto";
import type { DB } from "../db";
import { linkOf, officeBuilds } from "./builds";
import type { DetectedIssue } from "./detect";

/** Hana's database access: issues, lessons, backups and "last checked" marks. */

/**
 * Hana's own additions to the database, made the first time her tables are
 * used with a database (the tables themselves are created with the others in
 * lib/db.ts). Adding a column or a table here never touches the other agents' data.
 */
const prepared = new WeakSet<DB>();
export function ready(db: DB): DB {
  if (prepared.has(db)) return db;
  const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  // "live" or "test": shown on the card as Live / Test run.
  if (!columns("hana_issues").includes("scope")) db.exec("ALTER TABLE hana_issues ADD COLUMN scope TEXT NOT NULL DEFAULT 'live'");
  // The job a redesign handoff was turned into ("Start redesign job").
  if (!columns("hana_handoffs").includes("new_job_id")) db.exec("ALTER TABLE hana_handoffs ADD COLUMN new_job_id TEXT");
  // Per workflow: the newest run Hana has already looked at. Lets her catch up after the app was closed.
  db.exec(`CREATE TABLE IF NOT EXISTS hana_marks (
    workflow_id       TEXT PRIMARY KEY,
    last_run_at       TEXT NOT NULL,
    last_execution_id TEXT,
    checked_at        TEXT NOT NULL
  )`);
  prepared.add(db);
  return db;
}

export interface IssueRow {
  id: string; fingerprint: string; workflow_id: string; workflow_name: string;
  kind: string; severity: string; category: string; node: string | null; node_type: string | null;
  error_raw: string | null; message: string; execution_id: string | null;
  seen_count: number; first_seen: string; last_seen: string;
  status: "open" | "resolved" | "ignored"; resolved_how: string | null;
  diagnosis_json: string | null; fix_json: string | null; teach_json: string | null; lesson_id: string | null;
  cost_usd: number; cost_cap_usd: number; updated_at: string;
  /** IssueContext as JSON: kind of build, AI agent part, sub-workflow, saved logins. */
  context_json: string | null;
  /** "live" or "test" (a manual run, a [TEST] copy, or a workflow that is not switched on). */
  scope: "live" | "test";
}

export interface LessonRow {
  id: string; signature: string; problem: string; cause: string; fix: string;
  /** "fixed_by_office": Kai fixed the build in the self-fix loop after Rosa read the failed test run. */
  how_fixed: "fixed_by_hana" | "taught" | "recovered" | "fixed_by_office"; workflow_name: string; created_at: string;
  /** Tags: the kind of error and the kind of step. A lesson is reused for any client with the same tags. */
  error_type: string | null; node_type: string | null;
  /** The client whose workflow taught this lesson (null: not built by the office). */
  client_name: string | null;
}

const now = () => new Date().toISOString();

/** "credentials|n8n-nodes-base.gmail": what makes two problems "similar". */
export function lessonSignature(i: { category: string; node_type?: string | null; nodeType?: string | null }): string {
  return `${i.category}|${i.node_type ?? i.nodeType ?? "-"}`;
}

/**
 * Records what a check found. A problem seen before updates its row (count,
 * last seen) and is re-opened if it had been resolved; an ignored one stays ignored.
 */
export function upsertIssues(db: DB, found: DetectedIssue[]): { created: number; reopened: number; updated: number } {
  const stats = { created: 0, reopened: 0, updated: 0 };
  ready(db);
  const tx = db.transaction(() => {
    for (const f of found) {
      const prev = db.prepare("SELECT * FROM hana_issues WHERE fingerprint = ?").get(f.fingerprint) as IssueRow | undefined;
      if (!prev) {
        // The same failed run, described more precisely than before (for example the chat model
        // of an AI step instead of the step itself): update that card, keep its diagnosis and cost.
        const sameRun = f.executionId
          ? (db.prepare("SELECT * FROM hana_issues WHERE workflow_id = ? AND execution_id = ? AND kind = ?").get(f.workflowId, f.executionId, f.kind) as IssueRow | undefined)
          : undefined;
        if (sameRun) {
          db.prepare("UPDATE hana_issues SET fingerprint = ?, severity = ?, category = ?, node = ?, node_type = ?, error_raw = ?, message = ?, workflow_name = ?, context_json = ?, scope = ?, updated_at = ? WHERE id = ?")
            .run(f.fingerprint, f.severity, f.category, f.node, f.nodeType, f.errorRaw, f.message, f.workflowName, ctx(f), f.scope ?? "live", now(), sameRun.id);
          continue;
        }
        db.prepare(
          `INSERT INTO hana_issues (id, fingerprint, workflow_id, workflow_name, kind, severity, category, node, node_type, error_raw, message, execution_id, first_seen, last_seen, updated_at, context_json, scope, seen_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(randomUUID(), f.fingerprint, f.workflowId, f.workflowName, f.kind, f.severity, f.category, f.node, f.nodeType, f.errorRaw, f.message, f.executionId, f.at, f.at, now(), ctx(f), f.scope ?? "live", Math.max(1, f.count ?? 1));
        stats.created++;
        continue;
      }
      const newer = f.at > prev.last_seen;
      const sameRun = f.executionId !== null && f.executionId === prev.execution_id;
      // The same run seen on a later check is not a new occurrence. A setup problem (no run behind it) is counted once.
      if (!newer || sameRun || (f.executionId === null && prev.status !== "resolved")) {
        if (prev.status === "open") {
          db.prepare("UPDATE hana_issues SET severity = ?, message = ?, workflow_name = ?, context_json = ?, updated_at = ? WHERE id = ?").run(f.severity, f.message, f.workflowName, ctx(f), now(), prev.id);
          // A setup card covers a number of steps: keep that number current.
          if (f.executionId === null) db.prepare("UPDATE hana_issues SET seen_count = ?, node = ?, node_type = ? WHERE id = ?").run(Math.max(1, f.count ?? 1), f.node, f.nodeType, prev.id);
        }
        continue;
      }
      const reopen = prev.status === "resolved";
      db.prepare(
        `UPDATE hana_issues SET severity = ?, message = ?, workflow_name = ?, context_json = ?, error_raw = ?, execution_id = ?, last_seen = ?, seen_count = seen_count + ?,
           status = CASE WHEN status = 'resolved' THEN 'open' ELSE status END,
           resolved_how = CASE WHEN status = 'resolved' THEN NULL ELSE resolved_how END, updated_at = ? WHERE id = ?`,
      ).run(f.severity, f.message, f.workflowName, ctx(f), f.errorRaw, f.executionId, f.at, later(f, prev.last_seen), now(), prev.id);
      if (reopen) stats.reopened++;
      else stats.updated++;
    }
  });
  tx();
  return stats;
}

const ctx = (f: DetectedIssue) => (f.context ? JSON.stringify(f.context) : null);
/** How many of the runs in this check are newer than what the card already counted. */
const later = (f: DetectedIssue, lastSeen: string) => Math.max(1, f.runs && f.runs.length > 1 ? f.runs.filter((r) => r.at > lastSeen).length : 1);

/**
 * Problems, most serious first. Blue cards are advice, not problems: they are
 * left out unless asked for ("only" = just the advice, "with" = everything).
 */
export function listIssues(db: DB, status?: IssueRow["status"], advice: "without" | "only" | "with" = "without"): IssueRow[] {
  ready(db);
  const order = "ORDER BY CASE severity WHEN 'red' THEN 0 WHEN 'amber' THEN 1 ELSE 2 END, last_seen DESC";
  const where = [status ? "status = ?" : "", advice === "without" ? "severity <> 'blue'" : advice === "only" ? "severity = 'blue'" : ""].filter(Boolean).join(" AND ");
  const sql = `SELECT * FROM hana_issues ${where ? `WHERE ${where}` : ""} ${order} ${status ? "" : "LIMIT 300"}`;
  return (status ? db.prepare(sql).all(status) : db.prepare(sql).all()) as IssueRow[];
}

/** The [TEST] copies Hana made herself to try a fix: she does not watch those. */
export function ownTestCopies(db: DB): Set<string> {
  const rows = ready(db).prepare("SELECT fix_json FROM hana_issues WHERE fix_json IS NOT NULL").all() as Array<{ fix_json: string }>;
  const ids = new Set<string>();
  for (const r of rows) {
    try {
      const id = (JSON.parse(r.fix_json) as { test?: { workflowId?: string } }).test?.workflowId;
      if (id) ids.add(id);
    } catch {
      /* unreadable fix: nothing to skip */
    }
  }
  return ids;
}

// ---------- "last checked" marks ----------

export interface Mark { runAt: string; executionId: string | null }

/** The newest run of this workflow that Hana has already looked at (null: never checked). */
export function getMark(db: DB, workflowId: string): Mark | null {
  const row = ready(db).prepare("SELECT last_run_at, last_execution_id FROM hana_marks WHERE workflow_id = ?").get(workflowId) as { last_run_at: string; last_execution_id: string | null } | undefined;
  return row ? { runAt: row.last_run_at, executionId: row.last_execution_id } : null;
}

export function setMark(db: DB, workflowId: string, mark: Mark): void {
  ready(db)
    .prepare(
      `INSERT INTO hana_marks (workflow_id, last_run_at, last_execution_id, checked_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(workflow_id) DO UPDATE SET last_run_at = excluded.last_run_at, last_execution_id = excluded.last_execution_id, checked_at = excluded.checked_at`,
    )
    .run(workflowId, mark.runAt, mark.executionId, now());
}

export function getIssue(db: DB, id: string): IssueRow | undefined {
  return ready(db).prepare("SELECT * FROM hana_issues WHERE id = ?").get(id) as IssueRow | undefined;
}

type IssuePatch = Partial<Pick<IssueRow, "status" | "resolved_how" | "diagnosis_json" | "fix_json" | "teach_json" | "lesson_id" | "cost_usd" | "cost_cap_usd">>;

export function updateIssue(db: DB, id: string, patch: IssuePatch): void {
  const keys = Object.keys(patch) as (keyof IssuePatch)[];
  if (!keys.length) return;
  db.prepare(`UPDATE hana_issues SET ${keys.map((k) => `${k} = @${k}`).join(", ")}, updated_at = @updated_at WHERE id = @id`).run({ ...patch, id, updated_at: now() });
}

export function addCost(db: DB, id: string, usd: number): void {
  db.prepare("UPDATE hana_issues SET cost_usd = cost_usd + ?, updated_at = ? WHERE id = ?").run(Math.max(0, usd), now(), id);
}

// ---------- lessons ----------

type NewLesson = Pick<LessonRow, "signature" | "problem" | "cause" | "fix" | "how_fixed" | "workflow_name"> & {
  /** The n8n workflow the lesson was learned on: used to record whose client it was. */
  workflow_id?: string;
  client_name?: string | null;
};

/**
 * Saves a lesson, tagged by error type and step type (taken from the
 * signature). Lessons are not tied to a client: the tags are what match.
 */
export function addLesson(db: DB, l: NewLesson): LessonRow {
  const [errorType, nodeType] = l.signature.split("|");
  const client = l.client_name !== undefined ? l.client_name : l.workflow_id ? (linkOf(officeBuilds(db), (db.prepare("SELECT workflow_id, context_json FROM hana_issues WHERE workflow_id = ? LIMIT 1").get(l.workflow_id) as { workflow_id: string; context_json: string | null } | undefined) ?? { workflow_id: l.workflow_id })?.clientName ?? null) : null;
  const row: LessonRow = {
    id: randomUUID(), signature: l.signature, problem: l.problem, cause: l.cause, fix: l.fix, how_fixed: l.how_fixed, workflow_name: l.workflow_name, created_at: now(),
    error_type: errorType || null, node_type: nodeType && nodeType !== "-" ? nodeType : null, client_name: client,
  };
  db.prepare(
    `INSERT INTO hana_lessons (id, signature, problem, cause, fix, how_fixed, workflow_name, created_at, error_type, node_type, client_name)
     VALUES (@id, @signature, @problem, @cause, @fix, @how_fixed, @workflow_name, @created_at, @error_type, @node_type, @client_name)`,
  ).run(row);
  return row;
}

/** Past lessons with the same tags (error type and step type), from any client, newest first. */
export function lessonsFor(db: DB, issue: { category: string; node_type: string | null }, limit = 3): LessonRow[] {
  return db.prepare("SELECT * FROM hana_lessons WHERE signature = ? ORDER BY created_at DESC LIMIT ?").all(lessonSignature(issue), limit) as LessonRow[];
}

/** Error types too vague for a lesson from a different kind of step to help. */
const TOO_VAGUE = new Set(["unknown", "silent", "no_output"]);

/** Lessons with the same error type on a different kind of step: weaker, but often still the answer. */
export function relatedLessons(db: DB, issue: { category: string; node_type: string | null }, limit = 2): LessonRow[] {
  if (TOO_VAGUE.has(issue.category)) return [];
  return db
    .prepare("SELECT * FROM hana_lessons WHERE error_type = ? AND signature <> ? AND how_fixed <> 'recovered' ORDER BY created_at DESC LIMIT ?")
    .all(issue.category, lessonSignature(issue), limit) as LessonRow[];
}

/**
 * Saves a lesson unless the same one is already there (same tags, same
 * problem, same fix): the office meets the same cause in many jobs, and one
 * lesson says it. Returns the lesson, and whether it is new.
 */
export function addLessonOnce(db: DB, l: NewLesson): { lesson: LessonRow; added: boolean } {
  const same = db.prepare("SELECT * FROM hana_lessons WHERE signature = ? AND problem = ? AND fix = ? LIMIT 1").get(l.signature, l.problem, l.fix) as LessonRow | undefined;
  return same ? { lesson: same, added: false } : { lesson: addLesson(db, l), added: true };
}

/**
 * The lessons to read before building or reviewing a workflow that uses
 * these kinds of step: every lesson with a real cause for one of them, newest
 * first, each cause and fix once. Lessons that only say "it went away by
 * itself" teach nothing and are left out. Not tied to a client.
 */
export function lessonsForSteps(db: DB, nodeTypes: string[], limit = 8): LessonRow[] {
  const types = [...new Set(nodeTypes)].filter(Boolean);
  if (types.length === 0) return [];
  const rows = db
    .prepare(`SELECT * FROM hana_lessons WHERE how_fixed <> 'recovered' AND node_type IN (${types.map(() => "?").join(", ")}) ORDER BY created_at DESC, rowid DESC`)
    .all(...types) as LessonRow[];
  const seen = new Set<string>();
  return rows.filter((l) => l.cause && l.fix && !/^Not diagnosed/i.test(l.cause) && !seen.has(`${l.cause}|${l.fix}`) && !!seen.add(`${l.cause}|${l.fix}`)).slice(0, limit);
}

export function countLessons(db: DB): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM hana_lessons").get() as { n: number }).n;
}

// ---------- backups ----------

export function saveBackup(db: DB, issueId: string, workflowId: string, workflow: unknown): string {
  const id = randomUUID();
  db.prepare("INSERT INTO hana_backups (id, issue_id, workflow_id, workflow_json, created_at) VALUES (?, ?, ?, ?, ?)").run(id, issueId, workflowId, JSON.stringify(workflow), now());
  return id;
}

export function getBackup<T>(db: DB, id: string): { workflowId: string; workflow: T; createdAt: string } | undefined {
  const row = db.prepare("SELECT workflow_id, workflow_json, created_at FROM hana_backups WHERE id = ?").get(id) as { workflow_id: string; workflow_json: string; created_at: string } | undefined;
  return row ? { workflowId: row.workflow_id, workflow: JSON.parse(row.workflow_json) as T, createdAt: row.created_at } : undefined;
}

// ---------- check bookkeeping (in memory: when the last check ran) ----------

const state = (globalThis as unknown as { __hanaState?: { lastCheck: string | null; lastError: string | null; checking: boolean } }).__hanaState ??= {
  lastCheck: null, lastError: null, checking: false,
};
export const watchState = state;
