import type { N8nExecution, N8nWorkflow } from "../n8n-client";
import { attachedTo, buildGraph, calledWorkflowId, credentialsOfNode, partsOf, serviceName, workflowRole, workflowsSharingCredentials, type IssueContext } from "./builds";

/**
 * Hana's detection rules that read RUNS. Pure: given workflows and executions
 * already read from n8n, decide what is wrong. No network, no database, no AI.
 *
 * Nothing here is written for one app. A problem is recognised from what n8n
 * itself records: the run's status, each step's error text and HTTP code, the
 * step's type and settings, and how the steps are connected. So a step for an
 * app that n8n adds next year is covered the day it appears.
 *
 * The rules that read a workflow's SETUP (switched-off steps, missing logins,
 * placeholders, webhooks, schedules) are in audit.ts.
 */

export type IssueKind =
  | "failed" | "node_error" | "silent" | "no_output" | "broken_link"
  // added with the "catch everything" upgrade
  | "disabled_step" | "credential" | "placeholder" | "no_error_workflow" | "webhook" | "schedule"
  | "stuck" | "slow" | "no_outcome" | "empty_reply"
  // a workflow calls an AI model with a raw HTTP Request instead of n8n's AI nodes
  | "ai_http";
/** red = failing now, amber = warning, blue = advice (does not change the desk light). */
export type Severity = "red" | "amber" | "blue";
/** live = a real run or a published workflow. test = a manual run, a [TEST] copy, or a workflow that is not switched on. */
export type Scope = "live" | "test";
export type Category =
  | "credentials" | "quota" | "wrong_resource" | "bad_expression" | "field_mismatch"
  | "external_service" | "node_config" | "silent" | "no_output" | "unknown"
  | "access" | "webhook" | "disabled_step" | "placeholder" | "setup" | "slow";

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
  /** Kind of build, AI agent part, sub-workflow, saved logins, root cause. */
  context?: IssueContext;
  /** "Live" or "Test run" on the card. Missing = live. */
  scope?: Scope;
  /** How many runs in this check showed the problem (repeats become one card with a count). Missing = 1. */
  count?: number;
  /** The runs that showed it in this check, so a run is never counted twice across checks. */
  runs?: Array<{ id: string; at: string }>;
}

export const isTestCopy = (wf: Pick<N8nWorkflow, "name">) => String(wf.name ?? "").startsWith("[TEST]");

/** Every workflow is watched, test copies included. Only archived ones are left alone. */
export function isWatched(wf: Pick<N8nWorkflow, "name" | "isArchived">): boolean {
  return wf.isArchived !== true;
}

// ---------- plain-English error classification ----------

const RULES: Array<{ category: Category; test: RegExp; say: (node: string, app: string, raw: string) => string }> = [
  {
    // n8n refuses to start a run when a step is not fully set up, and lists what is missing.
    category: "node_config",
    test: /node has issues/i,
    say: (n, _app, raw) => `${n} is not fully set up, so n8n refused to start the run: ${raw.replace(/^[\s\S]*?node has issues:?\s*/i, "").split(/\n+/).map((l) => l.replace(/^[-\s]+/, "").trim()).filter(Boolean).join("; ") || "a required value is missing"}. Open the step in n8n: the fields that need attention are marked.`,
  },
  {
    // Signed in, but not allowed to use that item. Checked before "credentials": these phrases are more specific.
    category: "access",
    test: /not_in_channel|missing_scope|restricted_resource|not shared with|shared with your integration|insufficient permissions? (for|to)|does(n't| not) have (access|permission)|access (was )?denied|you do(n't| not) have (access|permission)|not allowed to (access|use|perform)|requires? (the )?[\w:.-]+ (scope|permission)/i,
    say: (n, app) => `${n} signed in to ${app}, but is not allowed to use that item (a channel, page, record or file). Either the ID is wrong, or the item has not been shared with this saved login.`,
  },
  {
    category: "webhook",
    test: /webhook .{0,80}is not registered|requested webhook|webhook-test|no webhook (is )?(registered|found)/i,
    say: (n) => `${n} called a webhook address that is not listening. Either the path is wrong, or it is a test address (which only works while the editor is open), or the workflow behind it is not switched on.`,
  },
  {
    category: "credentials",
    test: /invalid_grant|token (has )?(been )?expired|expired or revoked|unauthori[sz]ed|\b401\b|\b403\b|forbidden|invalid (api )?key|credentials? (not found|could not|are not|is not)|authentication failed|authori[sz]ation failed|check your credentials|refresh token|access token|no credentials|permission denied|insufficient (authentication|permission)|invalid_auth|not_authed|token_revoked|token_expired|account_inactive|invalid[_ ]token|api[_ ]?key[_ ]?(is[_ ])?(invalid|missing|not valid)|(token|key|secret) (is |was |has been )?(invalid|expired|revoked|missing|incorrect)|unauthenticated|bad credentials|login failed|missing (authentication|authorization)/i,
    say: (n, app) => `${n} could not sign in to ${app}. The saved login (credential) is missing, expired, or doesn't have permission.`,
  },
  {
    category: "quota",
    test: /\b429\b|quota|rate.?limit|too many requests|resource_exhausted|exceeded your current|limit (was )?exceeded|billing|ratelimited|throttl|usage limit|credit balance|(daily|monthly|plan|request)[ _]limit|overloaded/i,
    say: (n, app) => `${n} was refused because the usage limit was reached at ${app} (too many requests, or the plan's quota ran out).`,
  },
  {
    category: "field_mismatch",
    test: /column names were updated|column .* (not found|does not exist|doesn't exist)|could not find column|no column|missing (required )?(field|column|parameter|property)|field .* (is required|not found)|required (field|property)|invalid_field|unknown field|invalid field|is not a property that exists|property .{1,80}(does not exist|doesn't exist|is not a property)|field .{1,80}(does not exist|doesn't exist)|invalid_type_on_field|is expected to be/i,
    say: (n) => `${n} expected columns or fields that are not there (or are named differently) in the data or the sheet.`,
  },
  {
    category: "bad_expression",
    test: /expressionerror|invalid expression|is not defined|cannot read propert|undefined \(reading|is not a function|unexpected token|syntaxerror|referenced node|no (data|item) (with|found)|paired item|can't get data for expression|invalid syntax/i,
    say: (n) => `${n} has a formula (expression) or code that broke, usually because it reads a value that wasn't there.`,
  },
  {
    category: "wrong_resource",
    test: /unable to parse range|requested entity was not found|sheet with (the )?(name|id)|spreadsheet.*not found|\b404\b|not found|does(n't| not) exist|no such|resource .* (could not be|cannot be) found|invalid (id|url)|channel_not_found|object_not_found|could not find (the )?(database|page|object|record|sheet|channel|board|table|base|file|folder|list|contact|deal)|unknown (channel|record|table|base)/i,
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

/**
 * Category and beginner-level sentence for a raw n8n error. Deterministic, free.
 * `app` is the name of the app the step talks to, when it is known (any app:
 * it is read from the step's type or address, never from a list).
 */
export function plainError(raw: string | null | undefined, node: string | null, app?: string | null): { category: Category; message: string } {
  const text = String(raw ?? "").trim();
  const name = node ? `The step "${node}"` : "A step";
  for (const r of RULES) if (r.test.test(text)) return { category: r.category, message: r.say(name, app || "the app it talks to", text) };
  return { category: "unknown", message: `${name} stopped with an error Hana doesn't recognise yet. Click Diagnose for an explanation.` };
}

/** Removes ids, numbers and quoted values so the same kind of error matches itself. */
function normalise(raw: string): string {
  return raw.toLowerCase().replace(/["'`].*?["'`]/g, "\"…\"").replace(/[0-9a-f]{8,}|\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 120);
}

// ---------- reading an execution ----------

type RunData = NonNullable<NonNullable<NonNullable<N8nExecution["data"]>["resultData"]>["runData"]>;
type Runs = RunData[string];
type AnyNode = { name?: unknown; type?: unknown; disabled?: unknown; onError?: unknown; continueOnFail?: unknown };
/** Fields n8n returns on an execution that the client's type does not list. */
type ExtraExecution = { retryOf?: string | null; waitTill?: string | null; workflowData?: { nodes?: AnyNode[]; connections?: Record<string, unknown> } };
const extra = (ex: N8nExecution) => ex as N8nExecution & ExtraExecution;

const items = (runs: Runs) => runs.flatMap((r) => (r.data?.main ?? []).flatMap((b) => b ?? []));
/** Everything a step produced, whatever the connection type (an AI model's answer is not on "main"). */
const producedAnything = (runs: Runs | undefined) =>
  (runs ?? []).some((r) => Object.values((r.data ?? {}) as Record<string, Array<unknown[] | null> | undefined>).some((branches) => (branches ?? []).some((b) => (b ?? []).length > 0)));

type N8nErr = { message?: string; description?: string | null } | undefined;
/** Message, description and the HTTP code when n8n recorded one (so "429" is seen even if the text does not say it). */
function errText(e: N8nErr): string {
  const text = [e?.message, e?.description].filter(Boolean).join(" — ");
  const code = (e as { httpCode?: unknown } | undefined)?.httpCode;
  return code != null && String(code).trim() && !text.includes(String(code)) ? `${text} (HTTP ${String(code)})` : text;
}

/** The step is set to carry on after an error ("continue on fail"). */
const carriesOn = (n: AnyNode | undefined) => n?.continueOnFail === true || n?.onError === "continueRegularOutput" || n?.onError === "continueErrorOutput";

/**
 * A step set to "continue on error" is marked success; its failure only shows
 * in what it output. Always: an item that is exactly { error }. When the step
 * is known to carry on after errors: any item with an error message in it.
 */
function continuedError(runs: Runs, lenient = false): string | null {
  for (const item of items(runs)) {
    const json = item?.json ?? {};
    const e = json.error as unknown;
    if (Object.keys(json).length === 1 && typeof e === "string") return e;
    if (!lenient) continue;
    if (typeof e === "string" && e.trim()) return e;
    if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return errText(e as N8nErr);
  }
  return null;
}

export interface ExecutionProblem {
  node: string | null;
  error: string;
  /** true when the whole execution failed; false when a node failed but the run carried on. */
  fatal: boolean;
}

/**
 * The first thing that went wrong in an execution, or null if nothing did.
 * With the workflow, errors hidden by "continue on fail" are found in every form.
 */
export function executionProblem(ex: N8nExecution, wf?: Pick<N8nWorkflow, "nodes">): ExecutionProblem | null {
  const result = ex.data?.resultData;
  const failed = ex.status === "error" || ex.status === "crashed";
  if (failed) {
    const runNode = Object.entries(result?.runData ?? {}).find(([, runs]) => runs.some((r) => r.error));
    // "The 'Save' node has issues: ..." names the step in the text only.
    const named = /^The '(.+?)' node has issues/.exec(String(result?.error?.message ?? ""))?.[1];
    const node = result?.error?.node?.name ?? named ?? runNode?.[0] ?? result?.lastNodeExecuted ?? null;
    const err = result?.error ?? runNode?.[1].find((r) => r.error)?.error;
    const error = errText(err) || (ex.status === "crashed" ? "The execution crashed (n8n ran out of memory or was restarted)." : "The execution failed without an error message.");
    return { node, error, fatal: true };
  }
  if (ex.status !== "success") return null;
  const nodeOf = (name: string) => (wf?.nodes ?? []).find((n) => n.name === name) as AnyNode | undefined;
  for (const [node, runs] of Object.entries(result?.runData ?? {})) {
    const hard = runs.find((r) => r.error)?.error;
    const soft = hard ? null : continuedError(runs, carriesOn(nodeOf(node)));
    if (hard || soft) return { node, error: hard ? errText(hard) : soft!, fatal: false };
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
const STOP_AND_ERROR = "n8n-nodes-base.stopAndError";

// ---------- the real cause, upstream ----------

export interface RootCause {
  /** The step where the trouble started. */
  node: string;
  how: "switched_off" | "failed" | "hidden_error";
  error: string | null;
  /** From that step to the step where the run ended. */
  path: string[];
}

/**
 * Walks back from the step where a run ended to the step that really caused
 * it. A "Stop and Error" step only reports a failure; a formula breaks because
 * an earlier step gave it nothing. Looks, step by step upstream, for a step
 * that is switched off (it passes its input on untouched), one that failed, or
 * one whose error was hidden by "continue on fail". The furthest one upstream wins.
 */
export function traceCause(
  wf: Pick<N8nWorkflow, "nodes" | "connections">, ex: N8nExecution, endNode: string | null,
  /** Steps that are never the cause (the self-fix loop's own helper steps and steps it left off for safety). Hana passes none. */
  skip?: (name: string) => boolean,
): RootCause | null {
  if (!endNode) return null;
  const runData = (ex.data?.resultData?.runData ?? {}) as RunData;
  // The workflow as it was when it ran, when n8n kept it; otherwise as it is now.
  const snap = extra(ex).workflowData;
  const nodes = ((snap?.nodes?.length ? snap.nodes : wf.nodes) ?? []) as AnyNode[];
  const connections = ((snap?.connections && Object.keys(snap.connections).length ? snap.connections : wf.connections) ?? {}) as Record<string, { main?: Array<Array<{ node?: string }> | null> }>;
  const nodeAt = (name: string) => nodes.find((n) => n.name === name);

  const before = (name: string): string[] => {
    const recorded = (runData[name] ?? []).flatMap((r) => ((r as { source?: Array<{ previousNode?: string } | null> }).source ?? []).map((s) => s?.previousNode)).filter((x): x is string => !!x);
    if (recorded.length) return [...new Set(recorded)];
    // No record of where the data came from: use the wiring, keeping steps that ran or are switched off.
    return Object.entries(connections)
      .filter(([, outs]) => (outs?.main ?? []).some((branch) => (branch ?? []).some((t) => t?.node === name)))
      .map(([from]) => from)
      .filter((from) => runData[from] || nodeAt(from)?.disabled === true);
  };
  const problemAt = (name: string): { node: string; how: RootCause["how"]; error: string | null } | null => {
    if (skip?.(name)) return null;
    const n = nodeAt(name);
    if (n?.disabled === true) return { node: name, how: "switched_off", error: null };
    const runs = runData[name];
    const hard = runs?.find((r) => r.error)?.error;
    if (hard) return { node: name, how: "failed", error: errText(hard) };
    const soft = runs ? continuedError(runs, carriesOn(n)) : null;
    if (soft) return { node: name, how: "hidden_error", error: soft };
    // The parts plugged into an AI step (chat model, memory, tools).
    for (const part of partsOf({ connections } as Pick<N8nWorkflow, "connections">, name)) {
      if (nodeAt(part.name)?.disabled === true) return { node: part.name, how: "switched_off", error: null };
      const partError = runData[part.name]?.find((r) => r.error)?.error;
      if (partError) return { node: part.name, how: "failed", error: errText(partError) };
    }
    return null;
  };

  let best: (RootCause & { depth: number }) | null = null;
  const seen = new Set<string>([endNode]);
  let frontier: Array<{ name: string; path: string[] }> = [{ name: endNode, path: [endNode] }];
  for (let depth = 1; depth <= 60 && frontier.length; depth++) {
    const next: typeof frontier = [];
    for (const at of frontier) {
      for (const prev of before(at.name)) {
        if (seen.has(prev)) continue;
        seen.add(prev);
        const path = [prev, ...at.path];
        const p = problemAt(prev);
        if (p && (!best || depth >= best.depth)) best = { ...p, path: p.node === prev ? path : [p.node, ...path], depth };
        next.push({ name: prev, path });
      }
    }
    frontier = next;
  }
  if (!best) return null;
  const { depth: _depth, ...cause } = best;
  return cause;
}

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

export function ago(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 90) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hours`;
  return `${Math.round(h / 24)} days`;
}
const every = (ms: number) => (ms % 3_600_000 === 0 && ms >= 3_600_000 ? `${ms / 3_600_000} hour${ms === 3_600_000 ? "" : "s"}` : `${Math.round(ms / 60_000)} minutes`);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};
const seconds = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds` : ago(ms));

// ---------- the detector ----------

export interface DetectInput {
  /** Every workflow in n8n. Archived ones are not watched, but are needed to tell "deleted" from "archived". */
  workflows: N8nWorkflow[];
  /** Executions with their data, newest first. */
  executions: N8nExecution[];
  now: Date;
  /** false when the workflow list was cut short: "no longer exists" checks are skipped then. */
  listComplete?: boolean;
  /** Recent runs of every status, data not needed: used for stuck, waiting and slow runs and "stopped running". Defaults to `executions`. */
  runs?: N8nExecution[];
  /** Workflow id -> the steps Rosa's test plan says must run on the happy path. */
  plans?: Map<string, string[]>;
  /** Workflows to leave alone (Hana's own test copies of a fix). */
  skipIds?: Set<string>;
}

const live = (wf: N8nWorkflow) => wf.activeVersionId != null || wf.active === true;
/** Runs the owner started by hand in the editor are test runs, not production. */
const production = (ex: N8nExecution) => ex.mode !== "manual";
const DONE = new Set(["success", "error", "crashed", "canceled"]);
/** When a run ended (or started, if n8n has no end time). */
export const runTime = (ex: Pick<N8nExecution, "startedAt" | "stoppedAt">) => ex.stoppedAt ?? ex.startedAt ?? "";

/** What kind of run it was, in plain words (every mode n8n has). */
function runKind(ex: N8nExecution): string {
  const retryOf = extra(ex).retryOf;
  if (retryOf || ex.mode === "retry") return `a retry${retryOf ? ` of run ${retryOf}` : ""}`;
  if (ex.mode === "manual") return "a test run started by hand";
  if (ex.mode === "integrated" || ex.mode === "internal") return "a run started by another workflow";
  if (ex.mode === "error") return "a run started because another workflow failed";
  if (ex.mode === "webhook") return "a run started by a webhook call";
  if (ex.mode === "trigger") return "a run started by its trigger";
  return ex.mode ? `a "${ex.mode}" run` : "a run";
}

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

/** Errors that explain themselves at the step that raised them: no need to look upstream. */
const SELF_EXPLAINED = new Set<Category>(["credentials", "quota", "external_service", "access", "wrong_resource", "webhook"]);

export function detectIssues({ workflows, executions, now, listComplete = true, runs: summaries, plans, skipIds }: DetectInput): DetectedIssue[] {
  const out = new Map<string, DetectedIssue>();
  const seenRuns = new Map<string, Map<string, string>>();
  const add = (i: DetectedIssue) => {
    // Repeats of one problem are one card; remember the runs that showed it.
    const ids = seenRuns.get(i.fingerprint) ?? new Map<string, string>();
    if (i.executionId) ids.set(i.executionId, i.at);
    seenRuns.set(i.fingerprint, ids);
    const prev = out.get(i.fingerprint);
    const keep = !prev || i.at > prev.at ? i : prev;
    out.set(i.fingerprint, { ...keep, count: Math.max(1, ids.size, i.count ?? 1, prev?.count ?? 1), runs: [...ids].map(([id, at]) => ({ id, at })) });
  };
  const group = (list: N8nExecution[]) => {
    const m = new Map<string, N8nExecution[]>();
    for (const ex of list) if (ex.workflowId) m.set(ex.workflowId, [...(m.get(ex.workflowId) ?? []), ex]);
    return m;
  };
  const newestFirst = (a: N8nExecution, b: N8nExecution) => String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? ""));
  const byWorkflow = group(executions);
  const summaryByWorkflow = group(summaries ?? executions);
  const watched = workflows.filter((w) => isWatched(w) && !skipIds?.has(w.id));
  const byId = new Map(workflows.map((w) => [w.id, w]));
  const graph = buildGraph(watched);

  for (const wf of watched) {
    const all = (byWorkflow.get(wf.id) ?? []).sort(newestFirst);
    const runs = all.filter(production);
    const nodeOf = (name: string | null) => wf.nodes?.find((n) => n.name === name);
    const typeOf = (name: string | null) => String(nodeOf(name)?.type ?? "") || null;
    const copy = isTestCopy(wf);
    const scopeOf = (ex: N8nExecution): Scope => (copy || ex.mode === "manual" ? "test" : "live");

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
    //        Every run counts: production, manual tests, retries, sub-workflow and error-workflow runs.
    for (const ex of all) {
      const p = executionProblem(ex, wf);
      if (!p) continue;
      const scope = scopeOf(ex);
      const c = culprit(wf, ex, p);
      const first = plainError(c.error, c.node, serviceName(nodeOf(c.node)));
      const endsAtStop = typeOf(c.node) === STOP_AND_ERROR;

      // Where did it really start? A Stop and Error step, a broken formula or a rejected value
      // usually has its cause in an earlier step.
      const cause = p.fatal && (endsAtStop || !SELF_EXPLAINED.has(first.category)) ? traceCause(wf, ex, c.node) : null;
      const useCause = !!cause && (endsAtStop || cause.how !== "switched_off" || ["bad_expression", "field_mismatch", "node_config", "unknown"].includes(first.category));
      const node = useCause ? cause!.node : c.node;
      const traced = useCause && cause!.how !== "switched_off" ? plainError(cause!.error, node, serviceName(nodeOf(node))) : null;
      const category: Category = useCause ? (cause!.how === "switched_off" ? "disabled_step" : traced!.category) : first.category;
      const ended = `The run ended at "${c.node}"${endsAtStop ? ", a Stop and Error step: it only reports that something earlier went wrong" : ""}.`;
      const message = !useCause
        ? first.message
        : cause!.how === "switched_off"
          ? `${ended} The real cause is earlier: the step "${node}" is switched off (deactivated), so it did nothing and passed its input straight on. The steps after it did not get what they needed.`
          : `${ended} The real cause is earlier: ${traced!.message}${cause!.how === "hidden_error" ? " That step is set to carry on after an error, so the run continued until it stopped here." : ""}`;
      const errorRaw = useCause && cause!.error ? `${cause!.error} | where the run ended: ${c.error}` : c.error;

      const kind: IssueKind = p.fatal ? "failed" : "node_error";
      const ai = attachedTo(wf, node);
      const calls = nodeOf(node) ? calledWorkflowId(nodeOf(node) as Parameters<typeof calledWorkflowId>[0]) : null;
      const creds = category === "credentials" || category === "access" ? credentialsOfNode(wf, node) : [];
      const shared = creds.length ? workflowsSharingCredentials(watched, creds, wf.id) : [];
      const app = serviceName(nodeOf(node));
      const context: IssueContext = {
        ...base,
        ...(ai ? { ai: { agent: ai.agent, part: ai.part } } : {}),
        ...(calls ? { subWorkflow: { id: calls, name: byId.get(calls)?.name ?? null } } : {}),
        ...(creds.length ? { credentials: creds.map(({ type, name }) => ({ type, name })) } : {}),
        ...(shared.length ? { sharedWith: shared } : {}),
        ...(app ? { service: app } : {}),
        ...(useCause ? { endedAt: c.node ?? undefined, path: cause!.path, rootCause: cause!.how } : {}),
        ...(ex.mode ? { runMode: ex.mode } : {}),
      };
      const notes =
        (ai ? ` It is the ${ai.part} plugged into the AI step "${ai.agent}".` : "") +
        (calls ? ` This step runs another workflow${byId.get(calls) ? ` ("${byId.get(calls)!.name}")` : ""}. The cause is usually inside that workflow: look for its own problem card.` : "") +
        roleNote +
        (scope === "test" ? ` This was ${copy ? "a run of a [TEST] copy" : runKind(ex)}, not a live run.` : extra(ex).retryOf || ex.mode === "retry" ? ` This was ${runKind(ex)}.` : "");
      const where = useCause ? (cause!.how === "switched_off" ? "switched off" : normalise(cause!.error ?? "")) : normalise(c.error);
      add({
        fingerprint: `${wf.id}|${kind}|${node ?? "-"}|${category}|${where}${scope === "test" ? "|test" : ""}`,
        workflowId: wf.id, workflowName: wf.name, kind,
        severity: p.fatal && inUse && scope === "live" ? "red" : "amber",
        category, node, nodeType: typeOf(node), errorRaw: errorRaw.slice(0, 1500),
        message: `${message}${notes}${p.fatal ? "" : " The workflow carried on, so nothing looked wrong from outside."}`,
        executionId: ex.id ?? null, at: ex.stoppedAt ?? ex.startedAt ?? now.toISOString(),
        context, scope,
      });
    }

    // An AI step that ran without errors but answered nothing.
    for (const ex of all) {
      if (ex.status !== "success") continue;
      for (const [name, stepRuns] of Object.entries(ex.data?.resultData?.runData ?? {})) {
        if (!String(typeOf(name) ?? "").startsWith("@n8n/n8n-nodes-langchain.")) continue;
        const outItems = items(stepRuns);
        if (outItems.length === 0 || !outItems.every((i) => isBlank(i?.json))) continue;
        const scope = scopeOf(ex);
        add({
          fingerprint: `${wf.id}|empty_reply|${name}${scope === "test" ? "|test" : ""}`,
          workflowId: wf.id, workflowName: wf.name, kind: "empty_reply", severity: "amber", category: "no_output",
          node: name, nodeType: typeOf(name), errorRaw: null,
          message: `The AI step "${name}" ran without an error but its answer was empty. Whatever uses the answer next (a reply, a saved row) got nothing.`,
          executionId: ex.id ?? null, at: ex.stoppedAt ?? ex.startedAt ?? now.toISOString(), context: base, scope,
        });
      }
    }

    // Runs that are stuck, waiting too long, or far slower than usual.
    const recent = (summaryByWorkflow.get(wf.id) ?? []).sort(newestFirst);
    const took = (ex: N8nExecution) => (ex.startedAt && ex.stoppedAt ? Date.parse(ex.stoppedAt) - Date.parse(ex.startedAt) : NaN);
    const finished = recent.filter((ex) => DONE.has(String(ex.status)) && Number.isFinite(took(ex)) && took(ex) >= 0);
    const usual = finished.length >= 3 ? median(finished.map(took)) : null;
    const wfScope: Scope = copy || !live(wf) ? "test" : "live";

    const stuck = recent.filter((ex) => (ex.status === "running" || ex.status === "new") && ex.startedAt && now.getTime() - Date.parse(ex.startedAt) > Math.max(10 * 60_000, usual !== null ? usual * 5 : 60 * 60_000));
    if (stuck.length) {
      const oldest = stuck[stuck.length - 1];
      const age = now.getTime() - Date.parse(oldest.startedAt!);
      add({
        fingerprint: `${wf.id}|stuck`, workflowId: wf.id, workflowName: wf.name, kind: "stuck", category: "slow",
        severity: live(wf) && age > 6 * 3_600_000 ? "red" : "amber",
        node: null, nodeType: null, errorRaw: null,
        message: `${stuck.length === 1 ? "A run has" : `${stuck.length} runs have`} been going for ${ago(age)}${usual !== null ? `; this workflow usually finishes in ${seconds(usual)}` : ""}. It is probably stuck. Open the Executions tab in n8n to see where it is, and stop it there if needed.`,
        executionId: oldest.id ?? null, at: now.toISOString(), context: base, scope: wfScope, count: stuck.length,
      });
    }
    const waiting = recent.filter((ex) => ex.status === "waiting");
    const overdue = waiting.filter((ex) => {
      const till = extra(ex).waitTill ? Date.parse(extra(ex).waitTill!) : NaN;
      return Number.isFinite(till) && now.getTime() - till > 10 * 60_000;
    });
    const forgotten = waiting.filter((ex) => {
      const till = extra(ex).waitTill ? Date.parse(extra(ex).waitTill!) : NaN;
      const since = Date.parse(runTime(ex));
      // No resume time (or one years away) means it waits for someone: a reply, a form, an approval.
      return (!Number.isFinite(till) || till - now.getTime() > 365 * 86_400_000) && Number.isFinite(since) && now.getTime() - since > 24 * 3_600_000;
    });
    if (overdue.length || forgotten.length) {
      const first = (overdue.length ? overdue : forgotten).at(-1)!;
      add({
        fingerprint: `${wf.id}|waiting`, workflowId: wf.id, workflowName: wf.name, kind: "stuck", category: "slow",
        severity: overdue.length ? "amber" : "blue", node: null, nodeType: null, errorRaw: null,
        message: overdue.length
          ? `${overdue.length === 1 ? "A run was" : `${overdue.length} runs were`} due to carry on ${ago(now.getTime() - Date.parse(extra(first).waitTill!))} ago but ${overdue.length === 1 ? "is" : "are"} still waiting.`
          : `${forgotten.length === 1 ? "A run has" : `${forgotten.length} runs have`} been waiting for a reply, a form or an approval for ${ago(now.getTime() - Date.parse(runTime(first)))}. If nobody is going to answer, stop ${forgotten.length === 1 ? "it" : "them"} in n8n's Executions tab.`,
        executionId: first.id ?? null, at: now.toISOString(), context: base, scope: wfScope, count: overdue.length || forgotten.length,
      });
    }
    if (finished.length >= 6) {
      const [newest, ...rest] = finished;
      const normal = median(rest.map(took));
      if (took(newest) > normal * 5 && took(newest) > normal + 60_000) {
        add({
          fingerprint: `${wf.id}|slow`, workflowId: wf.id, workflowName: wf.name, kind: "slow", category: "slow", severity: "blue",
          node: null, nodeType: null, errorRaw: null,
          message: `The latest run took ${seconds(took(newest))}; this workflow usually takes ${seconds(normal)}. An app it talks to may be slow, or it had far more data than usual.`,
          executionId: newest.id ?? null, at: runTime(newest) || now.toISOString(), context: base, scope: copy || newest.mode === "manual" ? "test" : "live",
        });
      }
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

    // 4. Silent: a workflow that has stopped running.
    const interval = expectedIntervalMs(wf);
    if (interval) {
      const window = Math.max(interval * 2, interval + 10 * 60_000);
      // The newest real run, from the full list of runs (not only the ones opened with their data).
      const newest = [...recent.filter(production), ...runs].filter((ex) => ex.startedAt).sort(newestFirst)[0];
      const lastRun = newest?.startedAt ? Date.parse(newest.startedAt) : null;
      const since = lastRun ?? (wf.updatedAt ? Date.parse(wf.updatedAt) : null);
      const quietFor = since === null ? null : now.getTime() - since;
      if (quietFor !== null && quietFor > window) {
        add({
          fingerprint: `${wf.id}|silent`,
          workflowId: wf.id, workflowName: wf.name, kind: "silent",
          severity: quietFor > interval * 6 ? "red" : "amber", category: "silent",
          node: null, nodeType: "n8n-nodes-base.scheduleTrigger", errorRaw: null,
          message: `This workflow is switched on and should run every ${every(interval)}, but ${lastRun ? `its last run was ${ago(quietFor)} ago` : `it has not run since it was last saved ${ago(quietFor)} ago`}.`,
          executionId: newest?.id ?? null, at: now.toISOString(), context: base,
        });
      }
    } else {
      // No fixed interval (a webhook, an app trigger, a cron rule): compare with its own habit.
      const starts = recent.filter(production).map((ex) => Date.parse(String(ex.startedAt))).filter(Number.isFinite).sort((a, b) => b - a);
      if (starts.length >= 6) {
        const habit = median(starts.slice(0, -1).map((t, i) => t - starts[i + 1]));
        const quietFor = now.getTime() - starts[0];
        if (habit > 0 && quietFor > Math.max(habit * 8, 2 * 3_600_000)) {
          add({
            fingerprint: `${wf.id}|silent`, workflowId: wf.id, workflowName: wf.name, kind: "silent", severity: "amber", category: "silent",
            node: null, nodeType: null, errorRaw: null,
            message: `This workflow is switched on and usually runs about every ${ago(habit)}, but its last run was ${ago(quietFor)} ago. Check that whatever starts it (the form, the other app, the schedule) is still sending.`,
            executionId: null, at: now.toISOString(), context: base,
          });
        }
      }
    }

    // 5. Runs that succeed but do nothing, several times in a row.
    const lastThree = runs.slice(0, 3);
    if (lastThree.length === 3 && lastThree.every((ex) => producedNothing(ex, wf))) {
      add({
        fingerprint: `${wf.id}|no_output`,
        workflowId: wf.id, workflowName: wf.name, kind: "no_output", severity: "amber", category: "no_output",
        node: null, nodeType: null, errorRaw: null,
        message: "The last 3 runs finished without errors but did nothing: no step after the trigger produced any data. That is fine if there was truly nothing to do; otherwise a filter or a lookup is letting nothing through.",
        executionId: lastThree[0].id ?? null, at: lastThree[0].stoppedAt ?? lastThree[0].startedAt ?? now.toISOString(), context: base,
      });
    } else if (lastThree.length === 3 && lastThree.every((ex) => ex.status === "success" && ex.data?.resultData?.runData)) {
      // 6. Runs that succeed, but the steps that do the real work never run.
      //    "The real work" = the steps Rosa's test plan says must run; without a plan, the steps that talk to another app.
      const planned = (plans?.get(wf.id) ?? []).filter((name) => nodeOf(name) && nodeOf(name)!.disabled !== true);
      const outcomes = planned.length
        ? planned
        : (wf.nodes ?? []).filter((n) => n.disabled !== true && !isTrigger(String(n.type)) && Object.keys((n.credentials as object | undefined) ?? {}).length > 0 && !attachedTo(wf, String(n.name))).map((n) => String(n.name));
      if (outcomes.length && lastThree.every((ex) => outcomes.every((name) => !producedAnything(ex.data!.resultData!.runData![name])))) {
        add({
          fingerprint: `${wf.id}|no_outcome`, workflowId: wf.id, workflowName: wf.name, kind: "no_outcome", category: "no_output",
          severity: planned.length ? "amber" : "blue", node: outcomes[0], nodeType: typeOf(outcomes[0]), errorRaw: null,
          message: `The last 3 runs finished without errors, but ${planned.length ? "none of the steps that Rosa's test plan says must run" : "none of the steps that talk to another app"} did anything (${nameList(outcomes)}). So no message was sent and nothing was saved. That is fine if every run was stopped on purpose (for example a form with a blank field); otherwise something earlier is turning every run away.`,
          executionId: lastThree[0].id ?? null, at: lastThree[0].stoppedAt ?? lastThree[0].startedAt ?? now.toISOString(), context: base,
        });
      }
    }
  }
  const rank = { red: 0, amber: 1, blue: 2 } as const;
  return [...out.values()].sort((a, b) => (a.severity === b.severity ? b.at.localeCompare(a.at) : rank[a.severity] - rank[b.severity]));
}

/** True when a value holds nothing a person could read: {}, "", null, or only those inside. */
function isBlank(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (typeof v === "number" || typeof v === "boolean") return false;
  if (Array.isArray(v)) return v.every(isBlank);
  if (typeof v === "object") return Object.values(v).every(isBlank);
  return false;
}

/** green = nothing open, amber = warnings only, red = at least one failure. Blue advice does not change the light. */
export function statusLight(open: Array<{ severity: string }>): "green" | "amber" | "red" {
  if (open.some((i) => i.severity === "red")) return "red";
  return open.some((i) => i.severity !== "blue") ? "amber" : "green";
}

/**
 * Has the problem gone away? Looks at runs of the workflow that started after
 * the issue was last seen (manual runs count: the owner may be testing a fix).
 */
export function recheckOutcome(
  issue: { kind: string; lastSeen: string },
  runsNewestFirst: N8nExecution[],
  wf?: Pick<N8nWorkflow, "nodes">,
): { state: "fixed" | "still_failing" | "no_new_run"; detail: string } {
  const after = runsNewestFirst.filter((ex) => ex.startedAt && Date.parse(ex.startedAt) > Date.parse(issue.lastSeen) && !["running", "new", "waiting"].includes(String(ex.status)));
  if (after.length === 0) {
    return { state: "no_new_run", detail: "The workflow has not run again since this problem was seen. Run it in n8n (or wait for its next run), then press the button again." };
  }
  const latest = after[0];
  const p = executionProblem(latest, wf);
  if (p) return { state: "still_failing", detail: `The newest run (${latest.id}) still has a problem${p.node ? ` at "${p.node}"` : ""}: ${p.error.slice(0, 200)}` };
  if (issue.kind === "silent") return { state: "fixed", detail: `The workflow ran again (run ${latest.id}).` };
  return { state: "fixed", detail: `The newest run (${latest.id}) finished without errors.` };
}
