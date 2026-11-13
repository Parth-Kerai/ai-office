import { getDb, type DB } from "../db";
import { N8nError, n8nFromEnv } from "../n8n-client";
import { statusLight } from "./detect";
import { linkOf, officeBuilds, type BuildLink, type IssueContext } from "./builds";
import { canSpendOnIssue, type StoredDiagnosis } from "./diagnose";
import { canApply, type FixState } from "./fix";
import { listHandoffs, type HandoffRow } from "./handoffs";
import { countLessons, lessonsFor, listIssues, relatedLessons, watchState, type IssueRow, type LessonRow } from "./store";
import { CHECK_EVERY_MS, ensureWatchStarted, runCheck, type CheckResult } from "./watch";

/** One check with the n8n connection from .env. Never throws. */
export async function checkNow(): Promise<CheckResult> {
  try {
    return await runCheck(getDb(), n8nFromEnv());
  } catch (err) {
    const error = err instanceof N8nError ? err.message : err instanceof Error ? err.message : String(err);
    watchState.lastCheck = new Date().toISOString();
    watchState.lastError = error;
    return { ok: false, checkedAt: watchState.lastCheck, workflows: 0, liveWorkflows: 0, created: 0, reopened: 0, recovered: 0, officeWorkflows: 0, clients: 0, error };
  }
}

/** Starts the 2-minute background check (once per server process). */
export function startHanaWatch(): void {
  ensureWatchStarted(checkNow);
}

/** One issue as the UI shows it. Never contains keys or credential secrets. */
const handoffView = (h: HandoffRow) => ({
  id: h.id, issueId: h.issue_id, to: h.to, kind: h.kind, title: h.title, note: h.note,
  clientId: h.client_id, clientName: h.client_name, jobId: h.job_id, workflowName: h.workflow_name, status: h.status, createdAt: h.created_at,
  // Set once "Start redesign job" was pressed for this task.
  newJobId: h.new_job_id ?? null,
});
export type HandoffView = ReturnType<typeof handoffView>;

const lessonView = (l: LessonRow, match: "same error and step type" | "same error type") => ({
  workflow: l.workflow_name, client: l.client_name, errorType: l.error_type, nodeType: l.node_type, match,
  problem: l.problem, cause: l.cause, fix: l.fix, how: l.how_fixed, at: l.created_at,
});

export function issueView(db: DB, row: IssueRow, builds: Map<string, BuildLink> = officeBuilds(db), handoffs: HandoffRow[] = listHandoffs(db, { issueId: row.id })) {
  const link = linkOf(builds, row);
  let context: IssueContext | null = null;
  try {
    context = row.context_json ? (JSON.parse(row.context_json) as IssueContext) : null;
  } catch {
    context = null;
  }
  const diagnosis = row.diagnosis_json ? (JSON.parse(row.diagnosis_json) as StoredDiagnosis) : null;
  const fix = row.fix_json ? (JSON.parse(row.fix_json) as FixState) : null;
  const gate = canApply(fix);
  const spend = canSpendOnIssue(row);
  return {
    id: row.id, workflowId: row.workflow_id, workflowName: row.workflow_name,
    // Which client and job the workflow was built for (null: not built by the office).
    client: link && { id: link.clientId, name: link.clientName },
    job: link && { id: link.jobId, title: link.jobTitle, part: link.part },
    context,
    handoffs: handoffs.filter((h) => h.issue_id === row.id).map(handoffView),
    kind: row.kind, severity: row.severity, category: row.category,
    // "live": a real run or a switched-on workflow. "test": a manual run, a [TEST] copy, or a workflow that is not switched on.
    scope: row.scope === "test" ? ("test" as const) : ("live" as const),
    scopeLabel: row.scope !== "test" ? "Live" : row.execution_id || row.workflow_name.startsWith("[TEST]") ? "Test run" : "Not switched on",
    node: row.node, nodeType: row.node_type, message: row.message, errorRaw: row.error_raw,
    executionId: row.execution_id, seenCount: row.seen_count, firstSeen: row.first_seen, lastSeen: row.last_seen,
    status: row.status, resolvedHow: row.resolved_how,
    costUsd: row.cost_usd, costCapUsd: row.cost_cap_usd, canSpend: spend.ok, spendNote: spend.ok ? null : spend.reason,
    diagnosis,
    fix: fix && { ...fix, canApprove: gate.ok, approveNote: gate.ok ? null : gate.reason },
    // Shown first: what was learned from similar problems (not this issue's own lesson).
    // Lessons are matched by their tags (error type, step type), whichever client they came from.
    pastLessons: [
      ...lessonsFor(db, row).filter((l) => l.id !== row.lesson_id).map((l) => lessonView(l, "same error and step type")),
      ...relatedLessons(db, row).filter((l) => l.id !== row.lesson_id).map((l) => lessonView(l, "same error type")),
    ],
  };
}

export type IssueView = ReturnType<typeof issueView>;

/** Everything Hana's panel, her desk light and Sam's summary need. */
/** Open problems grouped by client, then job. Workflows the office did not build come last, under id null. */
export function issuesByClient(open: IssueRow[], builds: Map<string, BuildLink>, handoffs: HandoffRow[] = []) {
  type Group = { id: string | null; name: string; open: number; red: number; amber: number; handoffs: number; jobs: Array<{ id: string; title: string; open: number; red: number }> };
  const groups = new Map<string, Group>();
  const group = (id: string | null, name: string) => {
    const key = id ?? "";
    if (!groups.has(key)) groups.set(key, { id, name, open: 0, red: 0, amber: 0, handoffs: 0, jobs: [] });
    return groups.get(key)!;
  };
  // Every client and job with a workflow in n8n is listed, so the filters show them even when all is well.
  for (const b of builds.values()) {
    const g = group(b.clientId, b.clientName);
    if (!g.jobs.some((j) => j.id === b.jobId)) g.jobs.push({ id: b.jobId, title: b.jobTitle, open: 0, red: 0 });
  }
  for (const i of open) {
    const link = linkOf(builds, i);
    const g = group(link?.clientId ?? null, link?.clientName ?? "Other workflows in your n8n");
    g.open++;
    if (i.severity === "red") g.red++;
    else g.amber++;
    if (link) {
      let job = g.jobs.find((j) => j.id === link.jobId);
      if (!job) g.jobs.push((job = { id: link.jobId, title: link.jobTitle, open: 0, red: 0 }));
      job.open++;
      if (i.severity === "red") job.red++;
    }
  }
  for (const h of handoffs) if (h.status === "open") group(h.client_id, h.client_name ?? "Other workflows in your n8n").handoffs++;
  return [...groups.values()].sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : b.red - a.red || b.open - a.open || a.name.localeCompare(b.name)));
}

export function hanaOverview(db: DB = getDb()) {
  const open = listIssues(db, "open");
  // Blue cards: advice about how a workflow is set up. They never change the light or the problem counts.
  const advice = listIssues(db, "open", "only");
  const recent = listIssues(db, undefined, "with").filter((i) => i.status !== "open").sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 20);
  const builds = officeBuilds(db);
  const allHandoffs = listHandoffs(db);
  return {
    // Every workflow the office has pushed to n8n is watched, whoever the client is.
    watching: { officeWorkflows: [...builds.values()].filter((b) => b.part !== "test_copy").length, clients: new Set([...builds.values()].map((b) => b.clientId)).size },
    clients: issuesByClient(open, builds, allHandoffs),
    handoffs: allHandoffs.filter((h) => h.status === "open").map(handoffView),
    light: statusLight(open),
    counts: { red: open.filter((i) => i.severity === "red").length, amber: open.filter((i) => i.severity === "amber").length },
    lastCheck: watchState.lastCheck, checking: watchState.checking, lastError: watchState.lastError,
    everyMinutes: CHECK_EVERY_MS / 60_000,
    lessons: countLessons(db),
    open: open.map((r) => issueView(db, r, builds, allHandoffs)),
    advice: advice.map((r) => issueView(db, r, builds, allHandoffs)),
    closed: recent.map((r) => issueView(db, r, builds, allHandoffs)),
  };
}

export type HanaOverview = ReturnType<typeof hanaOverview>;
