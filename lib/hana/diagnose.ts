import type { z } from "zod";
import { MODELS, costUsd } from "../../config/models";
import { agentRolePrompt } from "../agents/runner";
import { describeApiError, type ContentBlockParam, type MessageParam, type ModelStreamer } from "../agents/llm";
import { replayableContent } from "../agents/maya";
import { kindsOfNotChecked, noteCantDo, syncCantDoFile } from "../cant-do";
import type { DB } from "../db";
import type { HandoverTools } from "../handover/check";
import { handoverTools } from "../handover/run";
import { investigateStep, investigationBlock, investigationLines, ownerStepsFromFacts, type Investigation } from "../investigate";
import { cleanValue } from "../key-checks";
import { maskPersonal } from "../mask";
import type { N8nClient, N8nExecution, N8nWorkflow } from "../n8n-client";
import { DiagnosisSchema, SWITCH_ON_PATH, TranslatedStepsSchema, type Diagnosis, type TeachStep } from "../schemas/hana";
import { formatZodError, toolInputSchema } from "../schemas/maya";
import { scanSecrets } from "../workflow-checks";
import { addCost, getIssue, lessonsFor, updateIssue, type IssueRow, type LessonRow, relatedLessons } from "./store";
import { lacksLogin, offOnPurposeInTest } from "./audit";
import { serviceName, type IssueContext } from "./builds";
import { isTestCopy } from "./detect";

export class HanaError extends Error {}

/** Can Hana spend on this issue? Each issue has its own cap (default $2, like a job). */
export function canSpendOnIssue(issue: Pick<IssueRow, "cost_usd" | "cost_cap_usd">): { ok: true } | { ok: false; reason: string } {
  if (issue.cost_usd >= issue.cost_cap_usd) {
    return { ok: false, reason: `This issue reached its $${issue.cost_cap_usd.toFixed(2)} cost cap ($${issue.cost_usd.toFixed(2)} spent). Hana won't spend more on it.` };
  }
  return { ok: true };
}

/**
 * One structured answer from the model, validated by Zod, with one retry on
 * invalid output. The cost of every call is charged to the issue.
 */
export async function askHana<T>(opts: {
  db: DB; issueId: string; streamer: ModelStreamer; system: string; input: string;
  schema: z.ZodType<T>; toolName: string; toolDescription: string;
  model: string; effort: "low" | "medium" | "high"; maxTokens: number;
}): Promise<T> {
  const { db, issueId, streamer } = opts;
  const messages: MessageParam[] = [{ role: "user", content: opts.input }];
  const tools = [{ name: opts.toolName, description: opts.toolDescription, input_schema: toolInputSchema(opts.schema) }];
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const spend = canSpendOnIssue(getIssue(db, issueId)!);
    if (!spend.ok) throw new HanaError(spend.reason);
    let msg;
    try {
      msg = await streamer.stream({ model: opts.model, system: opts.system, tools, messages, effort: opts.effort, maxTokens: opts.maxTokens }, () => {});
    } catch (err) {
      throw new HanaError(describeApiError(err));
    }
    addCost(db, issueId, costUsd(msg.model, msg.usage));
    if (msg.stop_reason === "refusal") throw new HanaError("The AI's safety filter declined to look at this problem.");

    const content = replayableContent(msg.content);
    const use = content.find((b): b is Extract<ContentBlockParam, { type: "tool_use" }> => b.type === "tool_use" && b.name === opts.toolName);
    if (use && msg.stop_reason !== "max_tokens") {
      const parsed = opts.schema.safeParse(use.input);
      if (parsed.success) return parsed.data;
      problem = `Invalid ${opts.toolName} input:\n${formatZodError(parsed.error)}`;
    } else {
      problem = msg.stop_reason === "max_tokens" ? "Your answer was cut off because it was too long. Answer again, more briefly." : `You must answer by calling ${opts.toolName}.`;
    }
    messages.push({ role: "assistant", content });
    messages.push({
      role: "user",
      content: [
        ...content.filter((b): b is Extract<ContentBlockParam, { type: "tool_use" }> => b.type === "tool_use").map((b) => ({ type: "tool_result" as const, tool_use_id: b.id, content: problem, is_error: true })),
        { type: "text" as const, text: `Your last answer was not valid: ${problem}\nFix it and call ${opts.toolName} again.` },
      ],
    });
  }
  throw new HanaError(`Hana's answer failed validation twice. Last problem: ${problem}`);
}

// ---------- what Hana is shown ----------

export { maskPersonal };

function trimValue(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return maskPersonal(v.length > 300 ? `${v.slice(0, 300)}…` : v);
  if (Array.isArray(v)) return depth > 4 ? "[…]" : v.slice(0, 5).map((x) => trimValue(x, depth + 1));
  if (v && typeof v === "object") {
    if (depth > 4) return "{…}";
    return Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [k, /^(headers|cookie|authorization)$/i.test(k) ? "(hidden)" : trimValue(x, depth + 1)]));
  }
  return v;
}

/** A copy of a step's settings with every secret-looking value replaced by "REDACTED". */
function withoutSecrets(params: Record<string, unknown>): Record<string, unknown> {
  const parameters = structuredClone(params);
  const hits: string[] = [];
  scanSecrets(parameters, "", hits);
  for (const h of hits) {
    const keys = h.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
    let cur: any = parameters;
    for (let i = 0; i < keys.length - 1 && cur; i++) cur = cur[keys[i]];
    if (cur && typeof cur === "object") cur[keys[keys.length - 1]] = "REDACTED";
  }
  return parameters;
}

/** The workflow as Hana may see it: no credential ids, no secrets, no pinned or static data. */
export function workflowForHana(wf: N8nWorkflow): unknown {
  return {
    name: wf.name,
    live: wf.activeVersionId != null || wf.active === true,
    nodes: wf.nodes.map((raw) => {
      const n = raw as Record<string, unknown>;
      const parameters = withoutSecrets((n.parameters as Record<string, unknown>) ?? {});
      return {
        name: n.name, type: n.type, typeVersion: n.typeVersion, disabled: n.disabled, onError: n.onError, retryOnFail: n.retryOnFail,
        credentialTypes: Object.keys((n.credentials as object) ?? {}),
        parameters,
      };
    }),
    connections: wf.connections,
    settings: wf.settings,
  };
}

/** What n8n recorded about the run: per step, how many items and any error; plus a sample of what the failing step received. */
export function executionForHana(ex: N8nExecution | null, failingNode: string | null): unknown {
  if (!ex) return { note: "No execution data is available for this problem." };
  const result = ex.data?.resultData;
  const runData = result?.runData ?? {};
  const steps = Object.entries(runData).map(([name, runs]) => {
    const all = runs.flatMap((r) => (r.data?.main ?? []).flatMap((b) => b ?? []));
    const err = runs.find((r) => r.error)?.error;
    return { step: name, itemsOut: all.length, error: err ? maskPersonal([err.message, err.description].filter(Boolean).join(" — ")) : undefined };
  });
  // The data the failing step received = what the step before it produced.
  const failingRun = failingNode ? (runData[failingNode]?.[0] as { source?: Array<{ previousNode?: string } | null> } | undefined) : undefined;
  const before = failingRun?.source?.[0]?.previousNode ?? (failingNode ? Object.keys(runData).filter((n) => n !== failingNode).at(-1) : undefined);
  const received = before ? (runData[before] ?? []).flatMap((r) => (r.data?.main ?? []).flatMap((b) => b ?? [])).slice(0, 2).map((i) => trimValue(i.json)) : [];
  return {
    executionId: ex.id, status: ex.status, mode: ex.mode, startedAt: ex.startedAt,
    failedAt: result?.error?.node?.name ?? failingNode ?? result?.lastNodeExecuted ?? null,
    error: result?.error ? maskPersonal([result.error.message, result.error.description].filter(Boolean).join(" — ")) : undefined,
    steps,
    receivedByFailingStep: before ? { fromStep: before, sampleItems: received } : undefined,
  };
}

/** What kind of build the problem is in (AI step part, sub-workflow, error workflow). */
function buildNotes(issue: IssueRow): string[] {
  let ctx: IssueContext | null = null;
  try {
    ctx = issue.context_json ? (JSON.parse(issue.context_json) as IssueContext) : null;
  } catch {
    ctx = null;
  }
  if (!ctx) return [];
  return [
    issue.scope === "test" ? "This was seen in a test run (a manual run, a [TEST] copy, or a workflow that is not switched on), not in a live run." : "",
    ctx.endedAt && ctx.endedAt !== issue.node ? `The run ended at the step "${ctx.endedAt}", but Hana's quick check traced the cause upstream to "${issue.node}"${ctx.path?.length ? ` (path: ${ctx.path.join(" -> ")})` : ""}. Check that this really is the first thing that went wrong.` : "",
    ctx.service ? `The failing step talks to: ${ctx.service}.` : "",
    ctx.fields?.length ? `Fields Hana's quick check flagged in that step: ${ctx.fields.join("; ")}.` : "",
    ctx.role === "error_workflow" ? `Kind of workflow: an error workflow${ctx.guards?.length ? `, the error handler of: ${ctx.guards.join(", ")}` : ""}.` : "",
    ctx.role === "sub_workflow" ? `Kind of workflow: a sub-workflow${ctx.calledBy?.length ? `, run by: ${ctx.calledBy.join(", ")}` : ""}.` : "",
    ctx.ai ? `The failing step is the ${ctx.ai.part} plugged into the AI step "${ctx.ai.agent}".` : "",
    ctx.subWorkflow ? `The failing step runs another workflow${ctx.subWorkflow.name ? ` ("${ctx.subWorkflow.name}")` : ""}, which is NOT included below.` : "",
  ].filter(Boolean);
}

export function buildDiagnosisInput(issue: IssueRow, wf: N8nWorkflow, ex: N8nExecution | null, lessons: LessonRow[], inv: Investigation | null = null): string {
  const block = (title: string, data: unknown) => `## ${title}\n\`\`\`json\n${JSON.stringify(data, null, 1)}\n\`\`\``;
  return [
    `Problem found in the workflow "${wf.name}" (${issue.kind}, seen ${issue.seen_count} time${issue.seen_count === 1 ? "" : "s"}, last at ${issue.last_seen}).`,
    `Failing step: ${issue.node ?? "(none recorded)"}${issue.node_type ? ` [${issue.node_type}]` : ""}`,
    `What Hana's quick check said: ${issue.message}`,
    ...buildNotes(issue),
    issue.error_raw ? `Raw error from n8n: ${maskPersonal(issue.error_raw)}` : "",
    lessons.length
      ? block("Lessons from similar problems solved before", lessons.map((l) => ({ errorType: l.error_type, stepType: l.node_type, sameStepType: l.node_type === issue.node_type, problem: l.problem, cause: l.cause, fix: l.fix, how: l.how_fixed })))
      : "No past lessons match this problem.",
    block("What n8n recorded about the run", executionForHana(ex, issue.node)),
    // The investigation: n8n's own definition of the failing step and the real data in the connected app, read just now.
    inv ? `## What was checked at the failing step (build your cause on these facts; never guess past them)\n${investigationBlock(inv, "explainer")}` : "",
    block("workflow.json (secrets and credential ids removed)", workflowForHana(wf)),
  ].filter(Boolean).join("\n\n");
}

// ---------- the actions ----------

export interface StoredDiagnosis extends Diagnosis {
  diagnosedAt: string;
  /** Version of the workflow the diagnosis (and any fix) is based on. */
  workflowVersionId: string | null;
  /** Worked out by a fixed rule, without the AI (cost: nothing). */
  noAi?: boolean;
  /** The investigation of the failing step: what was read (the run, n8n's definition, the real data in the app) and what it showed. */
  checked?: string[];
}

/**
 * The investigation of the failing step, for a card (the owner's rule of
 * 2026-11-15: never guess). Free and read-only. Secret-looking settings are
 * taken out of the step before anything is read from it, so no fact can
 * carry one; a line that still looks like a secret is dropped.
 */
export async function investigateIssue(issue: Pick<IssueRow, "node">, wf: N8nWorkflow, ex: N8nExecution | null, tools: HandoverTools | null): Promise<Investigation | null> {
  if (!issue.node || !wf.nodes.some((n) => n.name === issue.node)) return null;
  try {
    const safe = { ...wf, nodes: wf.nodes.map((n) => ({ ...n, parameters: withoutSecrets(((n as { parameters?: Record<string, unknown> }).parameters) ?? {}) })) };
    // n8n keeps the workflow as it was with each run: a step that was changed since is said so.
    const then = (ex as (N8nExecution & { workflowData?: { nodes?: unknown[]; connections?: unknown } }) | null)?.workflowData;
    const asItRan = Array.isArray(then?.nodes) ? ({ name: wf.name, nodes: then.nodes, connections: then.connections ?? {} } as never) : null;
    const inv = await investigateStep({ workflow: safe, step: issue.node, execution: ex, asItRan }, tools);
    const clean = (lines: string[]) => lines.filter((l) => {
      const hits: string[] = [];
      scanSecrets(l, "", hits);
      return hits.length === 0;
    });
    return { ...inv, facts: clean(inv.facts), notChecked: clean(inv.notChecked), findings: inv.findings.filter((f) => clean([f.problem, f.forBuilder ?? "", f.forOwner]).length === 3) };
  } catch {
    return null;
  }
}

const listed = (names: string[], max = 8) => (names.length ? names.slice(0, max).map((n) => `"${n}"`).join(", ") + (names.length > max ? `, and ${names.length - max} more` : "") : "nothing");

/**
 * The diagnosis for "the app says not found (or not allowed), and the thing
 * the step points at is not among what its saved login can see". No AI: both
 * halves are facts, read from the run and from the real account. It is never
 * a fix Hana makes: which account a login is connected to, what is shared
 * with it, and which of the things that do exist is the right one are the
 * owner's to decide. Returns null when the facts do not show that.
 */
export function notVisibleDiagnosis(issue: Pick<IssueRow, "category" | "node" | "error_raw" | "workflow_name">, wf: N8nWorkflow, inv: Investigation | null): Diagnosis | null {
  if (!ownerStepsFromFacts({ kind: "error", category: issue.category, step: issue.node, error: issue.error_raw }, inv)) return null;
  const m = inv!.findings.find((x) => x.missing && !x.missing.fromRun)!.missing!;
  const node = wf.nodes.find((n) => n.name === issue.node) as { name: string; type?: string; parameters?: Record<string, unknown> } | undefined;
  const app = (node && serviceName(node)) || "the app";
  const step = `"${issue.node}"`;
  const said = issue.error_raw ? ` ${app} answered: ${maskPersonal(issue.error_raw).slice(0, 240)}.` : "";
  const sees = `Through the step's saved login "${m.login}", Hana read what the account really has: ${listed(m.sees)}. "${m.name}" is not among them.`;
  const field = `In n8n, open the workflow "${issue.workflow_name}" and double-click the step ${step}. Find the field "${m.path}" and open its list.`;
  const base = {
    evidence: `${sees}${issue.error_raw ? ` The run's own error: ${maskPersonal(issue.error_raw).slice(0, 240)}` : ""}`,
    // The facts this rests on: what the login can see, and what the app said.
    basedOn: [sees, ...(issue.error_raw ? [`The run's error: ${maskPersonal(issue.error_raw).slice(0, 240)}`] : [])],
    causeCategory: (issue.category === "access" ? "access" : "wrong_resource") as "access" | "wrong_resource",
    confidence: "high" as const, canAutoFix: false, changes: [],
    howToCheck: "Run the workflow once (or wait for its next run), then press Check now. This card closes by itself when the run is clean.",
    prevention: "When a step points at a channel, sheet, database or folder, choose it from the step's own list instead of typing its name: the list only shows what the saved login can really see.",
    needsRedesign: false, redesignBrief: null,
  };
  if (m.loginSeesRest) {
    return {
      ...base,
      cause: `The step ${step} points at "${m.name}", which does not exist in the connected account under that name.${said} ${sees} The same login does show the rest of what this step uses, so the account is the right one.`,
      whyNotAutoFix: `only you know whether "${m.name}" should be created, or which of the things that do exist is the one you mean`,
      fixSummary: `Choose the right one in the step ${step}, or create "${m.name}" in ${app}.`,
      teachSteps: [
        { title: "Look at what really exists", where: field, change: `See whether the one you mean is in the list under another name. Hana read: ${listed(m.sees, 12)}.`, why: "The step can only use something the connected account really has, under its exact name." },
        { title: "Choose it, or create it", where: `In that same field, or in ${app} itself.`, change: `If it is in the list, choose it and click Save. If it should be called "${m.name}", create it in ${app} first (or rename the one you mean to exactly that), then choose it and click Save.`, why: `Right now the step asks ${app} for "${m.name}", and ${app} has nothing with that name.` },
      ],
    };
  }
  return {
    ...base,
    cause: `The step ${step} points at "${m.name}", but the account behind its saved login cannot see it.${said} ${sees} So either the login is connected to a different account or workspace than the one that has "${m.name}", or "${m.name}" has not been shared with it.`,
    whyNotAutoFix: `this is about which account the saved login "${m.login}" is connected to, and what is shared with it. Only you can sign in or share something`,
    fixSummary: `Check which account the login "${m.login}" is connected to, and share "${m.name}" with it.`,
    teachSteps: [
      { title: "Check which account the login is connected to", where: `In n8n: left menu "Credentials", open "${m.login}".`, change: `Look at which account or workspace it is signed in to. If it is not the one that has "${m.name}", reconnect it to the right one and click Save.`, why: "A saved login only sees the things of the account it is connected to." },
      { title: `Share "${m.name}" with that account`, where: `In ${app} itself, open "${m.name}".`, change: `Share it with the account behind the login "${m.login}" (or add the app or integration to it). If it does not exist yet, create it.`, why: "Being signed in is not enough: the account must also be allowed to see that item." },
      { title: "Choose it in the step again", where: field, change: `Choose "${m.name}" from the list and click Save.`, why: "Choosing from the list proves the login can see it now." },
    ],
  };
}

/**
 * The diagnosis for "a step on the path is switched off". No AI: the cause is
 * a fact read from the workflow. Hana offers to switch the step back on only
 * when that is safe and enough:
 *  - never in a [TEST] copy for a step the office's test rules switch off on
 *    purpose (it could message real people or change another system)
 *  - never when the step has no saved login (switching it on would only fail)
 *  - never for a trigger (that changes when the workflow starts)
 * Returns null when this is not that kind of problem.
 */
export function switchedOffDiagnosis(issue: Pick<IssueRow, "category" | "node" | "context_json" | "workflow_name">, wf: N8nWorkflow, ownerEmail?: string): Diagnosis | null {
  if (issue.category !== "disabled_step" || !issue.node) return null;
  const node = wf.nodes.find((n) => n.name === issue.node) as { name: string; type?: string; disabled?: boolean; parameters?: Record<string, unknown>; credentials?: Record<string, { id?: unknown; name?: unknown }> } | undefined;
  if (!node || node.disabled !== true) return null;
  let ctx: IssueContext | null = null;
  try {
    ctx = issue.context_json ? (JSON.parse(issue.context_json) as IssueContext) : null;
  } catch {
    ctx = null;
  }
  const step = `"${node.name}"`;
  const app = serviceName(node);
  const trigger = /trigger$/i.test(String(node.type)) || node.type === "n8n-nodes-base.webhook";
  const onPurpose = isTestCopy(wf) && offOnPurposeInTest(node, ownerEmail);
  const noLogin = ctx?.noLogin === true || lacksLogin(node, new Set());
  const switchOn: TeachStep = {
    title: `Switch ${step} back on`,
    where: `In the workflow editor of "${wf.name}", click the step ${step} once to select it. A switched-off step looks greyed out.`,
    change: "Press the D key, or use the Activate button in the small toolbar that appears above the step. The step should no longer look greyed out. Then click Save.",
    why: "A switched-off step does nothing and hands its input straight on, so the steps after it never get its result.",
  };
  const login: TeachStep = {
    title: `Give ${step} a saved login`,
    where: `Double-click ${step} to open it and find the credential field near the top.`,
    change: `Choose a saved login (credential)${app ? ` for ${app}` : ""}. If there is none yet, create it there: only you can type in the key or sign in. Never paste a key into the step's other fields.`,
    why: "Without a saved login the step is refused by the other app the moment it runs.",
  };
  const base = {
    cause: `The step ${step} is switched off (deactivated). A switched-off step does nothing: it passes what it received straight on. ${ctx?.endedAt && ctx.endedAt !== node.name ? `So the steps after it did not get what they needed, and the run ended at "${ctx.endedAt}".` : "So the steps after it do not get what they expect."}`,
    evidence: `In the workflow, ${step} is marked as deactivated${ctx?.path?.length ? `. The run went: ${ctx.path.join(" -> ")}` : ""}.`,
    basedOn: [] as string[],
    causeCategory: "disabled_step" as const,
    confidence: "high" as const,
    howToCheck: `Run the workflow once. The run should now go through ${step} and finish. Then press Check now: this card closes by itself.`,
    prevention: "Before you publish or test a workflow, look for greyed-out steps: they are switched off.",
    needsRedesign: false,
    redesignBrief: null,
  };
  if (onPurpose) {
    return {
      ...base, canAutoFix: false, changes: [],
      whyNotAutoFix: `this is a [TEST] copy, and the office switched ${step} off on purpose. In a test copy every step that is not a plain read is switched off, so a test can never message real people or change another system${noLogin ? "; the step also has no saved login" : ""}. Hana does not switch such a step on`,
      fixSummary: `Nothing is wrong with the [TEST] copy itself: ${step} is off by design, so a run of this copy cannot get a real answer from it. Test that step in the real workflow.`,
      teachSteps: [
        { title: "Know what you are looking at", where: `The workflow "${wf.name}" in n8n. Its name starts with [TEST].`, change: "Leave this copy as it is. It was made by the office for safe testing.", why: `In a test copy ${step} is switched off on purpose, so this copy can only test the steps before and around it.` },
        { title: "Open the real workflow", where: `In n8n, open the workflow with the same name without "[TEST]" in front.`, change: `Check that ${step} is switched on there (not greyed out).`, why: "The real workflow is the one that will run for the client." },
        ...(noLogin ? [{ ...login, where: `In the real workflow, double-click ${step} and find the credential field near the top.` }] : []),
        { title: "Test that step by hand", where: "In the real workflow's editor.", change: `Click ${step}, then use its Execute step button (or Execute workflow and send one test request).`, why: "That is the only way to see this step's real answer; the test copy never calls it." },
      ],
    };
  }
  if (trigger || noLogin) {
    return {
      ...base, canAutoFix: false, changes: [],
      whyNotAutoFix: trigger
        ? `${step} is a trigger: switching it on changes when the workflow starts, and that is your decision`
        : `switching ${step} on is not enough: it has no saved login (credential), so it would fail straight away. Only you can add a login`,
      fixSummary: trigger ? `Switch the trigger ${step} back on if the workflow should start from it.` : `Give ${step} a saved login, then switch it back on.`,
      teachSteps: [...(noLogin && !trigger ? [login] : []), switchOn],
    };
  }
  return {
    ...base, canAutoFix: true, whyNotAutoFix: null,
    fixSummary: `Switch the step ${step} back on.`,
    changes: [{ nodeName: node.name, path: SWITCH_ON_PATH, newValue: true, why: `${step} is switched off, so the steps after it never get its result.` }],
    teachSteps: [switchOn],
  };
}

/** Hana reads the workflow and the failed run, and explains the cause. Costs a few cents. */
export async function diagnoseIssue(
  db: DB, issueId: string, client: N8nClient, streamer: ModelStreamer,
  /** The read-only line to n8n for the investigation (default: from .env; null when the MCP token is not set). */
  tools: HandoverTools | null = handoverTools(),
): Promise<StoredDiagnosis> {
  const issue = getIssue(db, issueId);
  if (!issue) throw new HanaError("Issue not found.");
  const spend = canSpendOnIssue(issue);
  if (!spend.ok) throw new HanaError(spend.reason);

  const wf = await client.getWorkflow(issue.workflow_id);
  // A switched-off step needs no AI to explain: the answer is the same every time, and free.
  const plain = switchedOffDiagnosis(issue, wf, cleanValue(process.env.OWNER_TEST_EMAIL));
  if (plain) {
    const stored: StoredDiagnosis = { ...plain, diagnosedAt: new Date().toISOString(), workflowVersionId: wf.versionId ?? null, noAi: true };
    await dropStaleTestCopy(issue, client);
    updateIssue(db, issueId, { diagnosis_json: JSON.stringify(stored), fix_json: null, teach_json: null });
    return stored;
  }
  let ex: N8nExecution | null = null;
  if (issue.execution_id) {
    try {
      ex = await client.getExecution(issue.execution_id);
    } catch {
      ex = null; // n8n may have pruned the run; diagnose from the workflow and the stored error
    }
  }
  // Investigate before explaining: the failing step against n8n's definition of it and the real data in the connected app.
  const inv = await investigateIssue(issue, wf, ex, tools);
  const checked = inv ? investigationLines(inv).slice(0, 14) : undefined;
  // What Hana could not read is counted on the office's "Can't do yet" list (never fails).
  let met = false;
  for (const kind of kindsOfNotChecked(inv?.notChecked ?? [])) met = noteCantDo(db, kind, issue.node_type) !== null || met;
  // The app said "not found" and the thing is not among what the login can see: both are facts, so no AI is asked (cost: nothing).
  const byFacts = notVisibleDiagnosis(issue, wf, inv);
  if (byFacts) {
    const stored: StoredDiagnosis = { ...byFacts, diagnosedAt: new Date().toISOString(), workflowVersionId: wf.versionId ?? null, noAi: true, checked };
    await dropStaleTestCopy(issue, client);
    updateIssue(db, issueId, { diagnosis_json: JSON.stringify(stored), fix_json: null, teach_json: null });
    if (met) syncCantDoFile(db);
    return stored;
  }
  const data = await askHana({
    db, issueId, streamer,
    system: agentRolePrompt("hana"),
    input: buildDiagnosisInput(issue, wf, ex, [...lessonsFor(db, issue), ...relatedLessons(db, issue)], inv),
    schema: DiagnosisSchema, toolName: "submit_diagnosis", toolDescription: "Submit the diagnosis, the fix (if you can make it) and the step-by-step guide.",
    model: MODELS.worker, effort: "medium", maxTokens: 12_000,
  });
  const stored: StoredDiagnosis = { ...data, diagnosedAt: new Date().toISOString(), workflowVersionId: wf.versionId ?? null, checked };
  // A fix that needs steps added, removed or re-wired is beyond what Hana can do herself: counted on the "Can't do yet" list.
  if (data.needsRedesign) met = noteCantDo(db, "hana_settings_only", issue.node_type) !== null || met;
  if (met) syncCantDoFile(db);
  // A new diagnosis makes an older prepared fix and translations stale.
  await dropStaleTestCopy(issue, client);
  updateIssue(db, issueId, { diagnosis_json: JSON.stringify(stored), fix_json: null, teach_json: null });
  return stored;
}

/**
 * A new diagnosis replaces the prepared fix, so that fix's [TEST] copy has no
 * use any more: remove it from n8n rather than leave it behind. Only ever a
 * workflow named [TEST] (the client refuses anything else), and never the
 * copy of a fix that was applied.
 */
async function dropStaleTestCopy(issue: IssueRow, client: N8nClient): Promise<void> {
  try {
    const fix = issue.fix_json ? (JSON.parse(issue.fix_json) as { status?: string; test?: { workflowId?: string } }) : null;
    if (fix?.test?.workflowId && fix.status !== "applied") await client.deleteTestWorkflow(fix.test.workflowId);
  } catch {
    /* an old test copy left behind is harmless */
  }
}

export const TEACH_LANGUAGES = { "en-IN": "English", "hi-IN": "Hindi", "gu-IN": "Gujarati" } as const;
export type TeachLang = keyof typeof TEACH_LANGUAGES;

/** The teach-me steps in the chosen language (English needs no AI; translations are cached on the issue). */
export async function teachSteps(db: DB, issueId: string, lang: TeachLang, streamer: ModelStreamer): Promise<TeachStep[]> {
  const issue = getIssue(db, issueId);
  if (!issue?.diagnosis_json) throw new HanaError("Diagnose the issue first.");
  const diagnosis = JSON.parse(issue.diagnosis_json) as StoredDiagnosis;
  if (lang === "en-IN") return diagnosis.teachSteps;
  const cache = (issue.teach_json ? JSON.parse(issue.teach_json) : {}) as Partial<Record<TeachLang, TeachStep[]>>;
  if (cache[lang]) return cache[lang]!;
  const { steps } = await askHana({
    db, issueId, streamer,
    system: `You translate step-by-step instructions for a beginner into simple, spoken ${TEACH_LANGUAGES[lang]}. Keep the same number of steps and the same meaning. Keep n8n step names, field names, button names and anything in quotes in English exactly as written. Do not add or remove steps.`,
    input: `Translate these steps into ${TEACH_LANGUAGES[lang]}:\n\`\`\`json\n${JSON.stringify(diagnosis.teachSteps, null, 1)}\n\`\`\``,
    schema: TranslatedStepsSchema, toolName: "submit_translation", toolDescription: "Submit the translated steps.",
    model: MODELS.worker, effort: "low", maxTokens: 6_000,
  });
  if (steps.length !== diagnosis.teachSteps.length) throw new HanaError("The translation came back with a different number of steps. Try again.");
  updateIssue(db, issueId, { teach_json: JSON.stringify({ ...cache, [lang]: steps }) });
  return steps;
}
