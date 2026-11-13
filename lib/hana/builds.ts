import type { DB } from "../db";
import type { N8nWorkflow } from "../n8n-client";

/**
 * What kind of build a workflow is, and which client and job it belongs to.
 * Everything except officeBuilds() is pure.
 */

// ---------- which client and job a workflow belongs to ----------

export interface BuildLink {
  clientId: string;
  clientName: string;
  clientSlug: string;
  jobId: string;
  jobTitle: string;
  /** The job's main workflow, the error workflow built with it, or the job's [TEST] copy (Rosa's test run). */
  part: "main" | "error_workflow" | "test_copy";
}

/** Every workflow the office has pushed to n8n, keyed by its n8n id. */
export function officeBuilds(db: DB): Map<string, BuildLink> {
  const rows = db
    .prepare(
      `SELECT j.id AS job_id, j.title, j.state_json, c.id AS client_id, c.name AS client_name, c.slug
         FROM jobs j JOIN clients c ON c.id = j.client_id
        WHERE j.state_json IS NOT NULL ORDER BY j.created_at`,
    )
    .all() as Array<{ job_id: string; title: string; state_json: string; client_id: string; client_name: string; slug: string }>;
  const out = new Map<string, BuildLink>();
  for (const r of rows) {
    let n8n: { workflowId?: string | null; errorWorkflowId?: string | null } | undefined;
    let testRun: { workflowId?: string | null } | undefined;
    try {
      const state = JSON.parse(r.state_json) as { n8n?: typeof n8n; testRun?: typeof testRun };
      n8n = state.n8n;
      testRun = state.testRun;
    } catch {
      continue;
    }
    const link = { clientId: r.client_id, clientName: r.client_name, clientSlug: r.slug, jobId: r.job_id, jobTitle: r.title };
    if (n8n?.workflowId) out.set(String(n8n.workflowId), { ...link, part: "main" });
    if (n8n?.errorWorkflowId) out.set(String(n8n.errorWorkflowId), { ...link, part: "error_workflow" });
    // The job's test copy: its problems belong to the same client and job, but it is not one of the delivered workflows.
    if (testRun?.workflowId && !out.has(String(testRun.workflowId))) out.set(String(testRun.workflowId), { ...link, part: "test_copy" });
  }
  return out;
}

/**
 * The client and job a problem belongs to: the workflow's own link, or, for a
 * sub-workflow or error workflow, the link of a workflow that depends on it.
 */
export function linkOf(builds: Map<string, BuildLink>, issue: { workflow_id: string; context_json?: string | null }): BuildLink | null {
  const own = builds.get(issue.workflow_id);
  if (own) return own;
  try {
    const ctx = issue.context_json ? (JSON.parse(issue.context_json) as { parents?: string[] }) : null;
    for (const id of ctx?.parents ?? []) if (builds.has(id)) return builds.get(id)!;
  } catch {
    /* no context */
  }
  return null;
}

// ---------- the kind of workflow ----------

export type WorkflowRole = "main" | "sub_workflow" | "error_workflow";

const ERROR_TRIGGER = "n8n-nodes-base.errorTrigger";
const SUB_TRIGGER = "n8n-nodes-base.executeWorkflowTrigger";
const CALL_WORKFLOW = "n8n-nodes-base.executeWorkflow";

type Node = { name?: unknown; type?: unknown; disabled?: unknown; parameters?: Record<string, unknown>; credentials?: Record<string, { id?: unknown; name?: unknown }> };
const nodesOf = (wf: Pick<N8nWorkflow, "nodes">) => (wf.nodes ?? []) as Node[];
const isTrigger = (type: string) => /trigger$/i.test(type) || type === "n8n-nodes-base.webhook";

/** error_workflow: starts from an Error Trigger. sub_workflow: can only be started by another workflow. */
export function workflowRole(wf: Pick<N8nWorkflow, "nodes">): WorkflowRole {
  const triggers = nodesOf(wf).filter((n) => n.disabled !== true && isTrigger(String(n.type))).map((n) => String(n.type));
  if (triggers.includes(ERROR_TRIGGER)) return "error_workflow";
  if (triggers.length > 0 && triggers.every((t) => t === SUB_TRIGGER)) return "sub_workflow";
  return "main";
}

/** The id of the workflow an "Execute Workflow" step runs, when it is a fixed id (not an expression). */
export function calledWorkflowId(node: Node): string | null {
  if (node.type !== CALL_WORKFLOW || node.disabled === true) return null;
  const p = node.parameters ?? {};
  if (p.source !== undefined && p.source !== "database") return null;
  const raw = p.workflowId;
  const value = raw && typeof raw === "object" ? (raw as { value?: unknown }).value : raw;
  if (typeof value === "number") return String(value);
  if (typeof value !== "string" || !value.trim() || value.trim().startsWith("=")) return null;
  return value.trim();
}

export interface BuildGraph {
  /** sub-workflow id -> workflows that run it */
  callers: Map<string, N8nWorkflow[]>;
  /** error-workflow id -> workflows that use it as their error handler */
  guards: Map<string, N8nWorkflow[]>;
}

export function buildGraph(workflows: N8nWorkflow[]): BuildGraph {
  const callers = new Map<string, N8nWorkflow[]>();
  const guards = new Map<string, N8nWorkflow[]>();
  const push = (m: Map<string, N8nWorkflow[]>, id: string, wf: N8nWorkflow) => {
    if (id === wf.id) return;
    const list = m.get(id) ?? [];
    if (!list.includes(wf)) m.set(id, [...list, wf]);
  };
  for (const wf of workflows) {
    if (wf.isArchived === true) continue;
    for (const n of nodesOf(wf)) {
      const id = calledWorkflowId(n);
      if (id) push(callers, id, wf);
    }
    const handler = (wf.settings as { errorWorkflow?: unknown } | undefined)?.errorWorkflow;
    if (typeof handler === "string" && handler.trim()) push(guards, handler.trim(), wf);
  }
  return { callers, guards };
}

// ---------- AI agents: a model, memory or tool attached to an agent ----------

type Targets = Array<Array<{ node?: string }> | null> | undefined;

/** "ai_languageModel" -> "chat model", "ai_memory" -> "memory", "ai_tool" -> "tool". */
export function partLabel(connectionType: string): string {
  if (connectionType === "ai_languageModel") return "chat model";
  return connectionType.replace(/^ai_/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

/**
 * When a step is plugged into another step through a non-"main" connection
 * (the way a chat model, memory or tool is plugged into an AI agent), returns
 * that parent and what the step is for it.
 */
export function attachedTo(wf: Pick<N8nWorkflow, "connections">, nodeName: string | null): { agent: string; part: string; connection: string } | null {
  if (!nodeName) return null;
  const outs = (wf.connections ?? {})[nodeName] as Record<string, Targets> | undefined;
  for (const [type, targets] of Object.entries(outs ?? {})) {
    if (type === "main") continue;
    const parent = (targets ?? []).flatMap((t) => t ?? []).find((t) => t?.node)?.node;
    if (parent) return { agent: parent, part: partLabel(type), connection: type };
  }
  return null;
}

/** The model, memory, tools... plugged into a step. */
export function partsOf(wf: Pick<N8nWorkflow, "connections">, parentName: string | null): Array<{ name: string; part: string }> {
  if (!parentName) return [];
  const out: Array<{ name: string; part: string }> = [];
  for (const name of Object.keys(wf.connections ?? {})) {
    const a = attachedTo(wf, name);
    if (a?.agent === parentName) out.push({ name, part: a.part });
  }
  return out;
}

// ---------- saved logins ----------

export interface CredentialRef { type: string; name: string; id: string | null }

/** The saved logins a step uses: type and name only matter to people; the id is used to match, never shown. */
export function credentialsOfNode(wf: Pick<N8nWorkflow, "nodes">, nodeName: string | null): CredentialRef[] {
  const node = nodesOf(wf).find((n) => n.name === nodeName);
  return Object.entries(node?.credentials ?? {}).map(([type, c]) => ({ type, name: String(c?.name ?? type), id: c?.id == null ? null : String(c.id) }));
}

/** Names of other workflows that use any of these saved logins. */
export function workflowsSharingCredentials(workflows: N8nWorkflow[], creds: CredentialRef[], exceptWorkflowId: string): string[] {
  const ids = new Set(creds.map((c) => c.id).filter((x): x is string => !!x));
  if (!ids.size) return [];
  return workflows
    .filter((wf) => wf.id !== exceptWorkflowId && wf.isArchived !== true && !String(wf.name).startsWith("[TEST]"))
    .filter((wf) => nodesOf(wf).some((n) => n.disabled !== true && Object.values(n.credentials ?? {}).some((c) => c?.id != null && ids.has(String(c.id)))))
    .map((wf) => wf.name);
}

/** Extra facts about a problem that decide how it is explained and who it is handed to. */
export interface IssueContext {
  role: WorkflowRole;
  /** The failing step is the model / memory / tool of this AI agent. */
  ai?: { agent: string; part: string };
  /** The failing step runs this other workflow. */
  subWorkflow?: { id: string; name: string | null };
  /** n8n ids of the workflows that run this one or use it as their error handler. */
  parents?: string[];
  /** Workflows that run this sub-workflow. */
  calledBy?: string[];
  /** Workflows whose error handler this is. */
  guards?: string[];
  /** Saved logins on the failing step (type and name, never a secret). */
  credentials?: Array<{ type: string; name: string }>;
  /** Other workflows that use the same saved login. */
  sharedWith?: string[];
  /** The app the step talks to, read from the step itself ("Slack", "Notion", "api.stripe.com"). */
  service?: string;
  /** The run ended at this step, but the cause is the card's step, further upstream. */
  endedAt?: string;
  /** From the step that caused it to the step where the run ended. */
  path?: string[];
  rootCause?: "switched_off" | "failed" | "hidden_error";
  /** n8n's execution mode of the run (trigger, webhook, manual, retry, integrated, error...). */
  runMode?: string;
  /** A switched-off step that the office's test rules switch off on purpose in a [TEST] copy. */
  offOnPurpose?: boolean;
  /** The step needs a saved login and has none attached. */
  noLogin?: boolean;
  /** Where in the step the trouble is (placeholders, empty fields). */
  fields?: string[];
  /** Every step the card is about, when it covers more than one. */
  steps?: string[];
}

// ---------- the app a step talks to ----------

/**
 * A readable name for the app a step talks to, worked out from the step
 * itself: the address of an HTTP Request, or the step's type. No list of apps
 * is kept, so any app n8n supports (or adds later) gets a name. Null for
 * steps that talk to no app (Set, IF, Code...).
 */
export function serviceName(node: { type?: unknown; parameters?: unknown; credentials?: unknown } | undefined | null): string | null {
  if (!node) return null;
  const type = String(node.type ?? "");
  const params = (node.parameters ?? {}) as Record<string, unknown>;
  if (type === "n8n-nodes-base.httpRequest") {
    const url = String(params.url ?? "").replace(/^=/, "");
    const host = /^https?:\/\/([^/\s?#{}]+)/i.exec(url)?.[1];
    return host ? host.replace(/^www\./, "") : null;
  }
  const hasLogin = Object.keys((node.credentials as object | undefined) ?? {}).length > 0;
  const ai = type.startsWith("@n8n/n8n-nodes-langchain.");
  if (!hasLogin && !ai) return null;
  const raw = type.split(".").pop() ?? "";
  const bare = raw.replace(/^(lmChat|lm|embeddings|memory|vectorStore|outputParser|tool|retriever|document)(?=[A-Z])/, "").replace(/(Trigger|Tool|Api)$/, "");
  if (!bare || (ai && !hasLogin && bare === raw)) return null;
  const words = bare.replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : null;
}
