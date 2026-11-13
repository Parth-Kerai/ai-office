import { latestOutput, type DB } from "../db";
import { cleanValue } from "../key-checks";
import { N8nError, isLive, type N8nClient, type N8nCredential, type N8nExecution, type N8nWorkflow } from "../n8n-client";
import { auditWorkflows } from "./audit";
import { officeBuilds, type BuildLink } from "./builds";
import { detectIssues, isTestCopy, isWatched, recheckOutcome, runTime, type DetectedIssue } from "./detect";
import { routeIssue } from "./handoffs";
import { addLesson, getMark, lessonSignature, listIssues, ownTestCopies, setMark, updateIssue, upsertIssues, watchState, type Mark } from "./store";

/** Hana looks every 2 minutes while the app is running. */
export const CHECK_EVERY_MS = 2 * 60_000;
/** The most runs n8n returns in one list. */
const LIST_LIMIT = 250;
/** How many runs one check may open in full. What is left over is read at the next check, 2 minutes later. */
const MAX_DETAILS = 60;
const MAX_FAILED_PER_WORKFLOW = 20;
/** The first time Hana sees a workflow she reads its newest few failures, not its whole history. */
const FIRST_LOOK_FAILED = 5;
/** The newest finished runs of each workflow are always read in full: hidden errors, "did nothing", and recoveries. */
const NEWEST_IN_FULL = 3;
const MAX_LIVE_WORKFLOWS = 40;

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
  /** New blue cards (advice). Not counted in `created`. */
  advice?: number;
  /** [TEST] copies among the watched workflows. */
  testWorkflows?: number;
  /** Failed runs found but not opened yet (read at the next check). */
  behind?: number;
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

const FINISHED = new Set(["success", "error", "crashed", "canceled"]);
const byTime = (a: N8nExecution, b: N8nExecution) => runTime(a).localeCompare(runTime(b)) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
const newestFirst = (a: N8nExecution, b: N8nExecution) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? ""));

/** Runs already opened in full, so the same run is not downloaded again 2 minutes later. */
const opened = ((globalThis as unknown as { __hanaRuns?: Map<string, N8nExecution> }).__hanaRuns ??= new Map<string, N8nExecution>());

/** The steps Rosa's test plan says must run on the happy path, per workflow the office built (and its [TEST] copy). */
function rosaPlans(db: DB, builds: Map<string, BuildLink>): Map<string, string[]> {
  const plans = new Map<string, string[]>();
  const perJob = new Map<string, string[]>();
  for (const [workflowId, link] of builds) {
    if (link.part === "error_workflow") continue;
    if (!perJob.has(link.jobId)) {
      let must: string[] = [];
      try {
        const rosa = latestOutput<{ testCases?: Array<{ kind?: string; mustRunNodes?: string[] }> }>(db, link.jobId, "rosa");
        must = [...new Set((rosa?.testCases ?? []).filter((t) => t.kind === "happy_path").flatMap((t) => t.mustRunNodes ?? []))];
      } catch {
        must = [];
      }
      perJob.set(link.jobId, must);
    }
    if (perJob.get(link.jobId)!.length) plans.set(workflowId, perJob.get(link.jobId)!);
  }
  return plans;
}

/**
 * One detection pass. Read-only on n8n: lists workflows, saved-login names and
 * executions, never changes anything there. No AI is used, so a check costs nothing.
 *
 * Every workflow is looked at (published or not, [TEST] copies, built here or
 * by the owner) and every kind of run (production, manual, retries,
 * sub-workflow and error-workflow runs). Per workflow a "last checked" mark is
 * kept, so runs that happened while the app was closed are read at the next check.
 */
export async function runCheck(db: DB, client: N8nClient, now = new Date(), opts: { ownerEmail?: string } = {}): Promise<CheckResult> {
  const result: CheckResult = { ok: false, checkedAt: now.toISOString(), workflows: 0, liveWorkflows: 0, created: 0, reopened: 0, recovered: 0, officeWorkflows: 0, clients: 0, error: null, advice: 0, testWorkflows: 0, behind: 0 };
  if (watchState.checking) return { ...result, error: "A check is already running." };
  watchState.checking = true;
  try {
    const everything = await allWorkflows(client);
    const own = ownTestCopies(db);
    const workflows = everything.list.filter((w) => isWatched(w) && !own.has(w.id));
    const byId = new Map(workflows.map((w) => [w.id, w]));
    const builds = officeBuilds(db);
    result.officeWorkflows = workflows.filter((w) => builds.has(w.id) && builds.get(w.id)!.part !== "test_copy").length;
    result.clients = new Set(workflows.flatMap((w) => (builds.has(w.id) ? [builds.get(w.id)!.clientId] : []))).size;
    const live = workflows.filter(isLive).slice(0, MAX_LIVE_WORKFLOWS);
    result.workflows = workflows.length;
    result.liveWorkflows = live.length;
    result.testWorkflows = workflows.filter(isTestCopy).length;

    // ---- which runs are there? (lists only: no run data yet) ----
    const summaries = new Map<string, N8nExecution>();
    const take = (list: N8nExecution[] | undefined) => {
      for (const e of list ?? []) {
        if (!e?.id || !e.workflowId || !byId.has(e.workflowId)) continue;
        const prev = summaries.get(e.id);
        summaries.set(e.id, prev?.data && !e.data ? { ...e, data: prev.data } : e);
      }
    };
    take((await client.listExecutions({ limit: LIST_LIMIT })).data);
    // Failed runs reach further back than the newest 250 of everything.
    take((await client.listExecutions({ status: "error", limit: LIST_LIMIT })).data);
    for (const status of ["running", "waiting"] as const) {
      try {
        take((await client.listExecutions({ status, limit: 50 })).data);
      } catch {
        /* stuck and waiting runs are simply not judged this time */
      }
    }
    const runsOf = (id: string) => [...summaries.values()].filter((e) => e.workflowId === id);
    // A switched-on workflow with nothing in those lists: look at its own history (has it stopped running?).
    for (const wf of live) if (runsOf(wf.id).length === 0) take((await client.listExecutions({ workflowId: wf.id, limit: 5 })).data);

    // ---- which of them to open in full ----
    let budget = MAX_DETAILS;
    const details = new Map<string, N8nExecution>();
    const open = async (e: N8nExecution): Promise<boolean> => {
      if (details.has(e.id)) return true;
      if (e.data) return details.set(e.id, e), true;
      const key = `${client.baseUrl}|${e.id}|${e.status}|${e.stoppedAt ?? ""}`;
      const cached = opened.get(key);
      if (cached) return details.set(e.id, cached), true;
      if (budget <= 0) return false;
      budget--;
      const full = await client.getExecution(e.id);
      opened.set(key, full);
      if (opened.size > 400) opened.delete(opened.keys().next().value as string);
      details.set(e.id, full);
      return true;
    };
    const marks = new Map<string, Mark>();
    for (const wf of workflows) {
      const done = runsOf(wf.id).filter((e) => FINISHED.has(String(e.status)) && runTime(e)).sort(byTime);
      if (done.length === 0) continue;
      const mark = getMark(db, wf.id);
      const fresh = mark ? done.filter((e) => runTime(e) > mark.runAt || (runTime(e) === mark.runAt && e.id !== mark.executionId)) : done;
      const failed = fresh.filter((e) => e.status === "error" || e.status === "crashed");
      // Catching up: oldest first, so nothing is skipped. First look: the newest few.
      const toRead = mark ? failed.slice(0, MAX_FAILED_PER_WORKFLOW) : failed.slice(-FIRST_LOOK_FAILED);
      let reached: N8nExecution | null = null;
      let unread = mark ? failed.length - toRead.length : 0;
      let blocked = false;
      for (const e of toRead) {
        if (!blocked && (await open(e))) reached = e;
        else {
          blocked = true; // out of budget for this check: the rest waits 2 minutes
          unread++;
        }
      }
      // While still catching up, the newest runs wait their turn (so every run is counted once, in order).
      if (unread === 0) for (const e of done.slice(-NEWEST_IN_FULL)) await open(e);
      result.behind! += unread;
      // Everything up to here has been looked at. If failures are left over, stop the mark before them.
      const upTo = unread > 0 ? reached : done[done.length - 1];
      if (upTo) marks.set(wf.id, { runAt: runTime(upTo), executionId: upTo.id });
    }

    // ---- judge ----
    const plans = rosaPlans(db, builds);
    const withData = [...details.values()];
    const ownerEmail = opts.ownerEmail ?? cleanValue(process.env.OWNER_TEST_EMAIL);
    const found = detectIssues({ workflows: everything.list, executions: withData, runs: [...summaries.values()], now, listComplete: everything.complete, plans, skipIds: own });
    let credentials: N8nCredential[] | null = null;
    try {
      credentials = await client.listCredentials();
    } catch {
      credentials = null; // "deleted login" is not checked this time
    }
    const setup = auditWorkflows({ workflows: everything.list, now, credentials, baseUrl: client.baseUrl, ownerEmail, skipIds: own });

    // One card per cause: when a failed run was traced to a switched-off step, that card covers it.
    const stepKey = (workflowId: string, node: string | null) => `${workflowId}|${node ?? ""}`;
    const blamed = new Set<string>([
      ...found.filter((f) => f.category === "disabled_step").map((f) => stepKey(f.workflowId, f.node)),
      ...listIssues(db, "open").filter((i) => i.category === "disabled_step" && i.kind !== "disabled_step").map((i) => stepKey(i.workflow_id, i.node)),
    ]);
    const problems: DetectedIssue[] = [...found, ...setup.filter((s) => !(s.kind === "disabled_step" && blamed.has(stepKey(s.workflowId, s.node))))];
    const stats = upsertIssues(db, problems.filter((p) => p.severity !== "blue"));
    result.created = stats.created;
    result.reopened = stats.reopened;
    result.advice = upsertIssues(db, problems.filter((p) => p.severity === "blue")).created;
    for (const [id, mark] of marks) setMark(db, id, mark);

    // ---- close what is no longer true ----
    const stillThere = new Set(problems.map((f) => f.fingerprint));
    const RUN_KINDS = new Set(["failed", "node_error", "empty_reply"]);
    for (const issue of listIssues(db, "open", "with")) {
      const wf = byId.get(issue.workflow_id);
      let how: "recovered" | "merged" | "removed" | null = null;
      if (!wf && everything.complete) {
        // The workflow was deleted or archived in n8n (for example a [TEST] copy replaced by a fresh one): nothing left to fix.
        how = "removed";
      } else if (RUN_KINDS.has(issue.kind)) {
        // A problem seen in a run closes when the next run of the same kind is clean:
        // a live problem needs a clean live run, a test-run problem any clean run.
        if (!wf) continue;
        const runs = withData.filter((e) => e.workflowId === issue.workflow_id && (issue.scope === "test" || e.mode !== "manual")).sort(newestFirst);
        // The same run, now described better (for example traced to its real cause): keep the better card only.
        const retold = !stillThere.has(issue.fingerprint) && !!issue.execution_id && found.some((f) => f.workflowId === issue.workflow_id && f.kind === issue.kind && f.runs?.some((r) => r.id === issue.execution_id));
        if (retold) how = "merged";
        else if (recheckOutcome({ kind: issue.kind, lastSeen: issue.last_seen }, runs, wf).state === "fixed") how = "recovered";
      } else if (stillThere.has(issue.fingerprint)) {
        continue;
      } else if (issue.kind === "silent" || issue.kind === "no_output" || issue.kind === "no_outcome") {
        if (wf && runsOf(issue.workflow_id).length > 0) how = "recovered";
      } else if (issue.kind === "stuck" || issue.kind === "slow") {
        if (wf) how = "recovered";
      } else if (everything.complete && wf) {
        // A setup problem (switched-off step, login, placeholder, webhook, schedule, broken link) that is no longer there.
        how = issue.kind === "disabled_step" && blamed.has(stepKey(issue.workflow_id, issue.node)) ? "merged" : "recovered";
      }
      if (!how) continue;
      updateIssue(db, issue.id, { status: "resolved", resolved_how: how });
      if (issue.severity !== "blue" && how === "recovered") result.recovered++;
      if (how === "recovered" && !issue.lesson_id && (RUN_KINDS.has(issue.kind) || issue.kind === "silent")) {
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

// ---------- the 2-minute timer ----------

const timer = globalThis as unknown as { __hanaTimer?: ReturnType<typeof setInterval>; __hanaEvery?: number };

/** Starts the background check (once per server process). The first check catches up on what happened while the app was closed. */
export function ensureWatchStarted(run: () => Promise<unknown>): void {
  if (timer.__hanaTimer && timer.__hanaEvery === CHECK_EVERY_MS) return;
  if (timer.__hanaTimer) clearInterval(timer.__hanaTimer); // the interval changed (code reload): restart with the new one
  timer.__hanaEvery = CHECK_EVERY_MS;
  timer.__hanaTimer = setInterval(() => void run().catch(() => {}), CHECK_EVERY_MS);
  // Don't keep the process alive just for this timer.
  (timer.__hanaTimer as { unref?: () => void }).unref?.();
  void run().catch(() => {});
}
