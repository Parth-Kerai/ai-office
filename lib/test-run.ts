import { TEST_CREDENTIALS } from "../config/test-run";
import type { N8nClient, N8nCredential, N8nExecution, N8nWorkflowInput } from "./n8n-client";

/**
 * Test run (Rosa, Phase 4). The owner's rules, enforced in code:
 *  - only workflows that start with a Webhook or Manual trigger are tested
 *  - no real emails/messages to real customers: every email goes to the
 *    owner's own address; messaging nodes and write HTTP calls are switched off
 *  - Google Sheets nodes read and write only the owner's test sheet
 *  - nothing is ever published/activated (the n8n client cannot do it)
 *  - pass/fail is reported per test, decided from node-level execution data
 *
 * n8n's public API cannot start a workflow. So the test copy is uploaded
 * inactive, the owner clicks "Execute workflow" in n8n (which makes the test
 * webhook listen once), and the app sends the payload and reads the result.
 */

export class TestRunError extends Error {}

const WEBHOOK = "n8n-nodes-base.webhook";
const MANUAL = "n8n-nodes-base.manualTrigger";
const SHEETS = "n8n-nodes-base.googleSheets";
const HTTP = "n8n-nodes-base.httpRequest";
const SHEETS_CRED = "googleSheetsOAuth2Api";

/** Helper nodes the app adds to the test copy (clear old rows, header row). */
export const SETUP_PREFIX = "[TEST setup]";
/** Query parameter the app adds to the test call when old rows should be cleared first. */
export const CLEAR_PARAM = "aiOfficeClear";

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

type Node = Record<string, unknown> & {
  name: string; type: string; parameters?: Record<string, unknown>; disabled?: boolean;
  credentials?: Record<string, { id?: string; name: string }>; position?: [number, number];
};

export interface TestSheet {
  id: string;
  tab: string;
}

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
/** Sheets operations that add a row. */
const appendsRow = (n: Node) => n.type === SHEETS && ["append", "appendOrUpdate"].includes(String(n.parameters?.operation ?? ""));

export function testTrigger(wf: N8nWorkflowInput): { kind: "webhook" | "manual"; node: Node } {
  const triggers = (wf.nodes as Node[]).filter((n) => isTriggerType(n.type) || n.type === MANUAL);
  const node = triggers.find((n) => n.type === WEBHOOK) ?? triggers.find((n) => n.type === MANUAL);
  if (!node) {
    const found = triggers.map((t) => t.type.split(".").pop()).join(", ") || "none";
    throw new TestRunError(`Only workflows that start with a Webhook or Manual trigger can be test-run. This one starts with: ${found}. Test it by hand in n8n using the test plan.`);
  }
  return { kind: node.type === WEBHOOK ? "webhook" : "manual", node };
}

/**
 * The header columns the workflow's Google Sheets nodes expect: mapped
 * columns in Kai's order, then "column to match on" and lookup columns.
 */
export function expectedSheetColumns(wf: N8nWorkflowInput): string[] {
  const cols: string[] = [];
  const add = (c: unknown) => {
    if (typeof c === "string" && c.trim() && !c.trim().startsWith("=") && !cols.includes(c.trim())) cols.push(c.trim());
  };
  type Columns = { value?: Record<string, unknown>; matchingColumns?: unknown[]; schema?: Array<{ id?: unknown }> };
  const sheets = (wf.nodes as Node[]).filter((n) => n.type === SHEETS && !n.name.startsWith(SETUP_PREFIX));
  for (const n of sheets) {
    const columns = n.parameters?.columns as Columns | undefined;
    Object.keys(columns?.value ?? {}).forEach(add);
    (columns?.schema ?? []).forEach((s) => add(s?.id));
  }
  for (const n of sheets) {
    ((n.parameters?.columns as Columns | undefined)?.matchingColumns ?? []).forEach(add);
    const filters = n.parameters?.filtersUI as { values?: Array<{ lookupColumn?: unknown }> } | undefined;
    (filters?.values ?? []).forEach((f) => add(f?.lookupColumn));
  }
  return cols;
}

export interface TestCopyOptions {
  /** The owner's test sheet. When set, every Google Sheets node points at it. */
  sheet?: TestSheet;
  /** The owner's existing n8n credentials (id, name, type), read from n8n. */
  credentials?: N8nCredential[];
}

export interface TestCopy {
  workflow: N8nWorkflowInput;
  trigger: "webhook" | "manual";
  /** Path of the test webhook (webhook trigger only). */
  webhookPath: string | null;
  httpMethod: string;
  /** What was changed, in plain English. */
  changes: string[];
  /** Things the owner still has to do by hand in n8n (empty = nothing). */
  todo: string[];
}

/** Builds the safe "[TEST]" copy. Pure. */
export function makeTestCopy(wf: N8nWorkflowInput, ownerEmail: string, uniqueId: string, opts: TestCopyOptions = {}): TestCopy {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ownerEmail)) throw new TestRunError("OWNER_TEST_EMAIL in .env is not a valid email address.");
  if (opts.sheet && !/^[A-Za-z0-9_-]{20,}$/.test(opts.sheet.id)) throw new TestRunError("TEST_SHEET_ID in .env doesn't look like a Google Sheet ID (the long code in the sheet's address).");
  const copy = structuredClone(wf) as N8nWorkflowInput;
  const { kind, node: trigger } = testTrigger(copy);
  const changes: string[] = [];
  const todo: string[] = [];
  let webhookPath: string | null = null;
  let httpMethod = "POST";
  const columns = expectedSheetColumns(wf);

  const findCredential = (nodeType: string, placeholderTypes: string[]) => {
    const rule = TEST_CREDENTIALS.find((r) => r.nodeTypes.includes(nodeType));
    if (!rule) return { rule: null, cred: null, mismatch: false };
    // Kai built the node for another kind of credential (e.g. a service account): don't force ours on it.
    const mismatch = placeholderTypes.length > 0 && !placeholderTypes.includes(rule.credentialType);
    const cred = mismatch ? null : ((opts.credentials ?? []).find((c) => c.name === rule.name && c.type === rule.credentialType) ?? null);
    return { rule, cred, mismatch };
  };
  const attached = new Map<string, string[]>();
  const missing = new Map<string, string[]>();

  for (const n of copy.nodes as Node[]) {
    const placeholderTypes = Object.keys(n.credentials ?? {});
    delete n.credentials;
    n.parameters ??= {};

    // Existing credentials, matched by node type and credential name.
    const { rule, cred, mismatch } = findCredential(n.type, placeholderTypes);
    if (cred && rule) {
      n.credentials = { [rule.credentialType]: { id: cred.id, name: cred.name } };
      attached.set(cred.name, [...(attached.get(cred.name) ?? []), n.name]);
    } else if (rule) {
      const why = mismatch ? `needs a "${placeholderTypes.join("/")}" credential` : `no credential named "${rule.name}" (${rule.credentialType}) in your n8n`;
      missing.set(why, [...(missing.get(why) ?? []), n.name]);
    } else if (placeholderTypes.length && n !== trigger) {
      const why = `needs a "${placeholderTypes.join("/")}" credential`;
      missing.set(why, [...(missing.get(why) ?? []), n.name]);
    }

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
    if (n.type === SHEETS) {
      if (opts.sheet) {
        // Only the document and tab change. Column mappings, "column to match on" and values stay as Kai built them.
        n.parameters.documentId = { __rl: true, mode: "id", value: opts.sheet.id };
        n.parameters.sheetName = { __rl: true, mode: "name", value: opts.sheet.tab };
      } else {
        todo.push(`"${n.name}": choose a test spreadsheet (set TEST_SHEET_ID in .env to have this done for you).`);
      }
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

  const sheetNodes = (copy.nodes as Node[]).filter((n) => n.type === SHEETS).map((n) => n.name);
  if (opts.sheet && sheetNodes.length) {
    changes.push(`Google Sheets nodes (${sheetNodes.join(", ")}) now use your test sheet, tab "${opts.sheet.tab}". Column mappings are unchanged.`);
  }
  for (const [name, nodes] of attached) changes.push(`Your credential "${name}" attached to: ${nodes.join(", ")}.`);
  for (const [why, nodes] of missing) todo.push(`Pick a credential by hand in: ${nodes.join(", ")} (${why}).`);

  // Test-sheet housekeeping: helper nodes on their own branch from the trigger.
  const sheetCred = (opts.credentials ?? []).find((c) => c.type === SHEETS_CRED && TEST_CREDENTIALS.some((r) => r.credentialType === SHEETS_CRED && r.name === c.name));
  if (opts.sheet && sheetNodes.length) {
    if (!sheetCred) {
      todo.push(`Add this header row to the test sheet yourself (no Google Sheets credential to do it with): ${columns.join(", ") || "the columns the workflow uses"}.`);
    } else {
      addSheetSetup(copy, trigger, kind, opts.sheet, columns, sheetCred);
      if (kind === "webhook") changes.push(`Added helper nodes ("${SETUP_PREFIX} …") that clear old test rows (the header stays) before a happy-path run.`);
      if (columns.length) {
        changes.push(`Added helper nodes ("${SETUP_PREFIX} …") that add the header row (${columns.join(", ")}) if row 1 of the test sheet is empty. They run before the rest of the workflow.`);
      } else {
        todo.push("Add the header row to the test sheet yourself: the workflow maps columns automatically, so the app can't tell which columns it expects.");
      }
    }
  }

  copy.name = `[TEST] ${wf.name}`;
  // Keep test executions so the result can be read back. No error workflow in tests.
  const { errorWorkflow: _drop, ...rest } = (copy.settings ?? {}) as Record<string, unknown>;
  copy.settings = { ...rest, executionOrder: "v1", saveManualExecutions: true, saveDataSuccessExecution: "all", saveDataErrorExecution: "all" };
  return { workflow: copy, trigger: kind, webhookPath, httpMethod, changes, todo };
}

/**
 * Adds the housekeeping branch, built only from Google Sheets, IF and Set
 * nodes (n8n blocks Google credentials inside HTTP Request nodes):
 *
 *   trigger → Clear old rows? ─yes→ Clear old rows ─┐
 *                             └no──────────────────→ Read header row → Header row empty? ─yes→ Header columns → Add header row
 *
 * The branch hangs off the trigger and sits above every other node: with
 * execution order v1, n8n finishes the topmost branch first, so the sheet is
 * ready before the workflow's own Sheets nodes run. The workflow's own data
 * path is untouched. Every helper continues on error.
 */
function addSheetSetup(copy: N8nWorkflowInput, trigger: Node, kind: "webhook" | "manual", sheet: TestSheet, columns: string[], cred: N8nCredential): void {
  const nodes = copy.nodes as Node[];
  const [tx, ty] = trigger.position ?? [0, 0];
  const top = Math.min(ty, ...nodes.map((n) => n.position?.[1] ?? 0)) - 320;
  const credentials = { [SHEETS_CRED]: { id: cred.id, name: cred.name } };
  const onSheet = {
    resource: "sheet", authentication: "oAuth2",
    documentId: { __rl: true, mode: "id", value: sheet.id },
    sheetName: { __rl: true, mode: "name", value: sheet.tab },
  };
  const isTrue = (id: string, expression: string) => ({
    conditions: {
      options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
      conditions: [{ id, leftValue: expression, rightValue: "", operator: { type: "boolean", operation: "true", singleValue: true } }],
      combinator: "and",
    },
    options: {},
  });
  const name = (s: string) => `${SETUP_PREFIX} ${s}`;
  const link = (to: string) => [{ node: name(to), type: "main", index: 0 }];
  const conns = copy.connections as Record<string, { main?: Array<Array<{ node: string; type: string; index: number }>> }>;
  const withHeader = columns.length > 0;
  const first = kind === "webhook" ? "Clear old rows?" : withHeader ? "Read header row" : null;
  if (!first) return;
  let x = tx;
  const at = (): [number, number] => [(x += 220), top];

  if (kind === "webhook") {
    nodes.push(
      {
        id: "test-setup-clear-q", name: name("Clear old rows?"), type: "n8n-nodes-base.if", typeVersion: 2.4, position: at(),
        // The app adds ?aiOfficeClear=1 to the test call for a happy-path run only.
        parameters: isTrue("test-setup-clear", `={{ !!$json.query && $json.query.${CLEAR_PARAM} === '1' }}`),
      },
      {
        id: "test-setup-clear", name: name("Clear old rows"), type: SHEETS, typeVersion: 4.7, position: at(), credentials,
        parameters: { ...onSheet, operation: "clear", clear: "wholeSheet", keepFirstRow: true },
        onError: "continueRegularOutput", alwaysOutputData: true,
      },
    );
    conns[name("Clear old rows?")] = { main: [link("Clear old rows"), withHeader ? link("Read header row") : []] };
    if (withHeader) conns[name("Clear old rows")] = { main: [link("Read header row")] };
  }

  if (withHeader) {
    nodes.push(
      {
        id: "test-setup-read", name: name("Read header row"), type: SHEETS, typeVersion: 4.7, position: at(), credentials,
        // Row 1 read as data: nothing comes back only when row 1 is empty.
        parameters: { ...onSheet, operation: "read", options: { dataLocationOnSheet: { values: { rangeDefinition: "specifyRange", headerRow: 1, firstDataRow: 1 } } } },
        onError: "continueRegularOutput", alwaysOutputData: true, executeOnce: true,
      },
      {
        id: "test-setup-empty-q", name: name("Header row empty?"), type: "n8n-nodes-base.if", typeVersion: 2.4, position: at(),
        parameters: isTrue("test-setup-empty", "={{ Object.keys($json).length === 0 }}"),
      },
      {
        id: "test-setup-cols", name: name("Header columns"), type: "n8n-nodes-base.set", typeVersion: 3.4, position: at(),
        // One item whose keys are the column names (blank values).
        parameters: { mode: "raw", jsonOutput: JSON.stringify(Object.fromEntries(columns.map((c) => [c, ""]))), options: {} },
      },
      {
        id: "test-setup-write", name: name("Add header row"), type: SHEETS, typeVersion: 4.7, position: at(), credentials,
        // On an empty sheet, appending with automatic mapping writes the item's keys as the header row.
        parameters: { ...onSheet, operation: "append", columns: { mappingMode: "autoMapInputData", value: {}, matchingColumns: [], schema: [] }, options: { handlingExtraData: "insertInNewColumn" } },
        onError: "continueRegularOutput",
      },
    );
    conns[name("Read header row")] = { main: [link("Header row empty?")] };
    conns[name("Header row empty?")] = { main: [link("Header columns"), []] };
    conns[name("Header columns")] = { main: [link("Add header row")] };
  }

  const out = ((conns[trigger.name] ??= {}).main ??= [[]]);
  (out[0] ??= []).unshift({ node: name(first), type: "main", index: 0 });
}

/**
 * Re-checks the workflow as it is in n8n right now (the owner may have edited
 * it): refuses to test if anything could reach someone other than the owner,
 * or touch a spreadsheet other than the test sheet.
 */
export function unsafeNodes(live: N8nWorkflowInput, ownerEmail: string, opts: { sheet?: TestSheet } = {}): string[] {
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
    else if (n.type === SHEETS && opts.sheet) {
      const doc = n.parameters?.documentId as { value?: unknown } | string | undefined;
      const id = typeof doc === "string" ? doc : String(doc?.value ?? "");
      if (id !== opts.sheet.id) problems.push(`"${n.name}" points at a spreadsheet that is not your test sheet.`);
    }
  }
  if (live.name && !live.name.startsWith("[TEST]")) problems.push("The workflow's name no longer starts with [TEST].");
  return problems;
}

// ---------- what to send ----------

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * What the app actually posts. A payload written the way n8n *shows* webhook
 * data ({ body: {...}, headers?, query?, params? }) is unwrapped: the inner
 * body is posted, so the workflow sees $json.body.name, not $json.body.body.name.
 */
export function webhookRequest(payload: unknown): { body: unknown; query: Record<string, string> } {
  if (isObject(payload) && isObject(payload.body) && Object.keys(payload).every((k) => ["body", "headers", "query", "params"].includes(k))) {
    const query = isObject(payload.query)
      ? Object.fromEntries(Object.entries(payload.query).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)).map(([k, v]) => [k, String(v)]))
      : {};
    return { body: payload.body, query };
  }
  return { body: payload, query: {} };
}

// ---------- what a pass requires ----------

export interface TestExpectations {
  /** True for the happy-path test: stricter rules apply. */
  happyPath: boolean;
  /** Nodes that must have run without error and produced output. */
  mustRun: string[];
  /** Nodes that add a row to the sheet. */
  rowNodes: string[];
  /** Contact details sent in the payload that the new row must contain. */
  rowValues: Array<{ field: string; value: string }>;
}

const CONTACT_FIELD = /name|phone|mobile|tel|email/i;

function contactValues(value: unknown, path = "", out: Array<{ field: string; value: string }> = []) {
  if (isObject(value)) for (const [k, v] of Object.entries(value)) contactValues(v, k, out);
  else if ((typeof value === "string" || typeof value === "number") && CONTACT_FIELD.test(path) && String(value).trim()) out.push({ field: path, value: String(value).trim() });
  return out;
}

/**
 * Works out what this test must show, from the workflow Kai built, Rosa's
 * test cases and the payload. Happy path: every email node that writes to
 * the customer (recipient comes from the data) must run, and the row added
 * to the sheet must contain the contact details that were sent.
 */
export function buildExpectations(
  original: N8nWorkflowInput,
  test: string,
  payload: unknown,
  testCases: Array<{ kind: string; payloadFile: string | null; mustRunNodes?: string[] }> = [],
): TestExpectations {
  const mine = testCases.filter((t) => t.payloadFile === test);
  const happyCase = mine.find((t) => t.kind === "happy_path");
  const happyPath = !!happyCase || (mine.length === 0 && /happy/i.test(test));
  if (!happyPath) return { happyPath, mustRun: [], rowNodes: [], rowValues: [] };

  const nodes = original.nodes as Node[];
  const named = (happyCase?.mustRunNodes ?? []).filter((n) => nodes.some((x) => x.name === n));
  const customerEmails = nodes
    .filter((n) => n.disabled !== true && EMAIL_NODES[n.type] && sendsEmail(n) && String(n.parameters?.[EMAIL_NODES[n.type].to] ?? "").trim().startsWith("="))
    .map((n) => n.name);
  return {
    happyPath,
    mustRun: named.length ? named : customerEmails,
    rowNodes: nodes.filter((n) => n.disabled !== true && appendsRow(n)).map((n) => n.name),
    rowValues: contactValues(webhookRequest(payload).body),
  };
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

const digits = (s: string) => s.replace(/\D/g, "");
const norm = (s: string) => s.trim().toLowerCase();

/** Pass/fail from one n8n execution, read at node level. Pure. */
export function judgeExecution(test: string, ex: N8nExecution, now = new Date().toISOString(), expect?: TestExpectations): TestResult {
  const result = ex.data?.resultData;
  const runData = result?.runData ?? {};
  // The app's own helper nodes are not part of the workflow under test.
  const nodesRun = Object.keys(runData).filter((n) => !n.startsWith(SETUP_PREFIX));
  // A node set to "continue on error" is marked success by n8n; its failure only
  // shows as an output item that is exactly { error: "..." }. Count both forms.
  const continuedError = (runs: (typeof runData)[string]) => {
    for (const run of runs) {
      for (const branch of run.data?.main ?? []) {
        for (const item of branch ?? []) {
          const json = item?.json ?? {};
          if (Object.keys(json).length === 1 && typeof json.error === "string") return { message: json.error as string, description: undefined as string | undefined };
        }
      }
    }
    return undefined;
  };
  const errors = Object.entries(runData)
    .map(([name, runs]) => ({ name, error: runs.find((r) => r.error)?.error ?? continuedError(runs) }))
    .filter((x) => x.error);
  // A node that failed but continued (onError) still counts as a failure of the test.
  const nodeError = errors.find((x) => !x.name.startsWith(SETUP_PREFIX));
  const setupError = errors.find((x) => x.name.startsWith(SETUP_PREFIX));
  const setupNote = setupError
    ? ` Note: the test-sheet helper "${setupError.name}" failed (${setupError.error?.message ?? "error"}). Check the test sheet's header row and old rows yourself.`
    : "";
  const base = { test, executionId: ex.id ?? null, nodesRun, at: now };
  const last = result?.lastNodeExecuted && !result.lastNodeExecuted.startsWith(SETUP_PREFIX) ? result.lastNodeExecuted : nodesRun.at(-1);

  if (ex.status === "running" || ex.status === "new" || ex.status === "waiting") {
    return { ...base, status: "not_run", message: `The run has not finished yet (status: ${ex.status}). Check again in a moment.`, failedNode: null };
  }
  if (ex.status !== "success" || nodeError) {
    const failedNode = result?.error?.node?.name ?? nodeError?.name ?? result?.lastNodeExecuted ?? null;
    const why = result?.error?.message ?? nodeError?.error?.message ?? `Execution status: ${ex.status ?? "unknown"}`;
    const hint = result?.error?.description ?? nodeError?.error?.description;
    return { ...base, status: "fail", message: `${failedNode ? `Failed at "${failedNode}": ` : ""}${why}${hint ? ` (${hint})` : ""}${setupNote}`, failedNode };
  }

  // No errors. For the happy path that is not enough: check what actually happened.
  const outputs = (node: string) =>
    (runData[node] ?? []).flatMap((run) => (run.data?.main ?? []).flatMap((branch) => (branch ?? []).map((item) => item?.json ?? {})));
  if (expect?.happyPath) {
    const problems: string[] = [];
    let failedNode: string | null = null;

    for (const node of expect.mustRun) {
      if (!runData[node]) {
        problems.push(`"${node}" did not run${last ? ` (the run stopped at "${last}")` : ""}.`);
        failedNode ??= node;
      } else if (outputs(node).length === 0) {
        problems.push(`"${node}" ran but produced nothing.`);
        failedNode ??= node;
      }
    }

    if (expect.rowNodes.length && expect.rowValues.length) {
      const ran = expect.rowNodes.filter((n) => runData[n]);
      if (ran.length === 0) {
        problems.push(`No row was added to the sheet (${expect.rowNodes.map((n) => `"${n}"`).join(", ")} did not run).`);
        failedNode ??= expect.rowNodes[0];
      } else {
        const written = ran.flatMap((n) => outputs(n)).flatMap((json) => Object.values(json)).filter((v) => typeof v === "string" || typeof v === "number").map((v) => String(v));
        const has = (value: string) =>
          written.some((w) => norm(w) === norm(value)) || (digits(value).length >= 6 && written.some((w) => digits(w) === digits(value)));
        const missing = expect.rowValues.filter((v) => !has(v.value)).map((v) => v.field);
        if (missing.length) {
          problems.push(`The row added by "${ran[0]}" is missing the ${[...new Set(missing)].join(", ")} that was sent.`);
          failedNode ??= ran[0];
        }
      }
    }

    if (problems.length) return { ...base, status: "fail", message: `No errors, but the happy path did not complete: ${problems.join(" ")}${setupNote}`, failedNode };
    const checked = [
      expect.mustRun.length ? `${expect.mustRun.map((n) => `"${n}"`).join(", ")} ran` : "",
      expect.rowNodes.length && expect.rowValues.length ? `the new row contains the ${[...new Set(expect.rowValues.map((v) => v.field))].join(", ")} that was sent` : "",
    ].filter(Boolean);
    return {
      ...base, status: "pass", failedNode: null,
      message: `Happy path completed: ${checked.join(", and ") || "no errors"}. ${nodesRun.length} node${nodesRun.length === 1 ? "" : "s"} ran.${setupNote}`,
    };
  }

  return {
    ...base, status: "pass", failedNode: null,
    message: `Finished without errors; ${nodesRun.length} node${nodesRun.length === 1 ? "" : "s"} ran${last ? `, ending at "${last}"` : ""}. Only errors are checked for this test: compare the outcome with the test plan.${setupNote}`,
  };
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
  extraQuery: Record<string, string> = {},
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { body, query } = webhookRequest(payload);
  const url = new URL(`${baseUrl.replace(/\/+$/, "")}/webhook-test/${path}`);
  for (const [k, v] of Object.entries({ ...query, ...extraQuery })) url.searchParams.set(k, v);
  const hasBody = !["GET", "HEAD"].includes(method);
  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      method,
      headers: hasBody ? { "content-type": "application/json" } : {},
      body: hasBody ? JSON.stringify(body) : undefined,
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
