import { maskPersonal } from "../hana/diagnose";
import { plainError, traceCause, type Category } from "../hana/detect";
import type { N8nExecution, N8nWorkflowInput } from "../n8n-client";
import { SETUP_PREFIX, type TestResult } from "../test-run";

/**
 * Reads one real n8n run of a test and lays out the evidence for why it did
 * not pass: the exact step, what that step received, what it compared or
 * sent, and the exact error. Pure: a workflow and a run in, facts out. No AI.
 *
 * Two kinds of failure are told apart:
 *  - a step stopped with an error: that step, its error, what went into it;
 *  - nothing failed but the data stopped early (a filter, an IF, a switch
 *    let nothing through): the step where it stopped, the item it received,
 *    and each comparison it made with the value it actually compared.
 */

export interface Comparison {
  /** The left side as written in the step ("={{ $json.eventTypeSlug }}"). */
  left: string;
  /** What that was in this run, when it is a plain field of the item the step received. */
  leftValue?: unknown;
  /** "string equals", "boolean true"... */
  operator: string;
  right: unknown;
}

export interface RunEvidence {
  test: string;
  /** The verdict in one sentence (from the pass/fail rules). */
  verdict: string;
  executionId: string | null;
  /** Where the cause is looked for: the step that failed, or the step where the data stopped. */
  step: string | null;
  stepType: string | null;
  kind: "error" | "stopped_early" | "not_run" | "other";
  /** The exact error from n8n (message and description), or null. */
  error: string | null;
  /** Hana's kind of error ("credentials", "access", "quota", "wrong_resource"...). */
  category: Category;
  /** The first item the step received, with personal details masked. */
  received: unknown;
  /** For a step that decides (IF, Filter, Switch): each comparison it made. */
  compared: Comparison[];
  /** The step's own settings (what it sent), with personal details masked. */
  settings: unknown;
  /** The name of the saved login on the step, if it has one. */
  login: string | null;
  /** Steps the test needed that never ran. */
  notRun: string[];
  nodesRun: string[];
  /** Set when the run ended at a later step that only reported the failure: `step` is then where the trouble started. */
  endedAt?: string | null;
}

type Node = { name: string; type: string; parameters?: Record<string, unknown>; credentials?: Record<string, { name?: string }> };
type RunData = NonNullable<NonNullable<NonNullable<N8nExecution["data"]>["resultData"]>["runData"]>;
type Conns = Record<string, { main?: Array<Array<{ node?: string }> | null> }>;

const clip = (v: unknown, max = 1800): unknown => {
  const text = maskPersonal(JSON.stringify(v ?? null));
  if (text.length <= max) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return `${text.slice(0, max)}… (cut)`;
};

/** The first item a step put out on one of its outputs (all outputs when `branch` is undefined). */
function firstOutput(runData: RunData, name: string, branch?: number): Record<string, unknown> | undefined {
  for (const run of runData[name] ?? []) {
    const branches = run.data?.main ?? [];
    for (const [i, items] of branches.entries()) {
      if (branch !== undefined && i !== branch) continue;
      const item = (items ?? [])[0];
      if (item?.json) return item.json;
    }
  }
  return undefined;
}

/** Who feeds a step: the steps connected to it, and from which of their outputs. */
function incoming(wf: N8nWorkflowInput): Map<string, Array<{ from: string; branch: number }>> {
  const map = new Map<string, Array<{ from: string; branch: number }>>();
  for (const [from, outs] of Object.entries((wf.connections ?? {}) as Conns)) {
    (outs.main ?? []).forEach((targets, branch) => {
      for (const t of targets ?? []) if (t?.node) map.set(t.node, [...(map.get(t.node) ?? []), { from, branch }]);
    });
  }
  return map;
}

/** `={{ $json.a.b }}` or `={{ $json["a"] }}` read from an item; undefined when the expression is anything more. */
export function plainField(expression: string, item: Record<string, unknown> | undefined): { found: boolean; value?: unknown } {
  const m = /^=\s*\{\{\s*\$json((?:\.[A-Za-z_$][\w$]*|\[\s*(['"])[^'"\]]+\2\s*\])+)\s*\}\}\s*$/.exec(expression);
  if (!m || !item) return { found: false };
  const keys = [...m[1].matchAll(/\.([A-Za-z_$][\w$]*)|\[\s*['"]([^'"\]]+)['"]\s*\]/g)].map((k) => k[1] ?? k[2]);
  let value: unknown = item;
  for (const k of keys) {
    if (!value || typeof value !== "object") return { found: true, value: undefined };
    value = (value as Record<string, unknown>)[k];
  }
  return { found: true, value };
}

/** Every comparison a deciding step is set to make (n8n's "conditions" shape, also inside a Switch's rules). */
export function comparisonsOf(node: Node, received: Record<string, unknown> | undefined): Comparison[] {
  const out: Comparison[] = [];
  const read = (block: unknown) => {
    const list = (block as { conditions?: unknown } | undefined)?.conditions;
    if (!Array.isArray(list)) return;
    for (const c of list as Array<{ leftValue?: unknown; rightValue?: unknown; operator?: { type?: unknown; operation?: unknown } }>) {
      const left = typeof c.leftValue === "string" ? c.leftValue : JSON.stringify(c.leftValue ?? "");
      const field = plainField(left, received);
      out.push({
        left, ...(field.found ? { leftValue: field.value === undefined ? "(not in the item)" : field.value } : {}),
        operator: [c.operator?.type, c.operator?.operation].filter(Boolean).join(" ") || "compares",
        right: c.rightValue ?? "",
      });
    }
  };
  const p = node.parameters ?? {};
  read(p.conditions);
  for (const rule of ((p.rules as { values?: unknown[] } | undefined)?.values ?? []) as Array<{ conditions?: unknown }>) read(rule?.conditions);
  return out;
}

export function explainRun(wf: N8nWorkflowInput, ex: N8nExecution, result: Pick<TestResult, "test" | "message" | "failedNode" | "nodesRun" | "status" | "executionId">, mustRun: string[] = []): RunEvidence {
  const runData = (ex.data?.resultData?.runData ?? {}) as RunData;
  const feeds = incoming(wf);
  const ran = (name: string) => !!runData[name];
  const notRun = mustRun.filter((n) => !ran(n) && !n.startsWith(SETUP_PREFIX));

  const top = ex.data?.resultData?.error;
  const stepError = (name: string) => (runData[name] ?? []).find((r) => r.error)?.error;
  const errorNode = top?.node?.name ?? Object.keys(runData).find((n) => !n.startsWith(SETUP_PREFIX) && stepError(n)) ?? null;
  const rawError = errorNode ? stepError(errorNode) ?? top : top;
  const error = rawError ? [rawError.message, rawError.description].filter(Boolean).join(" — ") || null : null;

  let kind: RunEvidence["kind"] = "other";
  let step: string | null = null;
  if (error) {
    kind = "error";
    step = errorNode ?? result.failedNode;
  } else if (result.status === "not_run") {
    kind = "not_run";
  } else if (notRun.length || (result.failedNode && !ran(result.failedNode))) {
    kind = "stopped_early";
    // Walk back from the first step that never ran to the nearest step that did: that is where the data stopped.
    const target = notRun[0] ?? result.failedNode!;
    const seen = new Set<string>();
    const queue = [target];
    while (queue.length && !step) {
      const at = queue.shift()!;
      for (const { from } of feeds.get(at) ?? []) {
        if (seen.has(from)) continue;
        seen.add(from);
        if (ran(from)) {
          step = from;
          break;
        }
        queue.push(from);
      }
    }
  } else {
    step = result.failedNode;
  }

  return {
    test: result.test, verdict: result.message, executionId: result.executionId, step, kind, error,
    ...stepFacts(wf, runData, step, error),
    notRun, nodesRun: result.nodesRun,
  };
}

/** What the evidence says about one step: its kind, the kind of error, what it received, what it compared, its settings and its login. */
function stepFacts(wf: N8nWorkflowInput, runData: RunData, step: string | null, error: string | null): Pick<RunEvidence, "stepType" | "category" | "received" | "compared" | "settings" | "login"> {
  const node = step ? (wf.nodes as Node[]).find((n) => n.name === step) : undefined;
  // What the step received: the first item one of its feeding steps put out towards it.
  let received: Record<string, unknown> | undefined;
  for (const { from, branch } of step ? incoming(wf).get(step) ?? [] : []) {
    received = firstOutput(runData, from, branch);
    if (received) break;
  }
  return {
    stepType: node?.type ?? null,
    category: error ? plainError(error, step).category : "unknown",
    received: received ? clip(received) : null,
    compared: node ? comparisonsOf(node, received).map((c) => ({ ...c, leftValue: c.leftValue === undefined ? undefined : clip(c.leftValue, 300), right: clip(c.right, 300) })) : [],
    settings: node ? clip(node.parameters ?? {}, 2500) : null,
    login: node ? (Object.values(node.credentials ?? {})[0]?.name ?? null) : null,
  };
}

/**
 * A run often ends at a step that only reports a failure (a "Stop and Error",
 * or a step that broke because an earlier one gave it nothing), while the
 * first thing that went wrong is earlier: a step that failed, or one whose
 * error the workflow carried on past ("continue on fail"). The evidence is
 * moved to that first step, so the investigation and the diagnosis look where
 * the trouble started. Hana's own rule (`traceCause`), with the office's
 * helper steps and the steps it left off for safety never taken for the cause.
 * `ran`: the workflow as it ran (the [TEST] copy).
 */
export function traceToCause(ran: N8nWorkflowInput, ex: N8nExecution, e: RunEvidence): RunEvidence {
  if (e.kind !== "error" || !e.step) return e;
  const off = new Set((ran.nodes as Array<Node & { disabled?: boolean }>).filter((n) => n.disabled === true).map((n) => n.name));
  const root = traceCause(ran as never, ex, e.step, (name) => name.startsWith(SETUP_PREFIX) || off.has(name));
  if (!root || root.how === "switched_off" || !root.error || root.node === e.step) return e;
  const runData = (ex.data?.resultData?.runData ?? {}) as RunData;
  return { ...e, ...stepFacts(ran, runData, root.node, root.error), step: root.node, error: root.error, endedAt: e.step };
}

/** The evidence as plain sentences, for the owner's report and for Rosa. */
export function evidenceText(e: RunEvidence): string {
  const lines: string[] = [];
  if (e.kind === "error" && e.endedAt) lines.push(`The run ended at "${e.endedAt}", which only reported the failure. The first thing that went wrong was earlier, at the step "${e.step}": the workflow carried on past its error, which was: ${e.error}`);
  else if (e.kind === "error") lines.push(`The step "${e.step}" stopped with this error: ${e.error}`);
  else if (e.kind === "stopped_early") lines.push(`No step failed, but the data stopped at "${e.step}": nothing came out of it towards ${e.notRun.length ? e.notRun.map((n) => `"${n}"`).join(", ") : "the next step"}.`);
  else if (e.kind === "not_run") lines.push(`The run could not be read: ${e.verdict}`);
  else lines.push(e.verdict);
  if (e.received !== null) lines.push(`It received: ${JSON.stringify(e.received)}`);
  for (const c of e.compared) {
    lines.push(`It compared ${c.left}${"leftValue" in c && c.leftValue !== undefined ? ` (in this run: ${JSON.stringify(c.leftValue)})` : ""} [${c.operator}] with ${JSON.stringify(c.right)}`);
  }
  if (e.login) lines.push(`The step signs in with the saved login "${e.login}".`);
  return lines.join("\n");
}
