import type { DB } from "../db";
import { N8nError, isLive, type N8nClient, type N8nExecution, type N8nWorkflow } from "../n8n-client";
import { officeBuilds } from "./builds";
import { detectIssues, isWatched, recheckOutcome } from "./detect";
import { routeIssue } from "./handoffs";
import { addLesson, lessonSignature, listIssues, updateIssue, upsertIssues, watchState } from "./store";

/** How many API calls one check may spend on reading execution details. */
const MAX_FAILED_DETAILS = 15;
const MAX_LIVE_WORKFLOWS = 40;
export const CHECK_EVERY_MS = 10 * 60_000;

export interface CheckResult {
  ok: boolean;
  checkedAt: string;
  workflows: number;
  liveWorkflows: number;
  created: number;
  reopened: number;
  recovered: number;
  /** Workflows built by the office (linked to a client and job) that were found in n8n, and how many clients they belong to. */
  officeWorkflows: number;
  clients: number;
  error: string | null;
}

async function allWorkflows(client: N8nClient): Promise<{ list: N8nWorkflow[]; complete: boolean }> {
  const list: N8nWorkflow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await client.listWorkflows({ limit: 100, cursor });
    list.push(...res.data);
    if (!res.nextCursor) return { list, complete: true };
    cursor = res.nextCursor;
  }
  return { list, complete: false };
}

/**
 * One detection pass. Read-only on n8n: lists workflows and executions,
 * never changes anything there. No AI is used, so a check costs nothing.
 */
export async function runCheck(db: DB, client: N8nClient, now = new Date()): Promise<CheckResult> {
  const result: CheckResult = { ok: false, checkedAt: now.toISOString(), workflows: 0, liveWorkflows: 0, created: 0, reopened: 0, recovered: 0, officeWorkflows: 0, clients: 0, error: null };
  if (watchState.checking) return { ...result, error: "A check is already running." };
  watchState.checking = true;
  try {
    const everything = await allWorkflows(client);
    const workflows = everything.list.filter(isWatched);
    const builds = officeBuilds(db);
    result.officeWorkflows = workflows.filter((w) => builds.has(w.id)).length;
    result.clients = new Set(workflows.flatMap((w) => (builds.has(w.id) ? [builds.get(w.id)!.clientId] : []))).size;
    const watchedIds = new Set(workflows.map((w) => w.id));
    const live = workflows.filter(isLive).slice(0, MAX_LIVE_WORKFLOWS);
    result.workflows = workflows.length;
    result.liveWorkflows = live.length;

    const executions = new Map<string, N8nExecution>();
    // Failed runs anywhere (newest first), with their details.
    const failed = (await client.listExecutions({ status: "error", limit: 50 })).data.filter((e) => e.workflowId && watchedIds.has(e.workflowId));
    for (const e of failed.slice(0, MAX_FAILED_DETAILS)) executions.set(e.id, await client.getExecution(e.id));
    // The latest few runs of every live workflow: for silent / no-output / step-level errors, and to see recoveries.
    for (const wf of live) {
      const { data } = await client.listExecutions({ workflowId: wf.id, limit: 3, includeData: true });
      for (const e of data) if (!executions.has(e.id)) executions.set(e.id, e);
    }

    const found = detectIssues({ workflows: everything.list, executions: [...executions.values()], now, listComplete: everything.complete });
    const stats = upsertIssues(db, found);
    result.created = stats.created;
    result.reopened = stats.reopened;

    // Problems that went away on their own: a newer clean run exists.
    const stillThere = new Set(found.map((f) => f.fingerprint));
    for (const issue of listIssues(db, "open")) {
      if (stillThere.has(issue.fingerprint)) continue;
      const runs = [...executions.values()].filter((e) => e.workflowId === issue.workflow_id).sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")));
      const gone = issue.kind === "broken_link"
        ? everything.complete && watchedIds.has(issue.workflow_id)
        : issue.kind === "silent" || issue.kind === "no_output"
        ? runs.length > 0 && watchedIds.has(issue.workflow_id)
        : recheckOutcome({ kind: issue.kind, lastSeen: issue.last_seen }, runs.filter((e) => e.mode !== "manual")).state === "fixed";
      if (!gone) continue;
      updateIssue(db, issue.id, { status: "resolved", resolved_how: "recovered" });
      result.recovered++;
      if (!issue.lesson_id && issue.kind !== "no_output" && issue.kind !== "broken_link") {
        const lesson = addLesson(db, {
          signature: lessonSignature(issue), workflow_id: issue.workflow_id, problem: issue.message, workflow_name: issue.workflow_name, how_fixed: "recovered",
          cause: issue.category === "external_service" || issue.category === "quota" ? "A temporary problem on the other app's side." : "Not diagnosed: it stopped happening before anyone looked.",
          fix: "Nothing was changed. A later run finished without the error.",
        });
        updateIssue(db, issue.id, { lesson_id: lesson.id });
      }
    }
    // Pass work on to the right agent (saved logins -> Omar, ...) and close what is no longer needed.
    for (const issue of listIssues(db)) routeIssue(db, issue.id, builds);
    result.ok = true;
    watchState.lastError = null;
  } catch (err) {
    result.error = err instanceof N8nError ? err.message : err instanceof Error ? err.message : String(err);
    watchState.lastError = result.error;
  } finally {
    watchState.checking = false;
    watchState.lastCheck = result.checkedAt;
  }
  return result;
}

// ---------- the 10-minute timer ----------

const timer = globalThis as unknown as { __hanaTimer?: ReturnType<typeof setInterval> };

/** Starts the background check (once per server process). */
export function ensureWatchStarted(run: () => Promise<unknown>): void {
  if (timer.__hanaTimer) return;
  timer.__hanaTimer = setInterval(() => void run().catch(() => {}), CHECK_EVERY_MS);
  // Don't keep the process alive just for this timer.
  (timer.__hanaTimer as { unref?: () => void }).unref?.();
  void run().catch(() => {});
}
