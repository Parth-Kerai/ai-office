import type { N8nExecution, N8nWorkflow } from "../n8n-client";
import { attachedTo, buildGraph, calledWorkflowId, credentialsOfNode, partsOf, workflowRole, workflowsSharingCredentials, type IssueContext } from "./builds";

/**
 * Hana's detection rules. Pure: given workflows and executions already read
 * from n8n, decide what is wrong. No network, no database, no AI.
 */

export type IssueKind = "failed" | "node_error" | "silent" | "no_output" | "broken_link";
export type Severity = "red" | "amber";
export type Category =
  | "credentials" | "quota" | "wrong_resource" | "bad_expression" | "field_mismatch"
  | "external_service" | "node_config" | "silent" | "no_output" | "unknown";

export interface DetectedIssue {
  /** Same problem seen again gets the same fingerprint. */
  fingerprint: string;
  workflowId: string;
  workflowName: string;
  kind: IssueKind;
  severity: Severity;
  category: Category;
  node: string | null;
  nodeType: string | null;
  errorRaw: string | null;
  /** Plain-English, beginner-level explanation. */
  message: string;
  executionId: string | null;
  at: string;
  /** Kind of build, AI agent part, sub-workflow, saved logins. */
  context?: IssueContext;
}

/** The app's own test copies and archived workflows are not watched. */
export function isWatched(wf: Pick<N8nWorkflow, "name" | "isArchived">): boolean {
  return wf.isArchived !== true && !String(wf.name ?? "").startsWith("[TEST]");
}

// ---------- plain-English error classification ----------

const RULES: Array<{ category: Category; test: RegExp; say: (node: string) => string }> = [
  {
    category: "credentials",
    test: /invalid_grant|token (has )?(been )?expired|expired or revoked|unauthori[sz]ed|\b401\b|\b403\b|forbidden|invalid (api )?key|credentials? (not found|could not|are not|is not)|authentication failed|authori[sz]ation failed|check your credentials|refresh token|access token|no credentials|permission denied|insufficient (authentication|permission)/i,
    say: (n) => `${n} could not sign in to the app it talks to. The saved login (credential) is missing, expired, or doesn't have permission.`,
  },
  {
    category: "quota",
    test: /\b429\b|quota|rate.?limit|too many requests|resource_exhausted|exceeded your current|limit (was )?exceeded|billing/i,
    say: (n) => `${n} was refused because the app's usage limit was reached (too many requests, or the plan's quota ran out).`,
  },
  {
    category: "field_mismatch",
    test: /column names were updated|column .* (not found|does not exist|doesn't exist)|could not find column|no column|missing (required )?(field|column|parameter|property)|field .* (is required|not found)|required (field|property)/i,
    say: (n) => `${n} expected columns or fields that are not there (or are named differently) in the data or the sheet.`,
  },
  {
    category: "bad_expression",
    test: /expressionerror|invalid expression|is not defined|cannot read propert|undefined \(reading|is not a function|unexpected token|syntaxerror|referenced node|no (data|item) (with|found)|paired item|can't get data for expression|invalid syntax/i,
    say: (n) => `${n} has a formula (expression) or code that broke, usually because it reads a value that wasn't there.`,
  },
  {
    category: "wrong_resource",
    test: /unable to parse range|requested entity was not found|sheet with (the )?(name|id)|spreadsheet.*not found|\b404\b|not found|does(n't| not) exist|no such|resource .* (could not be|cannot be) found|invalid (id|url)/i,
    say: (n) => `${n} pointed at something that doesn't exist: a wrong sheet, tab, file, ID or address.`,
  },
  {
    category: "external_service",
    test: /\b50[0-9]\b|bad gateway|service unavailable|gateway time-?out|timed? ?out|econnreset|econnrefused|enotfound|etimedout|socket hang up|network|connection (was )?(closed|refused|reset)|temporarily unavailable|internal server error/i,
    say: (n) => `${n} could not reach the other app, or that app had a problem of its own. This is often temporary.`,
  },
  {
    category: "node_config",
    test: /bad request|\b400\b|invalid (value|parameter|argument|input|json|request)|parameter .* (is required|missing)|malformed|not valid|validation/i,
    say: (n) => `${n} sent something the other app rejected. A setting or value in this step is not what the app accepts.`,
  },
];

/** Category and beginner-level sentence for a raw n8n error. Deterministic, free. */
export function plainError(raw: string | null | undefined, node: string | null): { category: Category; message: string } {
  const text = String(raw ?? "").trim();
  const name = node ? `The step "${node}"` : "A step";
  for (const r of RULES) if (r.test.test(text)) return { category: r.category, message: r.say(name) };
  return { category: "unknown", message: `${name} stopped with an error Hana doesn't recognise yet. Click Diagnose for an explanation.` };
}

/** Removes ids, numbers and quoted values so the same kind of error matches itself. */
function normalise(raw: string): string {
  return raw.toLowerCase().replace(/["'`].*?["'`]/g, "\"…\"").replace(/[0-9a-f]{8,}|\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 120);
}

// ---------- reading an execution ----------

type RunData = NonNullable<NonNullable<NonNullable<N8nExecution["data"]>["resultData"]>["runData"]>;

const items = (runs: RunData[string]) => runs.flatMap((r) => (r.data?.main ?? []).flatMap((b) => b ?? []));

/** A node set to "continue on error" is marked success; its failure shows as an item that is exactly { error }. */
function continuedError(runs: RunData[string]): string | null {
  for (const item of items(runs)) {
    const json = item?.json ?? {};
    if (Object.keys(json).length === 1 && typeof json.error === "string") return json.error;
  }
  return null;
}

export interface ExecutionProblem {
  node: string | null;
  error: string;
  /** true when the whole execution failed; false when a node failed but the run carried on. */
  fatal: boolean;
}

/** The first thing that went wrong in an execution, or null if nothing did. */
export function executionProblem(ex: N8nExecution): ExecutionProblem | null {
  const result = ex.data?.resultData;
  const failed = ex.status === "error" || ex.status === "crashed";
  if (failed) {
    const runNode = Object.entries(result?.runData ?? {}).find(([, runs]) => runs.some((r) => r.error));
    const node = result?.error?.node?.name ?? runNode?.[0] ?? result?.lastNodeExecuted ?? null;
    const err = result?.error ?? runNode?.[1].find((r) => r.error)?.error;
    const error = [err?.message, err?.description].filter(Boolean).join(" — ") || (ex.status === "crashed" ? "The execution crashed (n8n ran out of memory or was restarted)." : "The execution failed without an error message.");
    return { node, error, fatal: true };
  }
  if (ex.status !== "success") return null;
  for (const [node, runs] of Object.entries(result?.runData ?? {})) {
    const hard = runs.find((r) => r.error)?.error;
    const soft = hard ? null : continuedError(runs);
    if (hard || soft) return { node, error: hard ? [hard.message, hard.description].filter(Boolean).join(" — ") : soft!, fatal: false };
  }
  return null;
}

/** True when a successful run did nothing: no step after the trigger produced any item. */
export function producedNothing(ex: N8nExecution, wf: Pick<N8nWorkflow, "nodes">): boolean {
  if (ex.status !== "success") return false;
  const runData = ex.data?.resultData?.runData;
  if (!runData) return false; // no data to judge from
  const triggers = new Set((wf.nodes ?? []).filter((n) => isTrigger(String(n.type))).map((n) => String(n.name)));
  const others = Object.entries(runData).filter(([name]) => !triggers.has(name));
  return others.every(([, runs]) => items(runs).length === 0);
}

const isTrigger = (type: string) => /trigger$/i.test(type) || type === "n8n-nodes-base.webhook";

// ---------- schedules ----------

const UNIT_MS: Record<string, number> = { seconds: 1_000, minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000, months: 31 * 86_400_000 };

/**
 * How often a workflow with a Schedule Trigger should run, in milliseconds.
 * Null when it has none, or uses a cron expression (not guessed).
 */
export function expectedIntervalMs(wf: Pick<N8nWorkflow, "nodes">): number | null {
  const intervals: number[] = [];
  for (const n of wf.nodes ?? []) {
    if (n.type !== "n8n-nodes-base.scheduleTrigger" || n.disabled === true) continue;
    const rules = ((n.parameters as { rule?: { interval?: Array<Record<string, unknown>> } } | undefined)?.rule?.interval ?? []) as Array<Record<string, unknown>>;
    for (const r of rules) {
      const field = String(r.field ?? "days");
      if (field === "cronExpression" || !(field in UNIT_MS)) return null;
      const every = Number(r[`${field}Interval`] ?? 1);
      intervals.push(UNIT_MS[field] * (Number.isFinite(every) && every > 0 ? every : 1));
    }
  }
  return intervals.length ? Math.min(...intervals) : null;
}

function ago(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 90) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hours`;
  return `${Math.round(h / 24)} days`;
}
const every = (ms: number) => (ms % 3_600_000 === 0 && ms >= 3_600_000 ? `${ms / 3_600_000} hour${ms === 3_600_000 ? "" : "s"}` : `${Math.round(ms / 60_000)} minutes`);

// ---------- the detector ----------

export interface DetectInput {
  /** Every workflow in n8n. Test copies and archived ones are not watched, but are needed to tell "deleted" from "archived". */
  workflows: N8nWorkflow[];
  /** Executions with data, newest first (failed ones, plus the latest few per live workflow). */
  executions: N8nExecution[];
  now: Date;
  /** false when the workflow list was cut short: "no longer exists" checks are skipped then. */
  listComplete?: boolean;
}

const live = (wf: N8nWorkflow) => wf.activeVersionId != null || wf.active === true;
/** Runs the owner started by hand in the editor are their own experiments, not production problems. */
const production = (ex: N8nExecution) => ex.mode !== "manual";

const errText = (e: { message?: string; description?: string | null } | undefined) => [e?.message, e?.description].filter(Boolean).join(" — ");
function nameList(names: string[]): string {
  const shown = names.slice(0, 3).map((n) => `"${n}"`).join(", ");
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
}

/**
 * n8n often reports an AI step's failure on the step itself, while the part
 * that really failed (its chat model, memory or a tool) has its own error.
 */
function culprit(wf: N8nWorkflow, ex: N8nExecution, p: ExecutionProblem): { node: string | null; error: string } {
  const runData = ex.data?.resultData?.runData ?? {};
  for (const part of partsOf(wf, p.node)) {
    const err = runData[part.name]?.find((r) => r.error)?.error;
    if (err) return { node: part.name, error: errText(err) || p.error };
  }
  return { node: p.node, error: p.error };
}

export function detectIssues({ workflows, executions, now, listComplete = true }: DetectInput): DetectedIssue[] {
  const out = new Map<string, DetectedIssue>();
  const add = (i: DetectedIssue) => {
    const prev = out.get(i.fingerprint);
    if (!prev || i.at > prev.at) out.set(i.fingerprint, i);
  };
  const byWorkflow = new Map<string, N8nExecution[]>();
  for (const ex of executions) {
    if (!ex.workflowId) continue;
    byWorkflow.set(ex.workflowId, [...(byWorkflow.get(ex.workflowId) ?? []), ex]);
  }
  const watched = workflows.filter(isWatched);
  const byId = new Map(workflows.map((w) => [w.id, w]));
  const graph = buildGraph(watched);

  for (const wf of watched) {
    const runs = (byWorkflow.get(wf.id) ?? []).filter(production).sort((a, b) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")));
    const nodeOf = (name: string | null) => wf.nodes?.find((n) => n.name === name);
    const typeOf = (name: string | null) => String(nodeOf(name)?.type ?? "") || null;

    // What kind of build this is, and who depends on it.
    const role = workflowRole(wf);
    const callers = graph.callers.get(wf.id) ?? [];
    const guarded = graph.guards.get(wf.id) ?? [];
    const inUse = live(wf) || callers.some(live) || guarded.some(live);
    const base: IssueContext = {
      role,
      ...(callers.length || guarded.length ? { parents: [...callers, ...guarded].map((w) => w.id) } : {}),
      ...(callers.length ? { calledBy: callers.map((w) => w.name) } : {}),
      ...(guarded.length ? { guards: guarded.map((w) => w.name) } : {}),
    };
    const roleNote =
      role === "error_workflow"
        ? guarded.length
          ? ` This is an error workflow: the alarm that tells you when ${nameList(guarded.map((w) => w.name))} fail${guarded.length === 1 ? "s" : ""}. While it is broken, those failures can go unnoticed.`
          : " This is an error workflow (it runs when another workflow fails)."
        : role === "sub_workflow"
          ? callers.length
            ? ` This is a sub-workflow, run by ${nameList(callers.map((w) => w.name))}.`
            : " This is a sub-workflow (another workflow runs it)."
          : "";

    // 1 + 2. Failed executions, and runs that "succeeded" although a step failed.
    for (const ex of runs) {
      const p = executionProblem(ex);
      if (!p) continue;
      const c = culprit(wf, ex, p);
      const { category, message } = plainError(c.error, c.node);
      const kind: IssueKind = p.fatal ? "failed" : "node_error";
      const ai = attachedTo(wf, c.node);
      const calls = nodeOf(c.node) ? calledWorkflowId(nodeOf(c.node) as Parameters<typeof calledWorkflowId>[0]) : null;
      const creds = category === "credentials" ? credentialsOfNode(wf, c.node) : [];
      const shared = creds.length ? workflowsSharingCredentials(watched, creds, wf.id) : [];
      const context: IssueContext = {
        ...base,
        ...(ai ? { ai: { agent: ai.agent, part: ai.part } } : {}),
        ...(calls ? { subWorkflow: { id: calls, name: byId.get(calls)?.name ?? null } } : {}),
        ...(creds.length ? { credentials: creds.map(({ type, name }) => ({ type, name })) } : {}),
        ...(shared.length ? { sharedWith: shared } : {}),
      };
      const notes =
        (ai ? ` It is the ${ai.part} plugged into the AI step "${ai.agent}".` : "") +
        (calls ? ` This step runs another workflow${byId.get(calls) ? ` ("${byId.get(calls)!.name}")` : ""}. The cause is usually inside that workflow: look for its own problem card.` : "") +
        roleNote;
      add({
        fingerprint: `${wf.id}|${kind}|${c.node ?? "-"}|${category}|${normalise(c.error)}`,
        workflowId: wf.id, workflowName: wf.name, kind,
        severity: p.fatal && inUse ? "red" : "amber",
        category, node: c.node, nodeType: typeOf(c.node), errorRaw: c.error.slice(0, 1500),
        message: `${message}${notes}${p.fatal ? "" : " The workflow carried on, so nothing looked wrong from outside."}`,
        executionId: ex.id ?? null, at: ex.stoppedAt ?? ex.startedAt ?? now.toISOString(),
        context,
      });
    }
    if (!live(wf)) continue;

    // 3. Links to other workflows that are gone: nothing fails until the day it is needed.
    if (listComplete) {
      const gone = (id: string) => (!byId.has(id) ? "no longer exists in n8n" : byId.get(id)!.isArchived === true ? "was archived in n8n" : null);
      const handler = (wf.settings as { errorWorkflow?: unknown } | undefined)?.errorWorkflow;
      const why = typeof handler === "string" && handler.trim() ? gone(handler.trim()) : null;
      if (why) {
        add({
          fingerprint: `${wf.id}|broken_link|error_workflow`,
          workflowId: wf.id, workflowName: wf.name, kind: "broken_link", severity: "amber", category: "wrong_resource",
          node: null, nodeType: null, errorRaw: null,
          message: `This workflow's error workflow (the one that should warn you when it fails) ${why}. If this workflow fails, nobody is told.`,
          executionId: null, at: now.toISOString(), context: base,
        });
      }
      for (const n of wf.nodes ?? []) {
        const id = calledWorkflowId(n as Parameters<typeof calledWorkflowId>[0]);
        const missing = id ? gone(id) : null;
        if (!missing) continue;
        add({
          fingerprint: `${wf.id}|broken_link|${String(n.name)}`,
          workflowId: wf.id, workflowName: wf.name, kind: "broken_link", severity: "amber", category: "wrong_resource",
          node: String(n.name), nodeType: String(n.type), errorRaw: null,
          message: `The step "${String(n.name)}" runs another workflow that ${missing}. It will fail the next time it is reached.`,
          executionId: null, at: now.toISOString(), context: base,
        });
      }
    }

    // 4. Silent: a scheduled workflow that has stopped running.
    const interval = expectedIntervalMs(wf);
    if (interval) {
      const window = Math.max(interval * 2, interval + 10 * 60_000);
      const lastRun = runs[0]?.startedAt ? Date.parse(runs[0].startedAt) : null;
      const since = lastRun ?? (wf.updatedAt ? Date.parse(wf.updatedAt) : null);
      const quietFor = since === null ? null : now.getTime() - since;
      if (quietFor !== null && quietFor > window) {
        add({
          fingerprint: `${wf.id}|silent`,
          workflowId: wf.id, workflowName: wf.name, kind: "silent",
          severity: quietFor > interval * 6 ? "red" : "amber", category: "silent",
          node: null, nodeType: "n8n-nodes-base.scheduleTrigger", errorRaw: null,
          message: `This workflow is switched on and should run every ${every(interval)}, but ${lastRun ? `its last run was ${ago(quietFor)} ago` : `it has not run since it was last saved ${ago(quietFor)} ago`}.`,
          executionId: runs[0]?.id ?? null, at: now.toISOString(), context: base,
        });
      }
    }

    // 5. Runs that succeed but do nothing, several times in a row.
    const recent = runs.slice(0, 3);
    if (recent.length === 3 && recent.every((ex) => producedNothing(ex, wf))) {
      add({
        fingerprint: `${wf.id}|no_output`,
        workflowId: wf.id, workflowName: wf.name, kind: "no_output", severity: "amber", category: "no_output",
        node: null, nodeType: null, errorRaw: null,
        message: "The last 3 runs finished without errors but did nothing: no step after the trigger produced any data. That is fine if there was truly nothing to do; otherwise a filter or a lookup is letting nothing through.",
        executionId: recent[0].id ?? null, at: recent[0].stoppedAt ?? recent[0].startedAt ?? now.toISOString(), context: base,
      });
    }
  }
  return [...out.values()].sort((a, b) => (a.severity === b.severity ? b.at.localeCompare(a.at) : a.severity === "red" ? -1 : 1));
}

/** green = nothing open, amber = warnings only, red = at least one failure. */
export function statusLight(open: Array<{ severity: string }>): "green" | "amber" | "red" {
  if (open.some((i) => i.severity === "red")) return "red";
  return open.length ? "amber" : "green";
}

/**
 * Has the problem gone away? Looks at runs of the workflow that started after
 * the issue was last seen (manual runs count: the owner may be testing a fix).
 */
export function recheckOutcome(
  issue: { kind: string; lastSeen: string },
  runsNewestFirst: N8nExecution[],
): { state: "fixed" | "still_failing" | "no_new_run"; detail: string } {
  const after = runsNewestFirst.filter((ex) => ex.startedAt && Date.parse(ex.startedAt) > Date.parse(issue.lastSeen) && !["running", "new", "waiting"].includes(String(ex.status)));
  if (after.length === 0) {
    return { state: "no_new_run", detail: "The workflow has not run again since this problem was seen. Run it in n8n (or wait for its next run), then press the button again." };
  }
  const latest = after[0];
  const p = executionProblem(latest);
  if (p) return { state: "still_failing", detail: `The newest run (${latest.id}) still has a problem${p.node ? ` at "${p.node}"` : ""}: ${p.error.slice(0, 200)}` };
  if (issue.kind === "silent") return { state: "fixed", detail: `The workflow ran again (run ${latest.id}).` };
  return { state: "fixed", detail: `The newest run (${latest.id}) finished without errors.` };
}
