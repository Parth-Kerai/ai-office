import type { N8nClient, N8nExecution, N8nWorkflowInput } from "./n8n-client";

/**
 * Test run (Rosa, Phase 4). The owner's rules, enforced in code:
 *  - only workflows that start with a Webhook or Manual trigger are tested
 *  - no real emails/messages to real customers: every email goes to the
 *    owner's own address; messaging nodes and write HTTP calls are switched off
 *  - nothing is ever published/activated (the n8n client cannot do it)
 *  - pass/fail is reported per test
 *
 * n8n's public API cannot start a workflow. So the test copy is uploaded
 * inactive, the owner clicks "Execute workflow" in n8n (which makes the test
 * webhook listen once), and the app sends the payload and reads the result.
 */

export class TestRunError extends Error {}

const WEBHOOK = "n8n-nodes-base.webhook";
const MANUAL = "n8n-nodes-base.manualTrigger";

/** Email nodes: where the recipient and cc/bcc live. */
const EMAIL_NODES: Record<string, { to: string; ccBcc: string[]; ccBccIn?: string }> = {
  "n8n-nodes-base.gmail": { to: "sendTo", ccBcc: ["ccList", "bccList"], ccBccIn: "options" },
  "n8n-nodes-base.emailSend": { to: "toEmail", ccBcc: ["ccEmail", "bccEmail"] },
};

/** Nodes that message people through channels we can't redirect to an email address. */
const MESSAGING_NODES = new Set([
  "n8n-nodes-base.slack", "n8n-nodes-base.telegram", "n8n-nodes-base.whatsApp", "n8n-nodes-base.twilio",
  "n8n-nodes-base.discord", "n8n-nodes-base.googleChat", "n8n-nodes-base.mandrill", "n8n-nodes-base.sendGrid",
]);
const HTTP = "n8n-nodes-base.httpRequest";

type Node = Record<string, unknown> & { name: string; type: string; parameters?: Record<string, unknown>; disabled?: boolean };

const isTriggerType = (t: string) => /trigger$/i.test(t) || t === WEBHOOK;
const isWriteHttp = (n: Node) => n.type === HTTP && String(n.parameters?.method ?? "GET").toUpperCase() !== "GET";
/** Gmail only sends on these operations; reads are harmless. */
const sendsEmail = (n: Node) =>
  n.type === "n8n-nodes-base.emailSend"
    ? true
    : n.type === "n8n-nodes-base.gmail"
      ? (n.parameters?.resource ?? "message") === "message" && ["send", "sendAndWait"].includes(String(n.parameters?.operation ?? "send"))
      : false;
/** A Gmail reply goes to whoever wrote the original email: the recipient can't be redirected. */
const repliesByEmail = (n: Node) => n.type === "n8n-nodes-base.gmail" && String(n.parameters?.operation ?? "") === "reply";

export function testTrigger(wf: N8nWorkflowInput): { kind: "webhook" | "manual"; node: Node } {
  const triggers = (wf.nodes as Node[]).filter((n) => isTriggerType(n.type) || n.type === MANUAL);
  const node = triggers.find((n) => n.type === WEBHOOK) ?? triggers.find((n) => n.type === MANUAL);
  if (!node) {
    const found = triggers.map((t) => t.type.split(".").pop()).join(", ") || "none";
    throw new TestRunError(`Only workflows that start with a Webhook or Manual trigger can be test-run. This one starts with: ${found}. Test it by hand in n8n using the test plan.`);
  }
  return { kind: node.type === WEBHOOK ? "webhook" : "manual", node };
}

export interface TestCopy {
  workflow: N8nWorkflowInput;
  trigger: "webhook" | "manual";
  /** Path of the test webhook (webhook trigger only). */
  webhookPath: string | null;
  httpMethod: string;
  /** What was changed for safety, in plain English. */
  changes: string[];
}

/** Builds the safe "[TEST]" copy. Pure. */
export function makeTestCopy(wf: N8nWorkflowInput, ownerEmail: string, uniqueId: string): TestCopy {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ownerEmail)) throw new TestRunError("OWNER_TEST_EMAIL in .env is not a valid email address.");
  const copy = structuredClone(wf) as N8nWorkflowInput;
  const { kind, node: trigger } = testTrigger(copy);
  const changes: string[] = [];
  let webhookPath: string | null = null;
  let httpMethod = "POST";

  for (const n of copy.nodes as Node[]) {
    delete n.credentials; // the owner picks credentials in n8n
    n.parameters ??= {};

    if (n === trigger && kind === "webhook") {
      webhookPath = `ai-office-test-${uniqueId}`;
      httpMethod = String(n.parameters.httpMethod ?? "GET").toUpperCase();
      n.parameters.path = webhookPath;
      if ((n.parameters.authentication ?? "none") !== "none") {
        n.parameters.authentication = "none";
        changes.push(`"${n.name}": webhook authentication switched off for the test (the test address only works while you click Execute in n8n).`);
      }
      continue;
    }
    if (n !== trigger && (isTriggerType(n.type) || n.type === MANUAL)) {
      n.disabled = true;
      changes.push(`"${n.name}": extra trigger switched off for the test.`);
      continue;
    }
    const email = EMAIL_NODES[n.type];
    if (email && sendsEmail(n)) {
      n.parameters[email.to] = ownerEmail;
      const holder = email.ccBccIn ? ((n.parameters[email.ccBccIn] ??= {}) as Record<string, unknown>) : n.parameters;
      for (const k of email.ccBcc) delete holder[k];
      changes.push(`"${n.name}": recipient replaced with your own email; cc/bcc removed.`);
      continue;
    }
    if (MESSAGING_NODES.has(n.type) || isWriteHttp(n) || repliesByEmail(n)) {
      n.disabled = true;
      changes.push(`"${n.name}": switched off for the test (it could message real people or change another system).`);
    }
  }

  copy.name = `[TEST] ${wf.name}`;
  // Keep test executions so the result can be read back. No error workflow in tests.
  const { errorWorkflow: _drop, ...rest } = (copy.settings ?? {}) as Record<string, unknown>;
  copy.settings = { ...rest, executionOrder: "v1", saveManualExecutions: true, saveDataSuccessExecution: "all", saveDataErrorExecution: "all" };
  return { workflow: copy, trigger: kind, webhookPath, httpMethod, changes };
}

/**
 * Re-checks the workflow as it is in n8n right now (the owner may have edited
 * it): refuses to test if anything could reach someone other than the owner.
 */
export function unsafeNodes(live: N8nWorkflowInput, ownerEmail: string): string[] {
  const problems: string[] = [];
  for (const n of live.nodes as Node[]) {
    if (n.disabled === true) continue;
    const email = EMAIL_NODES[n.type];
    if (email && sendsEmail(n)) {
      const to = String(n.parameters?.[email.to] ?? "").trim();
      const holder = (email.ccBccIn ? n.parameters?.[email.ccBccIn] : n.parameters) as Record<string, unknown> | undefined;
      const extra = email.ccBcc.filter((k) => String(holder?.[k] ?? "").trim() !== "");
      if (to.toLowerCase() !== ownerEmail.toLowerCase()) problems.push(`"${n.name}" would email "${to || "(empty)"}", not your own address.`);
      if (extra.length) problems.push(`"${n.name}" has cc/bcc recipients.`);
    } else if (MESSAGING_NODES.has(n.type) || repliesByEmail(n)) problems.push(`"${n.name}" (messaging node) is switched on.`);
    else if (isWriteHttp(n)) problems.push(`"${n.name}" (HTTP ${String(n.parameters?.method)}) is switched on.`);
  }
  if (live.name && !live.name.startsWith("[TEST]")) problems.push("The workflow's name no longer starts with [TEST].");
  return problems;
}

export interface TestResult {
  test: string;
  status: "pass" | "fail" | "not_run";
  message: string;
  executionId: string | null;
  failedNode: string | null;
  nodesRun: string[];
  at: string;
}

/** Pass/fail from one n8n execution. Pure. */
export function judgeExecution(test: string, ex: N8nExecution, now = new Date().toISOString()): TestResult {
  const result = ex.data?.resultData;
  const runData = result?.runData ?? {};
  const nodesRun = Object.keys(runData);
  // A node that failed but continued (onError) still counts as a failure of the test.
  const nodeError = Object.entries(runData)
    .map(([name, runs]) => ({ name, error: runs.find((r) => r.error)?.error }))
    .find((x) => x.error);
  const base = { test, executionId: ex.id ?? null, nodesRun, at: now };

  if (ex.status === "success" && !nodeError) {
    return { ...base, status: "pass", message: `Finished without errors. ${nodesRun.length} node${nodesRun.length === 1 ? "" : "s"} ran.`, failedNode: null };
  }
  if (ex.status === "running" || ex.status === "new" || ex.status === "waiting") {
    return { ...base, status: "not_run", message: `The run has not finished yet (status: ${ex.status}). Check again in a moment.`, failedNode: null };
  }
  const failedNode = result?.error?.node?.name ?? nodeError?.name ?? result?.lastNodeExecuted ?? null;
  const why = result?.error?.message ?? nodeError?.error?.message ?? `Execution status: ${ex.status ?? "unknown"}`;
  const hint = result?.error?.description ?? nodeError?.error?.description;
  return { ...base, status: "fail", message: `${failedNode ? `Failed at "${failedNode}": ` : ""}${why}${hint ? ` (${hint})` : ""}`, failedNode };
}

/** Newest execution of the workflow that started at or after `sinceIso`, with data. */
export async function latestExecutionSince(
  client: N8nClient,
  workflowId: string,
  sinceIso: string,
  opts: { tries?: number; waitMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<N8nExecution | null> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const since = Date.parse(sinceIso) - 2_000; // allow small clock differences
  for (let i = 0; i < (opts.tries ?? 10); i++) {
    const { data } = await client.listExecutions({ workflowId, limit: 3 });
    const found = data.find((e) => e.startedAt && Date.parse(e.startedAt) >= since);
    if (found && found.status !== "running" && found.status !== "new") return client.getExecution(found.id);
    await sleep(opts.waitMs ?? 1_500);
  }
  return null;
}

/**
 * Sends one payload to the test webhook. The address only answers while the
 * owner has clicked "Execute workflow" in the n8n editor.
 */
export async function sendToTestWebhook(
  baseUrl: string,
  path: string,
  method: string,
  payload: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const url = `${baseUrl.replace(/\/+$/, "")}/webhook-test/${path}`;
  const hasBody = !["GET", "HEAD"].includes(method);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method,
      headers: hasBody ? { "content-type": "application/json" } : {},
      body: hasBody ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, message: "Could not reach the test webhook on your n8n. Check your internet connection." };
  }
  if (res.status === 404) {
    return { ok: false, message: 'n8n isn\'t listening. Open the [TEST] workflow in n8n, click "Execute workflow" (it then waits for the test event), and press Send again within about 2 minutes.' };
  }
  // Any other status means the webhook received the payload; the execution result decides pass/fail.
  return { ok: true };
}
