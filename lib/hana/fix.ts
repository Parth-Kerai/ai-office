import { randomBytes } from "node:crypto";
import { noteCantDo, syncCantDoFile } from "../cant-do";
import type { DB } from "../db";
import { cleanValue } from "../key-checks";
import { loadCatalog } from "../knowledge";
import { N8nError, isLive, pushAndVerify, type N8nClient, type N8nCredential, type N8nExecution, type N8nWorkflow, type N8nWorkflowInput } from "../n8n-client";
import { PARAMETER_PATH, SWITCH_ON_PATH, isSwitchOn, type Change } from "../schemas/hana";
import {
  TestRunError, autoTrigger, judgeExecution, latestExecutionSince, makeTestCopy, sendToTestWebhook, slowWebhookMessage, unsafeNodes, type TestResult, type TestSheet,
} from "../test-run";
import { checkWorkflow, type Wf } from "../workflow-checks";
import { recheckOutcome } from "./detect";
import type { StoredDiagnosis } from "./diagnose";
import { addLesson, getBackup, getIssue, lessonSignature, saveBackup, updateIssue, type IssueRow } from "./store";

/**
 * "Fix it for me". The rules, enforced here:
 *  - the live workflow is never touched until the owner approves
 *  - the fix is first applied to a [TEST] copy and run through the test system
 *  - approval is only possible after that test passed (canApply)
 *  - before the live workflow is changed, its current version is backed up,
 *    so one click puts it back (rollback)
 *  - nothing is ever deleted except Hana's own [TEST] copies, and a workflow
 *    that is switched off is never switched on
 */

export class FixError extends Error {}

// ---------- applying parameter changes (pure) ----------

type Step = string | number;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

export function parsePath(path: string): Step[] {
  if (!PARAMETER_PATH.test(path)) throw new FixError(`"${path}" is not a parameter path. Changes may only touch a step's parameters.`);
  const steps: Step[] = [];
  for (const m of path.matchAll(/\.?([A-Za-z_][\w-]*)|\[(\d+)\]/g)) steps.push(m[1] !== undefined ? m[1] : Number(m[2]));
  if (steps.some((s) => typeof s === "string" && FORBIDDEN_KEYS.has(s))) throw new FixError(`"${path}" is not allowed.`);
  return steps;
}

export function getAt(root: unknown, path: string): unknown {
  let cur: any = root;
  for (const s of parsePath(path)) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[s];
  }
  return cur;
}

function setAt(root: Record<string, unknown>, path: string, value: unknown): void {
  const steps = parsePath(path);
  let cur: any = root;
  for (let i = 0; i < steps.length - 1; i++) {
    const next = cur[steps[i]];
    // Only existing structure may be changed: a made-up path is refused, not created.
    if (next == null || typeof next !== "object") throw new FixError(`"${path}" does not exist in this step (stopped at "${steps.slice(0, i + 1).join(".")}").`);
    cur = next;
  }
  const last = steps[steps.length - 1];
  if (Array.isArray(cur) && (typeof last !== "number" || last > cur.length)) throw new FixError(`"${path}" points outside the list in this step.`);
  cur[last] = value;
}

export interface DiffLine {
  nodeName: string;
  path: string;
  before: unknown;
  after: unknown;
  why: string;
}

/** Returns a changed copy of the workflow and a before/after line per change. The input is not modified. */
export function applyChanges<T extends N8nWorkflowInput>(wf: T, changes: Change[]): { workflow: T; diff: DiffLine[] } {
  if (changes.length === 0) throw new FixError("There are no changes to apply.");
  const copy = structuredClone(wf);
  const diff: DiffLine[] = [];
  for (const c of changes) {
    const node = copy.nodes.find((n) => n.name === c.nodeName) as Record<string, unknown> | undefined;
    if (!node) throw new FixError(`There is no step named "${c.nodeName}" in this workflow.`);
    if (c.newValue === undefined) throw new FixError(`The change to "${c.nodeName}" has no new value.`);
    if (isSwitchOn(c)) {
      // The one change outside a step's parameters: switching a switched-off step back on. Never off.
      if (c.newValue !== true) throw new FixError(`A fix can switch the step "${c.nodeName}" back on, never off.`);
      if (node.disabled !== true) continue; // already on
      node.disabled = false;
      diff.push({ nodeName: c.nodeName, path: SWITCH_ON_PATH, before: false, after: true, why: c.why });
      continue;
    }
    node.parameters ??= {};
    const before = getAt(node, c.path);
    if (JSON.stringify(before) === JSON.stringify(c.newValue)) continue; // already that value
    setAt(node, c.path, structuredClone(c.newValue));
    diff.push({ nodeName: c.nodeName, path: c.path, before: before === undefined ? null : before, after: c.newValue, why: c.why });
  }
  if (diff.length === 0) throw new FixError("The workflow already has these values, so there is nothing to change.");
  return { workflow: copy, diff };
}

/** Structural problems the fix would ADD (ones the workflow already had are not the fix's fault). */
export function newStructuralProblems(before: N8nWorkflowInput, after: N8nWorkflowInput): string[] {
  const codes = new Set(["bad_connection", "duplicate_node_name", "bad_expression_ref"]);
  const run = (wf: N8nWorkflowInput) => checkWorkflow(wf as unknown as Wf, loadCatalog()).filter((i) => codes.has(i.code)).map((i) => i.message);
  const had = new Set(run(before));
  return run(after).filter((m) => !had.has(m));
}

// ---------- fix state ----------

export interface FixState {
  status: "prepared" | "tested" | "applied" | "rolled_back";
  /** Version of the live workflow the fix was prepared against. */
  baseVersionId: string | null;
  diff: DiffLine[];
  test: {
    workflowId: string; url: string; trigger: "webhook" | "manual"; webhookPath: string | null; httpMethod: string;
    changes: string[]; todo: string[]; switchedOff: string[]; sheetTab: string | null;
    /** The data the failed run received, replayed against the test copy. */
    payload: { body: unknown; query: Record<string, string> } | null;
    result: TestResult | null;
  };
  backupId: string | null;
  wasLive: boolean | null;
  preparedAt: string;
  appliedAt: string | null;
  rolledBackAt: string | null;
}

const fixOf = (issue: IssueRow) => (issue.fix_json ? (JSON.parse(issue.fix_json) as FixState) : null);
const diagnosisOf = (issue: IssueRow) => (issue.diagnosis_json ? (JSON.parse(issue.diagnosis_json) as StoredDiagnosis) : null);

/** The approval gate. A fix may be applied to the live workflow only after its test copy passed. Pure. */
export function canApply(fix: FixState | null): { ok: true } | { ok: false; reason: string } {
  if (!fix) return { ok: false, reason: "No fix has been prepared for this issue." };
  if (fix.status === "applied") return { ok: false, reason: "This fix is already applied." };
  if (fix.status === "rolled_back") return { ok: false, reason: "This fix was rolled back. Prepare it again to retry." };
  if (!fix.test.result) return { ok: false, reason: "The fix has not been tested yet. Run the test on the [TEST] copy first." };
  if (fix.test.result.status !== "pass") return { ok: false, reason: `The test did not pass (${fix.test.result.status}). A fix can only be approved after its test passes.` };
  if (fix.status !== "tested") return { ok: false, reason: "The fix has not been tested yet." };
  return { ok: true };
}

function testSheetFor(issueId: string, env: Record<string, string | undefined>): TestSheet | undefined {
  const id = cleanValue(env.TEST_SHEET_ID);
  return id ? { id, tab: `TEST hana ${issueId.slice(0, 4)}` } : undefined;
}

/** The trigger data of the failed run, to replay against the test copy. */
function triggerPayload(ex: N8nExecution | null, triggerName: string): FixState["test"]["payload"] {
  const item = ex?.data?.resultData?.runData?.[triggerName]?.[0]?.data?.main?.[0]?.[0]?.json as { body?: unknown; query?: Record<string, unknown> } | undefined;
  if (!item || item.body === undefined) return null;
  return { body: item.body, query: Object.fromEntries(Object.entries(item.query ?? {}).map(([k, v]) => [k, String(v)])) };
}

// ---------- 1. prepare: fix a [TEST] copy ----------

/**
 * Applies Hana's proposed changes to a COPY of the workflow and uploads it as
 * an inactive [TEST] workflow. The live workflow is only read.
 */
export async function prepareFix(
  db: DB, issueId: string, client: N8nClient, ownerEmail: string, env: Record<string, string | undefined> = process.env,
): Promise<FixState> {
  const issue = getIssue(db, issueId);
  if (!issue) throw new FixError("Issue not found.");
  const diagnosis = diagnosisOf(issue);
  if (!diagnosis) throw new FixError("Diagnose the issue first.");
  if (!diagnosis.canAutoFix) throw new FixError(`Hana can't fix this one herself: ${diagnosis.whyNotAutoFix ?? "it is not a change to the workflow"}. Use "Teach me".`);

  const live = await client.getWorkflow(issue.workflow_id);
  if (diagnosis.workflowVersionId && live.versionId && live.versionId !== diagnosis.workflowVersionId) {
    throw new FixError("The workflow was changed in n8n after Hana diagnosed it. Click Diagnose again, so the fix matches the current workflow.");
  }
  const { workflow: fixed, diff } = applyChanges(live, diagnosis.changes);
  const broke = newStructuralProblems(live, fixed);
  if (broke.length) throw new FixError(`The proposed fix would break the workflow, so it was not used: ${broke.join(" ")}`);

  let credentials: N8nCredential[] = [];
  try {
    credentials = await client.listCredentials();
  } catch {
    /* the header helper is skipped without them; listed under "to do" */
  }
  const sheet = testSheetFor(issueId, env);
  let copy;
  try {
    copy = makeTestCopy(fixed, ownerEmail, randomBytes(6).toString("hex"), { sheet, credentials, liveWorkflow: true });
  } catch (err) {
    if (err instanceof TestRunError) {
      // A fix Hana cannot prove because of how the workflow starts is a known limit (the owner's decision of 2026-11-15:
      // "Fix it for me" stays Webhook/Manual only for now): counted on the office's "Can't do yet" list.
      try {
        const starts = autoTrigger(live);
        if (starts.kind !== "webhook" && starts.kind !== "manual" && noteCantDo(db, "hana_fix_trigger", String(starts.node.type ?? ""))) syncCantDoFile(db);
      } catch {
        /* a workflow with no trigger at all is not that limit */
      }
      throw new FixError(`This fix can't be tested automatically. ${err.message} Use "Teach me" for this one.`);
    }
    throw err;
  }
  if (issue.node && copy.switchedOff.includes(issue.node)) {
    // A step that uses one of n8n's own data tables is off in every test copy of a live workflow, so a test never reads or
    // writes a real table. A fix on such a step cannot be proven: a known limit, counted on the office's "Can't do yet" list.
    const why = copy.changes.find((c) => c.startsWith(`"${issue.node}": switched off for the test`)) ?? "";
    if (/data table/.test(why) && noteCantDo(db, "hana_table_steps_off", issue.node_type)) syncCantDoFile(db);
    throw new FixError(`The failing step "${issue.node}" can't be run safely in a test (it could reach real people or change real data), so the fix can't be proven. Use "Teach me" for this one.`);
  }

  // Replace this issue's previous test copy (only ever a workflow named [TEST]).
  const previous = fixOf(issue);
  if (previous?.test.workflowId && previous.status !== "applied") {
    try {
      await client.deleteTestWorkflow(previous.test.workflowId);
    } catch {
      /* an old test copy left behind is harmless */
    }
  }
  const pushed = await pushAndVerify(client, copy.workflow);

  let failedRun: N8nExecution | null = null;
  if (issue.execution_id) {
    try {
      failedRun = await client.getExecution(issue.execution_id);
    } catch {
      failedRun = null;
    }
  }
  const triggerName = String((copy.workflow.nodes.find((n) => n.type === "n8n-nodes-base.webhook" && n.disabled !== true) ?? {}).name ?? "");
  const state: FixState = {
    status: "prepared", baseVersionId: live.versionId ?? null, diff,
    test: {
      workflowId: pushed.id, url: pushed.url, trigger: copy.trigger, webhookPath: copy.webhookPath, httpMethod: copy.httpMethod,
      changes: copy.changes, todo: copy.todo, switchedOff: copy.switchedOff, sheetTab: sheet?.tab ?? null,
      payload: copy.trigger === "webhook" ? triggerPayload(failedRun, triggerName) : null, result: null,
    },
    backupId: null, wasLive: null, preparedAt: new Date().toISOString(), appliedAt: null, rolledBackAt: null,
  };
  updateIssue(db, issueId, { fix_json: JSON.stringify(state) });
  return state;
}

// ---------- 2. test the copy (Rosa's rules) ----------

export const SLOW_WEBHOOK_MESSAGE = slowWebhookMessage("Run test");

/**
 * Runs the fixed [TEST] copy through the existing test system and judges the
 * run the way Rosa does: no step may fail, and the step that used to fail
 * must now run and produce output.
 */
export async function testFix(
  db: DB, issueId: string, client: N8nClient, ownerEmail: string,
  deps: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; tries?: number; env?: Record<string, string | undefined> } = {},
): Promise<TestResult> {
  const issue = getIssue(db, issueId);
  const fix = issue ? fixOf(issue) : null;
  if (!issue || !fix) throw new FixError("Prepare the fix first.");
  if (fix.status === "applied") throw new FixError("This fix is already applied.");
  const t = fix.test;

  const liveCopy = await client.getWorkflow(t.workflowId);
  const sheet = testSheetFor(issueId, deps.env ?? process.env);
  const unsafe = unsafeNodes(liveCopy, ownerEmail, { sheet: t.sheetTab ? sheet : undefined, mustStayOff: t.switchedOff });
  if (unsafe.length) throw new FixError(`Test not run, because the [TEST] copy in n8n could reach real people or real data:\n- ${unsafe.join("\n- ")}\nPrepare the fix again to get a fresh copy.`);

  const now = new Date().toISOString();
  const save = (result: TestResult) => {
    const next: FixState = { ...fix, status: result.status === "not_run" ? fix.status : "tested", test: { ...t, result } };
    updateIssue(db, issueId, { fix_json: JSON.stringify(next) });
    return result;
  };
  // A webhook that answers only when its last step is done can take longer than the sender waits
  // (a slow AI model, for example). That is not a connection problem: the run may well be going,
  // so its result is read like any other.
  let slow = false;
  if (t.trigger === "webhook") {
    const sent = await sendToTestWebhook(client.baseUrl, t.webhookPath!, t.httpMethod, t.payload ?? {}, deps.fetchImpl);
    slow = !sent.ok && sent.timedOut === true;
    if (!sent.ok && !slow) return save({ test: "fix", status: "not_run", message: sent.message, executionId: null, failedNode: null, nodesRun: [], at: now });
  }
  const since = t.trigger === "webhook" ? now : new Date(Date.now() - 10 * 60_000).toISOString();
  const ex = await latestExecutionSince(client, t.workflowId, since, { sleep: deps.sleep, tries: deps.tries });
  if (!ex) {
    return save({
      test: "fix", status: "not_run", executionId: null, failedNode: null, nodesRun: [], at: now,
      message: slow
        ? SLOW_WEBHOOK_MESSAGE
        : t.trigger === "webhook"
          ? "n8n received the test data, but no finished run was found yet. Press Run test again in a few seconds."
          : 'No run found in the last 10 minutes. Open the [TEST] copy in n8n, click "Execute workflow", then press Check result.',
    });
  }
  // Rosa's rules: no errors, and the step that failed must now run and produce something.
  const mustRun = issue.node && liveCopy.nodes.some((n) => n.name === issue.node) ? [issue.node] : [];
  return save(judgeExecution("fix", ex, now, { happyPath: true, mustRun, rowNodes: [], rowValues: [] }));
}

// ---------- 3. approve: apply to the live workflow ----------

/**
 * The ONLY place that changes a live workflow, and only when the owner
 * approved a fix whose test passed. Backs the workflow up first.
 */
export async function approveFix(db: DB, issueId: string, client: N8nClient): Promise<FixState> {
  const issue = getIssue(db, issueId);
  const fix = issue ? fixOf(issue) : null;
  const gate = canApply(fix);
  if (!issue || !fix || !gate.ok) throw new FixError(gate.ok ? "Issue not found." : gate.reason);
  const diagnosis = diagnosisOf(issue)!;

  const live = await client.getWorkflow(issue.workflow_id);
  if (fix.baseVersionId && live.versionId && live.versionId !== fix.baseVersionId) {
    throw new FixError("The workflow was changed in n8n after this fix was prepared, so it was not applied. Diagnose and prepare the fix again.");
  }
  const { workflow: fixed } = applyChanges(live, diagnosis.changes);

  const backupId = saveBackup(db, issueId, live.id, live);
  const wasLive = isLive(live);
  try {
    // publishIfActive: a published workflow gets the fix live at once; one that is switched off stays off.
    await client.updateWorkflow(live.id, fixed, { publishIfActive: wasLive });
  } catch (err) {
    throw new FixError(`n8n did not accept the change, so the workflow is as it was: ${err instanceof N8nError ? err.message : String(err)}`);
  }
  const saved = await client.getWorkflow(live.id);
  const missing = fix.diff.filter((d) => {
    const node = saved.nodes.find((n) => n.name === d.nodeName);
    if (d.path === SWITCH_ON_PATH) return !node || node.disabled === true;
    return JSON.stringify(getAt(node, d.path)) !== JSON.stringify(d.after);
  });
  if (missing.length) throw new FixError(`n8n saved the workflow, but ${missing.length} change(s) are not in it. Use Roll back to restore the previous version, then check the workflow in n8n.`);

  const next: FixState = { ...fix, status: "applied", backupId, wasLive, appliedAt: new Date().toISOString() };
  const lesson = addLesson(db, {
    signature: lessonSignature(issue), workflow_id: issue.workflow_id, problem: issue.message, cause: diagnosis.cause, fix: diagnosis.fixSummary, how_fixed: "fixed_by_hana", workflow_name: issue.workflow_name,
  });
  updateIssue(db, issueId, { fix_json: JSON.stringify(next), status: "resolved", resolved_how: "fixed_by_hana", lesson_id: lesson.id });
  return next;
}

// ---------- 4. roll back ----------

/** Puts the workflow back exactly as it was before the fix was applied. */
export async function rollbackFix(db: DB, issueId: string, client: N8nClient): Promise<FixState> {
  const issue = getIssue(db, issueId);
  const fix = issue ? fixOf(issue) : null;
  if (!issue || !fix) throw new FixError("There is no fix to roll back.");
  if (fix.status !== "applied" || !fix.backupId) throw new FixError("Only a fix that was applied can be rolled back.");
  const backup = getBackup<N8nWorkflow>(db, fix.backupId);
  if (!backup || backup.workflowId !== issue.workflow_id) throw new FixError("The backup for this fix could not be found.");

  const current = await client.getWorkflow(issue.workflow_id);
  try {
    await client.updateWorkflow(issue.workflow_id, backup.workflow, { publishIfActive: isLive(current) });
  } catch (err) {
    throw new FixError(`n8n did not accept the rollback: ${err instanceof N8nError ? err.message : String(err)}`);
  }
  const next: FixState = { ...fix, status: "rolled_back", rolledBackAt: new Date().toISOString() };
  updateIssue(db, issueId, { fix_json: JSON.stringify(next), status: "open", resolved_how: null });
  return next;
}

// ---------- "Did it work?" ----------

/** Re-checks the workflow's newest runs. Resolves the issue and saves a lesson when the problem is gone. */
export async function recheckIssue(db: DB, issueId: string, client: N8nClient): Promise<{ state: "fixed" | "still_failing" | "no_new_run"; detail: string }> {
  const issue = getIssue(db, issueId);
  if (!issue) throw new FixError("Issue not found.");
  const { data } = await client.listExecutions({ workflowId: issue.workflow_id, limit: 5, includeData: true });
  // A setup problem (no run behind it) is re-judged by Check now, not by looking for a newer run.
  if (!["failed", "node_error", "empty_reply", "silent", "no_output", "no_outcome", "stuck", "slow"].includes(issue.kind)) {
    return { state: "no_new_run", detail: "This card is about how the workflow is set up, not about one run. After you change it in n8n, press Check now: the card closes by itself when the problem is gone." };
  }
  const outcome = recheckOutcome({ kind: issue.kind, lastSeen: issue.last_seen }, data.sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? ""))));
  if (outcome.state === "fixed" && issue.status !== "resolved") {
    const diagnosis = diagnosisOf(issue);
    const lesson = issue.lesson_id
      ? null
      : addLesson(db, {
          signature: lessonSignature(issue), workflow_id: issue.workflow_id, problem: issue.message, workflow_name: issue.workflow_name, how_fixed: "taught",
          cause: diagnosis?.cause ?? "Not diagnosed.", fix: diagnosis?.fixSummary ?? "Fixed by hand in n8n.",
        });
    updateIssue(db, issueId, { status: "resolved", resolved_how: "taught", ...(lesson ? { lesson_id: lesson.id } : {}) });
  }
  return outcome;
}
