import { getDb, type DB } from "../db";
import { N8nError, n8nFromEnv } from "../n8n-client";
import { statusLight } from "./detect";
import { canSpendOnIssue, type StoredDiagnosis } from "./diagnose";
import { canApply, type FixState } from "./fix";
import { countLessons, lessonsFor, listIssues, watchState, type IssueRow } from "./store";
import { CHECK_EVERY_MS, ensureWatchStarted, runCheck, type CheckResult } from "./watch";

/** One check with the n8n connection from .env. Never throws. */
export async function checkNow(): Promise<CheckResult> {
  try {
    return await runCheck(getDb(), n8nFromEnv());
  } catch (err) {
    const error = err instanceof N8nError ? err.message : err instanceof Error ? err.message : String(err);
    watchState.lastCheck = new Date().toISOString();
    watchState.lastError = error;
    return { ok: false, checkedAt: watchState.lastCheck, workflows: 0, liveWorkflows: 0, created: 0, reopened: 0, recovered: 0, error };
  }
}

/** Starts the 10-minute background check (once per server process). */
export function startHanaWatch(): void {
  ensureWatchStarted(checkNow);
}

/** One issue as the UI shows it. Never contains keys or credential secrets. */
export function issueView(db: DB, row: IssueRow) {
  const diagnosis = row.diagnosis_json ? (JSON.parse(row.diagnosis_json) as StoredDiagnosis) : null;
  const fix = row.fix_json ? (JSON.parse(row.fix_json) as FixState) : null;
  const gate = canApply(fix);
  const spend = canSpendOnIssue(row);
  return {
    id: row.id, workflowId: row.workflow_id, workflowName: row.workflow_name,
    kind: row.kind, severity: row.severity, category: row.category,
    node: row.node, nodeType: row.node_type, message: row.message, errorRaw: row.error_raw,
    executionId: row.execution_id, seenCount: row.seen_count, firstSeen: row.first_seen, lastSeen: row.last_seen,
    status: row.status, resolvedHow: row.resolved_how,
    costUsd: row.cost_usd, costCapUsd: row.cost_cap_usd, canSpend: spend.ok, spendNote: spend.ok ? null : spend.reason,
    diagnosis,
    fix: fix && { ...fix, canApprove: gate.ok, approveNote: gate.ok ? null : gate.reason },
    // Shown first: what was learned from similar problems (not this issue's own lesson).
    pastLessons: lessonsFor(db, row).filter((l) => l.id !== row.lesson_id).map((l) => ({ workflow: l.workflow_name, problem: l.problem, cause: l.cause, fix: l.fix, how: l.how_fixed, at: l.created_at })),
  };
}

export type IssueView = ReturnType<typeof issueView>;

/** Everything Hana's panel, her desk light and Sam's summary need. */
export function hanaOverview(db: DB = getDb()) {
  const open = listIssues(db, "open");
  const recent = listIssues(db).filter((i) => i.status !== "open").slice(0, 15);
  return {
    light: statusLight(open),
    counts: { red: open.filter((i) => i.severity === "red").length, amber: open.filter((i) => i.severity === "amber").length },
    lastCheck: watchState.lastCheck, checking: watchState.checking, lastError: watchState.lastError,
    everyMinutes: CHECK_EVERY_MS / 60_000,
    lessons: countLessons(db),
    open: open.map((r) => issueView(db, r)),
    closed: recent.map((r) => issueView(db, r)),
  };
}

export type HanaOverview = ReturnType<typeof hanaOverview>;
