import { TEST_CREDENTIALS } from "../config/test-run";
import { DATA_TABLE, tableChoice } from "./handover/tables";
import type { N8nClient, N8nCredential, N8nExecution, N8nWorkflowInput } from "./n8n-client";

/**
 * Test run (Rosa, Phase 4). The owner's rules, enforced in code:
 *  - only workflows that start with a Webhook or Manual trigger are tested
 *  - no real emails/messages to real customers: every email goes to the
 *    owner's own address; messaging nodes and write HTTP calls are switched off
 *  - Google Sheets nodes read and write only the owner's test sheet
 *  - nothing is ever published/activated (the n8n client cannot do it)
 *  - pass/fail is reported per test, decided from node-level execution data
 *  - a test never touches one of n8n's real data tables (2026-12-08): a Data
 *    Table step runs only on the job's own "[TEST]" table, otherwise it is off
 *  - every step the copy switches off says why, on the step and in one note
 *    at the top of the copy (2026-12-08: "never leave ... steps switched off
 *    unless I asked, or the reason is written down")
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
/** The note the office puts at the top of every test copy: what the copy is, and what is switched off in it and why. */
export const TEST_NOTE = "[TEST] Read me first";
/** How the office's own line in a step's notes begins (so a copy made from a copy does not say it twice). */
export const OFF_NOTE = "Switched off in this [TEST] copy by AI Office";
const STICKY = "n8n-nodes-base.stickyNote";

/** Email nodes: where the recipient and cc/bcc live. */
const EMAIL_NODES: Record<string, { to: string; ccBcc: string[]; ccBccIn?: string }> = {
  "n8n-nodes-base.gmail": { to: "sendTo", ccBcc: ["ccList", "bccList"], ccBccIn: "options" },
  "n8n-nodes-base.emailSend": { to: "toEmail", ccBcc: ["ccEmail", "bccEmail"] },
};

/**
 * Nodes that message people through channels we can't redirect to an email address. These are the ones known by
 * heart (every operation of theirs counts). Any OTHER app is recognised by what its step does: see `sendsMessage`.
 */
const MESSAGING_NODES = new Set([
  "n8n-nodes-base.slack", "n8n-nodes-base.telegram", "n8n-nodes-base.whatsApp", "n8n-nodes-base.twilio",
  "n8n-nodes-base.discord", "n8n-nodes-base.googleChat", "n8n-nodes-base.mandrill", "n8n-nodes-base.sendGrid",
]);

/** AI model steps only read and answer; they are safe to run with a real login. */
const AI_PREFIX = "@n8n/n8n-nodes-langchain.";
/** Steps that act on the real world even without a login. */
/** The non-"main" connection type a step is plugged into another step with (e.g. "ai_languageModel"), or null. */
function aiConnectionOf(wf: N8nWorkflowInput, name: string): string | null {
  const outs = (wf.connections ?? {})[name] as Record<string, unknown> | undefined;
  return Object.keys(outs ?? {}).find((type) => type !== "main") ?? null;
}

/**
 * Steps that reach outside the workflow without a login of their own: they run ANOTHER workflow (which may email
 * or message real people), or a command on a computer. No test copy can make them safe, so they are switched off
 * in every test copy (found in the review of 2026-11-15: the office's own copies used to leave them on).
 */
const RISKY_WITHOUT_LOGIN = new Set(["n8n-nodes-base.executeWorkflow", "n8n-nodes-base.executeCommand", "n8n-nodes-base.ssh", "n8n-nodes-base.ftp"]);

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

/** n8n's own Data Table step, and its variant as an AI tool. It takes no login: n8n keeps the tables itself. */
const isDataTable = (n: { type: string }) => n.type.startsWith(DATA_TABLE);
/** What a Data Table step can do with the ROWS of one table, as the owner's n8n names them (its own definitions, read 2026-12-08). */
const ROW_OPERATIONS = new Set(["deleteRows", "get", "insert", "rowExists", "rowNotExists", "update", "upsert"]);
/**
 * Does this Data Table step work on the rows of ONE table? Its other kind ("table") makes, renames, empties or
 * deletes a whole table. n8n does not store a setting left at its default: a step without "resource" is a row step
 * and one without "operation" adds a row (seen in the owner's n8n on 2026-12-08: of its 57 Data Table steps, 36
 * store no "resource" and 6 store neither). An operation this list does not know is never taken for a row operation.
 */
const worksOnRows = (n: Node) => {
  const { resource, operation } = n.parameters ?? {};
  return (resource === undefined || resource === "row") && (operation === undefined || ROW_OPERATIONS.has(String(operation)));
};
/** Why a Data Table step that does not work on rows can never run in a test. */
const notRowsWhy = (n: Node) =>
  n.parameters?.resource !== undefined && n.parameters.resource !== "row"
    ? "it works on a whole data table: it could make, rename, empty or delete one"
    : "the office does not know what this kind of data table step does";

/**
 * One of a job's own test tables (lib/handover/setup.ts makes them): the "[TEST]" twin of a table the job uses.
 * `realId`: the job's real table in n8n, when it has one. `names`: the names a step may call the real table by.
 */
export interface TestTableTwin {
  id: string;
  name: string;
  realId: string | null;
  names: string[];
}

/** The twin of the table a Data Table step is fixed to. Null: the step names no table of this job (or a formula picks it). */
function twinOf(n: Node, tables: TestTableTwin[]): TestTableTwin | null {
  const { id, name } = tableChoice(n.parameters);
  // An ID decides: a step that holds the ID of some other table is never given a twin by its name.
  if (id) return tables.find((t) => t.realId === id) ?? null;
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  const hits = tables.filter((t) => t.names.some((x) => x.trim().toLowerCase() === wanted));
  return hits.length === 1 ? hits[0] : null;
}
/** Gmail only sends on these operations; reads are harmless. */
const sendsEmail = (n: Node) =>
  n.type === "n8n-nodes-base.emailSend"
    ? true
    : n.type === "n8n-nodes-base.gmail"
      ? (n.parameters?.resource ?? "message") === "message" && ["send", "sendAndWait"].includes(String(n.parameters?.operation ?? "send"))
      : false;
/** A Gmail reply goes to whoever wrote the original email: the recipient can't be redirected. */
const repliesByEmail = (n: Node) => n.type === "n8n-nodes-base.gmail" && String(n.parameters?.operation ?? "") === "reply";
const SEND_OPERATION = /^(send|post|reply|forward|notify|broadcast|publish|sms|call)/i;
const PEOPLE_RESOURCE = /^(message|sms|mms|email|mail|chat|call|voice|notification|post|tweet|comment|directMessage)/i;
const MAKES_ONE = /^(create|add|send|post|reply)/i;
/**
 * Does this step send something to a person: a message, an email, an SMS, a call, a public post? Told from the kind
 * of step (its resource and its operation), for ANY app, so an app the office has never seen is covered: "send",
 * "post", "reply"..., or making a new "message", "sms", "email", "comment"... A step that only reads is never one.
 * Found in the review of 2026-11-15: an app that was not on the list above counted as an ordinary write, and with
 * the owner's yes to test records it would have sent to whoever the sample data named.
 */
export function sendsMessage(step: { type: string; parameters?: Record<string, unknown> }): boolean {
  if (MESSAGING_NODES.has(step.type)) return true;
  if (step.type.startsWith(AI_PREFIX) || step.type === HTTP || step.type === SHEETS || isTriggerType(step.type) || step.type === MANUAL) return false;
  const operation = String(step.parameters?.operation ?? "");
  const resource = String(step.parameters?.resource ?? "");
  if (READ_OPERATION.test(operation)) return false;
  return SEND_OPERATION.test(operation) || (PEOPLE_RESOURCE.test(resource) && MAKES_ONE.test(operation));
}

/** How the test rules treat a step: where its output goes in a test, told from its type and its operation. */
export function stepRole(step: { type: string; parameters?: Record<string, unknown> }): "trigger" | "sheet" | "email" | "message" | "http_write" | "ai" | "other" {
  const n = step as Node;
  if (isTriggerType(n.type) || n.type === MANUAL) return "trigger";
  if (n.type === SHEETS) return "sheet";
  if ((EMAIL_NODES[n.type] && sendsEmail(n)) || repliesByEmail(n)) return "email";
  if (sendsMessage(n)) return "message";
  if (isWriteHttp(n)) return "http_write";
  if (n.type.startsWith(AI_PREFIX)) return "ai";
  return "other";
}

/** Sheets operations that add a row. */
const appendsRow = (n: Node) => n.type === SHEETS && ["append", "appendOrUpdate"].includes(String(n.parameters?.operation ?? ""));

const FORM = "n8n-nodes-base.formTrigger";
const CHAT = "@n8n/n8n-nodes-langchain.chatTrigger";
const SCHEDULE = "n8n-nodes-base.scheduleTrigger";

/**
 * How the office starts a run by itself, told from the workflow's first step:
 * a web request, a filled-in form, a chat message, nothing at all (Manual,
 * Schedule), or sample data standing in for any other trigger ("app": the
 * trigger is faked, every step after it runs for real).
 */
export type TriggerKind = "webhook" | "form" | "chat" | "manual" | "schedule" | "app";

/** The trigger "Test and fix" starts, for any kind of trigger. Throws only when the workflow has no trigger at all. */
export function autoTrigger(wf: N8nWorkflowInput): { kind: TriggerKind; node: Node } {
  const all = (wf.nodes as Node[]).filter((n) => isTriggerType(n.type) || n.type === MANUAL);
  const on = all.filter((n) => n.disabled !== true);
  const triggers = on.length ? on : all;
  const pick = (type: string) => triggers.find((n) => n.type === type);
  const node = pick(WEBHOOK) ?? pick(FORM) ?? pick(CHAT) ?? pick(MANUAL) ?? pick(SCHEDULE) ?? triggers[0];
  if (!node) throw new TestRunError("This workflow has no trigger step, so nothing can start it. Rebuild the job so Kai adds one.");
  const kind: TriggerKind =
    node.type === WEBHOOK ? "webhook" : node.type === FORM ? "form" : node.type === CHAT ? "chat" : node.type === MANUAL ? "manual" : node.type === SCHEDULE ? "schedule" : "app";
  return { kind, node };
}

/**
 * A step that stops and waits for a person (a further form page, a wait for
 * an answer, "send and wait"): n8n cannot run such a workflow to its end by
 * itself. Returns what waits, in plain English, or null. Told from the kind
 * of step and its operation, for any app.
 */
export function waitsForPerson(wf: N8nWorkflowInput): string | null {
  for (const n of wf.nodes as Node[]) {
    if (n.disabled === true) continue;
    if (n.type === "n8n-nodes-base.form") return `the step "${n.name}" shows a further form page and waits for a person to fill it in`;
    if (n.type === "n8n-nodes-base.wait" && ["webhook", "form"].includes(String(n.parameters?.resume ?? ""))) return `the step "${n.name}" waits for a person or another system to answer`;
    if (String(n.parameters?.operation ?? "") === "sendAndWait") return `the step "${n.name}" sends a message and waits for a person's answer`;
  }
  return null;
}

/** One exact test the owner does by hand in n8n, for what the office could not test by itself. */
export function handTest(workflowName: string, kind: TriggerKind, triggerName: string): string[] {
  const open = `In n8n, open the workflow "${workflowName}"`;
  const start =
    kind === "form" ? `${open} and click "Execute workflow". n8n opens the form's test page: fill it in with made-up details and send it.`
    : kind === "chat" ? `${open}, click "Open chat" at the bottom, and send one message.`
    : kind === "webhook" ? `${open} and click "Execute workflow". Then send one request to the test address shown on the step "${triggerName}".`
    : kind === "app" ? `${open} and click "Execute workflow": n8n now waits. Then make the real thing happen once in the app, whatever the step "${triggerName}" listens for (for example send yourself an email, add a row, post a message).`
    : `${open} and click "Execute workflow".`;
  return [start, 'Then click "Executions" at the top and open the newest run: every step should be green. Click a red step to read its error.'];
}

// ---------- what starts a run, from Rosa's sample data ----------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A Form Trigger's fields, by their labels, from one piece of sample data. */
export function formFields(payload: unknown): Record<string, unknown> {
  const body = webhookRequest(payload).body;
  if (!isObj(body)) return {};
  return isObj(body.formData) && Object.keys(body).length === 1 ? body.formData : body;
}

/** The chat message in one piece of sample data: the text itself, or its "chatInput" (or "message", "text"...). */
export function chatMessage(payload: unknown): string {
  if (typeof payload === "string") return payload;
  const body = webhookRequest(payload).body;
  if (!isObj(body)) return "";
  for (const k of ["chatInput", "message", "text", "input", "question"]) if (typeof body[k] === "string" && (body[k] as string).trim()) return body[k] as string;
  return "";
}

/** What a faked trigger hands on: one item per piece of sample data (a list is several items). */
export function triggerItems(payload: unknown): Array<{ json: Record<string, unknown> }> {
  const list = Array.isArray(payload) ? payload : [payload];
  return list.filter(isObj).map((x) => (isObj(x.json) && Object.keys(x).every((k) => ["json", "binary", "pairedItem"].includes(k)) ? { json: x.json } : { json: x }));
}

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
  /**
   * The source is one of the owner's real workflows (Hana's fixes), not a
   * workflow Kai built. Its steps keep their real credentials, so any step
   * that could change a real system is switched off for the test.
   */
  liveWorkflow?: boolean;
  /**
   * The self-fix loop's copy (the owner's rules of 2026-11-15): steps keep the
   * owner's real saved logins the build carries, and the office starts the
   * runs itself. A step that changes another app's data runs only when the
   * owner allowed clearly fake test records for this job; a message step runs
   * only when it is pointed at the test channel the owner named for this job.
   */
  auto?: {
    allowWrites: boolean; testChannels: TestChannel[];
    /**
     * For a trigger that cannot carry a "clear old rows" note with the test (a form, a chat, a schedule, a faked
     * trigger): the note is written into the copy itself. True for the first test of a pass, false afterwards.
     */
    clearNow?: boolean;
  };
  /**
   * A copy the owner tests by hand (the owner's request of 2026-12-08: the copy arrived with no login on most of its
   * steps). Steps keep the owner's real saved logins the build carries, under exactly the rules of the self-fix
   * loop's copy: a step that changes another app's data runs only when the owner allowed test records for this job,
   * a message step only to the test channel the owner named. The trigger stays Webhook or Manual.
   */
  real?: { allowWrites: boolean; testChannels: TestChannel[] };
  /**
   * The job's own test tables. A Data Table step that works on the rows of one of the job's tables is pointed at
   * that table's twin. Without a twin (and always in a copy of a live workflow) a Data Table step is switched off:
   * a test never reads or writes a real table.
   */
  tables?: TestTableTwin[];
}

/** A message step's destination for tests: for every step of that type, this setting gets this value. */
export interface TestChannel {
  nodeType: string;
  /** The setting that says where the message goes ("channelId"). */
  param: string;
  value: unknown;
  /** The channel's name, for the owner. */
  label: string;
}

/** Operations that only read. Anything else on a step with a real login may change the other app's data. */
const READ_OPERATION = /^(get|search|read|list|lookup|find|query|count|download|info|history|exists|fetch|select|retrieve)/i;
/** Does this step only read from its app? Told from its operation's name, for any app. */
export function readsOnly(n: { parameters?: Record<string, unknown> }): boolean {
  return READ_OPERATION.test(String(n.parameters?.operation ?? ""));
}

/** What Rosa writes inside every ID of a new thing in her sample data ("test-{{RUN}}-001"). */
export const RUN_MARK = "{{RUN}}";

/** A short value nobody has used before, for one pass through the tests. */
export function freshRunTag(now: number = Date.now(), random: number = Math.random()): string {
  return `${now.toString(36)}${Math.floor(random * 46_656).toString(36).padStart(3, "0")}`;
}

/**
 * Puts a fresh value where Rosa wrote {{RUN}}, so every pass through the
 * tests uses IDs the real place has never seen (the owner's rule,
 * 2026-11-15). All payloads of one pass get the same value, so a test that
 * cancels a booking finds the booking an earlier test of that pass made.
 */
export function withFreshIds<T>(payload: T, tag: string): T {
  const fill = (v: unknown): unknown =>
    typeof v === "string" ? v.split(RUN_MARK).join(tag)
    : Array.isArray(v) ? v.map(fill)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
    : v;
  return fill(payload) as T;
}

const PERSON_OR_COMPANY = new Set(["name", "fullname", "firstname", "lastname", "customername", "clientname", "contactname", "patientname", "company", "companyname"]);
/** A "name" under one of these is the name of a thing the workflow may compare (an event type, a status), not of a person. */
const NOT_A_PERSON = /event|type|trigger|product|plan|tag|label|status|category|workflow|field|question/i;

/**
 * Marks sample data as a test: the name of the person or company starts with
 * "[TEST] ", so a record a test writes into a real place is plain to see.
 * Only fields that name a person or a company are touched; emails, phones,
 * IDs and anything the workflow may compare stay exactly as Rosa wrote them.
 */
export function markTestPayload<T>(payload: T): T {
  const mark = (v: unknown, key: string, parent: string): unknown => {
    if (Array.isArray(v)) return v.map((x) => mark(x, key, parent));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mark(x, k, key)]));
    const plain = key.toLowerCase().replace(/[_\s-]/g, "");
    if (typeof v === "string" && v.trim() && !v.startsWith("[TEST]") && PERSON_OR_COMPANY.has(plain) && !(plain === "name" && NOT_A_PERSON.test(parent))) return `[TEST] ${v}`;
    return v;
  };
  return mark(payload, "", "") as T;
}

export interface TestCopy {
  workflow: N8nWorkflowInput;
  trigger: "webhook" | "manual";
  /** How the office starts a run of this copy by itself (the self-fix loop's copy; any kind of trigger). */
  start: TriggerKind;
  /** Path of the test webhook (webhook trigger only). */
  webhookPath: string | null;
  httpMethod: string;
  /** What was changed, in plain English. */
  changes: string[];
  /** Things the owner still has to do by hand in n8n (empty = nothing). */
  todo: string[];
  /** Steps switched off because they could reach real people or change real data. They must stay off. */
  switchedOff: string[];
}

/** Builds the safe "[TEST]" copy. Pure. */
export function makeTestCopy(wf: N8nWorkflowInput, ownerEmail: string, uniqueId: string, opts: TestCopyOptions = {}): TestCopy {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ownerEmail)) throw new TestRunError("OWNER_TEST_EMAIL in .env is not a valid email address.");
  if (opts.sheet && !/^[A-Za-z0-9_-]{20,}$/.test(opts.sheet.id)) throw new TestRunError("TEST_SHEET_ID in .env doesn't look like a Google Sheet ID (the long code in the sheet's address).");
  const copy = structuredClone(wf) as N8nWorkflowInput;
  // The source may itself be a [TEST] copy (Hana fixing one): take out the helper nodes it already has,
  // so they are added once, not twice (n8n refuses a workflow with two nodes of the same id or name).
  removeSetupNodes(copy);
  // The self-fix loop's copy starts from any kind of trigger; a copy tested by hand only from a Webhook or Manual one.
  const found = opts.auto ? autoTrigger(copy) : testTrigger(copy);
  const trigger = found.node;
  const start: TriggerKind = found.kind;
  const kind: "webhook" | "manual" = start === "webhook" ? "webhook" : "manual";
  /** Kinds of start that cannot carry the "clear old rows" note themselves. */
  const clearNow = opts.auto && start !== "webhook" && start !== "manual" ? opts.auto.clearNow === true : undefined;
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

  const switchedOff: string[] = [];
  /** Why each step is off, for the note at the top of the copy. */
  const offWhy: Array<{ step: string; why: string }> = [];
  /** What the copy does differently from the real workflow, for that note. */
  const noted = new Set<string>();
  /** Switches a step off and writes the reason on the step itself, where the owner sees it in n8n. */
  const switchOff = (n: Node, why: string) => {
    n.disabled = true;
    switchedOff.push(n.name);
    offWhy.push({ step: n.name, why });
    const mine = `${OFF_NOTE}: ${why}. Your real workflow is not changed.`;
    const others = typeof n.notes === "string" ? n.notes.split("\n").filter((line) => !line.startsWith(OFF_NOTE)).join("\n").trim() : "";
    n.notes = others ? `${mine}\n${others}` : mine;
    n.notesInFlow = true;
  };
  /** The copies that keep the owner's real logins: the self-fix loop's, and the one tested by hand. Same rules for both. */
  const real = opts.auto ?? opts.real;
  for (const n of copy.nodes as Node[]) {
    const own = n.credentials;
    const placeholderTypes = Object.keys(own ?? {});
    delete n.credentials;
    n.parameters ??= {};
    const keepsOwn = opts.liveWorkflow === true && placeholderTypes.length > 0 && n !== trigger;
    // A login the build carries is kept when it is one of the owner's real saved logins.
    const realOwn = real
      ? Object.fromEntries(Object.entries(own ?? {}).filter(([type, c]) => (opts.credentials ?? []).some((k) => k.id === c.id && k.type === type)))
      : {};
    const hasReal = Object.keys(realOwn).length > 0 && n !== trigger;

    // Existing credentials, matched by node type and credential name.
    const { rule, cred, mismatch } = keepsOwn || hasReal ? { rule: null, cred: null, mismatch: false } : findCredential(n.type, placeholderTypes);
    if (keepsOwn) {
      n.credentials = own; // a real workflow already has the owner's real credentials
    } else if (hasReal) {
      n.credentials = realOwn;
    } else if (cred && rule) {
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
    if (n === trigger && start === "form") {
      // Its own address, so the copy can never answer at the real form's address.
      const o = n.parameters.options as Record<string, unknown> | undefined;
      if (o && typeof o.path === "string") o.path = `ai-office-test-${uniqueId}`;
      if ((n.parameters.authentication ?? "none") !== "none") {
        n.parameters.authentication = "none";
        changes.push(`"${n.name}": the form's sign-in switched off for the test (the office fills the form in itself).`);
      }
      continue;
    }
    if (n === trigger && start === "app") {
      changes.push(`"${n.name}": sample data stands in for this trigger in the test. Every step after it runs for real.`);
      continue;
    }
    if (n !== trigger && (isTriggerType(n.type) || n.type === MANUAL)) {
      switchOff(n, "it is another way to start this workflow, and a test starts it in one way only");
      changes.push(`"${n.name}": extra trigger switched off for the test.`);
      continue;
    }
    // Another workflow, or a command on a computer: off in every test copy, the office's own included.
    if (RISKY_WITHOUT_LOGIN.has(n.type)) {
      switchOff(n, "it runs another workflow or a command, which a test cannot make safe");
      changes.push(`"${n.name}": switched off for the test (it runs another workflow or a command, which a test cannot make safe).`);
      continue;
    }
    // n8n's own data tables (the owner's rule of 2026-12-08): a test never touches a real table. A step that works on
    // the rows of one of the job's tables is pointed at that table's "[TEST]" twin; every other Data Table step is off.
    if (isDataTable(n)) {
      const twin = opts.liveWorkflow || !worksOnRows(n) ? null : twinOf(n, opts.tables ?? []);
      if (twin) {
        n.parameters.dataTableId = { __rl: true, mode: "list", value: twin.id, cachedResultName: twin.name };
        noted.add("Data Table steps use this job's own test tables (their names start with [TEST]), never a real table.");
        changes.push(`"${n.name}": uses the test table "${twin.name}" for the test, not the real table.`);
      } else {
        const why = !worksOnRows(n)
          ? notRowsWhy(n)
          : opts.liveWorkflow
            ? "it uses one of your real data tables, and a test never touches a real table"
            : "the office has no [TEST] table for the data table it uses, and a test never touches a real table";
        switchOff(n, why);
        changes.push(`"${n.name}": switched off for the test (${why}).`);
      }
      continue;
    }
    if (n.type === SHEETS) {
      if (opts.sheet) {
        // Only the document and tab change. Column mappings, "column to match on" and values stay as Kai built them.
        n.parameters.documentId = { __rl: true, mode: "id", value: opts.sheet.id };
        n.parameters.sheetName = { __rl: true, mode: "name", value: opts.sheet.tab };
        noted.add(`Google Sheets steps use your test sheet (the tab "${opts.sheet.tab}"), never the real spreadsheet.`);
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
      noted.add("Every email goes to your own address; cc and bcc are removed.");
      changes.push(`"${n.name}": recipient replaced with your own email; cc/bcc removed.`);
      continue;
    }
    if (sendsMessage(n) || isWriteHttp(n) || repliesByEmail(n)) {
      // The owner named a test channel for this job: the step runs, pointed at that channel only.
      const channel = hasReal && sendsMessage(n) ? real?.testChannels.find((c) => c.nodeType === n.type) : undefined;
      if (channel) {
        n.parameters[channel.param] = structuredClone(channel.value);
        noted.add("Message steps that are on send to the test channel you named for this job, never to the real one.");
        changes.push(`"${n.name}": sends to your test channel "${channel.label}" for the test, not to the real one.`);
        continue;
      }
      switchOff(n, "it could message real people or change another system");
      changes.push(`"${n.name}": switched off for the test (it could message real people or change another system).`);
      continue;
    }
    // A copy that keeps real logins: a step with a real login that changes the other app's data runs only when the owner
    // allowed clearly fake test records for this job. Steps that only read, and AI steps, run.
    if (real && hasReal && !n.type.startsWith(AI_PREFIX) && !readsOnly(n)) {
      if (real.allowWrites) {
        noted.add("Steps that write into another app run for real, with test data only (marked [TEST]): you allowed that for this job.");
        changes.push(`"${n.name}": runs for real in the test and writes into the real place (test data only, marked [TEST]).`);
      } else {
        switchOff(n, "it would change real data, and test records were not allowed for this job");
        changes.push(`"${n.name}": switched off for the test (it would change real data, and test records were not allowed for this job).`);
      }
      continue;
    }
    // A real workflow's other steps would act on real systems with real logins.
    // The chat model of an AI step is the one exception: it only answers. Its memory, tools and
    // stores are plugged in through other connection types and could read or write real data.
    const aiPart = keepsOwn && n.type.startsWith(AI_PREFIX) ? aiConnectionOf(copy, n.name) : null;
    const safeAi = keepsOwn && n.type.startsWith(AI_PREFIX) && (aiPart === null || aiPart === "ai_languageModel");
    if (opts.liveWorkflow && keepsOwn && !safeAi) {
      const why = aiPart && n.type.startsWith(AI_PREFIX) ? "it is an AI step's memory, tool or data store, and uses a real login" : "it uses a real login and could change real data";
      switchOff(n, why);
      changes.push(`"${n.name}": switched off for the test (${why}).`);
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
    const usable = columns.length > 0 && columns.every((c) => !c.includes("{{") && !c.includes("}}"));
    if (!sheetCred) {
      todo.push(`Create a tab named "${opts.sheet.tab}" in the test sheet and add this header row yourself (no Google Sheets credential to do it with): ${columns.join(", ") || "the columns the workflow uses"}.`);
    } else {
      addSheetSetup(copy, trigger, kind, opts.sheet, usable ? columns : [], sheetCred, clearNow);
      changes.push(`This job has its own tab in the test sheet: "${opts.sheet.tab}". Helper nodes ("${SETUP_PREFIX} …") create it if it is missing.`);
      if (usable) {
        changes.push(`The helpers write this header row into the tab when it is empty${kind === "webhook" ? ", or wrong at the start of a happy-path run" : ""}: ${columns.join(", ")}.`);
        if (kind === "webhook") changes.push("Before a happy-path run the helpers clear old test rows and keep the header.");
        else if (clearNow !== undefined) changes.push("At the start of each pass through the tests the helpers clear old test rows and keep the header.");
      } else {
        todo.push(`Add the header row to the tab "${opts.sheet.tab}" yourself: the app can't tell which columns this workflow expects.`);
      }
    }
  }

  addTestNote(copy, wf.name, offWhy, [...noted]);

  copy.name = `[TEST] ${wf.name}`;
  // Keep test executions so the result can be read back. No error workflow in tests.
  const { errorWorkflow: _drop, ...rest } = (copy.settings ?? {}) as Record<string, unknown>;
  copy.settings = {
    ...rest, executionOrder: "v1", saveManualExecutions: true, saveDataSuccessExecution: "all", saveDataErrorExecution: "all",
    // Lets the office start a run of this copy itself (n8n's MCP access), instead of the owner clicking "Execute workflow".
    ...(opts.auto ? { availableInMCP: true } : {}),
  };
  return { workflow: copy, trigger: kind, start, webhookPath, httpMethod, changes, todo, switchedOff };
}

/**
 * The note at the top of a test copy: what the copy is, every step that is switched off in it with the reason, and
 * what else differs from the real workflow. A sticky note: it has no connections and never runs.
 */
function addTestNote(copy: N8nWorkflowInput, original: string, off: Array<{ step: string; why: string }>, differs: string[]): void {
  const nodes = copy.nodes as Node[];
  const shown = off.slice(0, 30);
  const lines = [
    "## [TEST] copy: this is not your real workflow",
    `AI Office made this copy of "${original}" to test it safely. It is switched off, and the office never switches a workflow on.`,
    "",
    ...(off.length
      ? [
          `**${off.length === 1 ? "1 step is" : `${off.length} steps are`} switched off in this copy**, so that a test cannot reach real people or change real data. The reason is also written under each of them:`,
          ...shown.map((o) => `- "${o.step}": ${o.why}.`),
          ...(off.length > shown.length ? [`- ... and ${off.length - shown.length} more.`] : []),
          "",
        ]
      : ["No step is switched off in this copy.", ""]),
    ...(differs.length ? ["**Also different from the real workflow:**", ...differs.map((d) => `- ${d}`), ""] : []),
    "Your real workflow is not changed by any of this.",
  ];
  const height = Math.min(1000, 200 + 26 * lines.length);
  const left = Math.min(...nodes.map((n) => n.position?.[0] ?? 0));
  const top = Math.min(...nodes.map((n) => n.position?.[1] ?? 0));
  nodes.push({ id: "test-note", name: TEST_NOTE, type: STICKY, typeVersion: 1, position: [left, top - height - 80], parameters: { content: lines.join("\n"), width: 640, height } });
}

/** Removes every "[TEST setup] ..." helper node, the note at the top of an earlier copy, and every connection from or to one. */
function removeSetupNodes(wf: N8nWorkflowInput): void {
  const isSetup = (name: unknown) => String(name ?? "").startsWith(SETUP_PREFIX) || name === TEST_NOTE;
  if (!(wf.nodes as Node[]).some((n) => isSetup(n.name))) return;
  wf.nodes = (wf.nodes as Node[]).filter((n) => !isSetup(n.name));
  const conns = (wf.connections ?? {}) as Record<string, Record<string, Array<Array<{ node?: string }> | null>>>;
  for (const from of Object.keys(conns)) {
    if (isSetup(from)) {
      delete conns[from];
      continue;
    }
    for (const type of Object.keys(conns[from] ?? {})) {
      conns[from][type] = (conns[from][type] ?? []).map((branch) => (branch ? branch.filter((t) => !isSetup(t?.node)) : branch));
    }
  }
}

/** Names of the helper nodes (also used when judging a run). */
export const SETUP = {
  createTab: `${SETUP_PREFIX} Create test tab`,
  readHeader: `${SETUP_PREFIX} Read header row`,
  headerCorrect: `${SETUP_PREFIX} Header correct?`,
  clearAsked: `${SETUP_PREFIX} Clear old rows?`,
  clearRows: `${SETUP_PREFIX} Clear old rows`,
  resetAsked: `${SETUP_PREFIX} Reset tab?`,
  clearTab: `${SETUP_PREFIX} Clear whole tab`,
  headerColumns: `${SETUP_PREFIX} Header columns`,
  writeHeader: `${SETUP_PREFIX} Write header row`,
} as const;

/**
 * Adds the housekeeping branch, built only from Google Sheets, IF and Set
 * nodes (n8n blocks Google credentials inside HTTP Request nodes):
 *
 *   trigger → Create test tab → Read header row → Header correct?
 *     yes → Clear old rows? ─yes→ Clear old rows (header kept)
 *     no  → Reset tab?      ─yes→ Clear whole tab → Header columns → Write header row
 *
 * "Clear old rows?" is yes when the app asked for it (happy-path run).
 * "Reset tab?" is yes when row 1 is empty, or when the header is wrong and
 * the app asked for a clean start. A wrong header on any other run is left
 * alone and reported as a header mismatch.
 *
 * The branch hangs off the trigger and sits above every other node: with
 * execution order v1, n8n finishes the topmost branch first, so the tab is
 * ready before the workflow's own Sheets nodes run. The workflow's own data
 * path is untouched. Every Sheets helper continues on error.
 */
function addSheetSetup(copy: N8nWorkflowInput, trigger: Node, kind: "webhook" | "manual", sheet: TestSheet, columns: string[], cred: N8nCredential, clearNow?: boolean): void {
  const nodes = copy.nodes as Node[];
  const [tx, ty] = trigger.position ?? [0, 0];
  const top = Math.min(ty, ...nodes.map((n) => n.position?.[1] ?? 0)) - 480;
  const credentials = { [SHEETS_CRED]: { id: cred.id, name: cred.name } };
  const doc = { __rl: true, mode: "id", value: sheet.id };
  const onTab = { resource: "sheet", authentication: "oAuth2", documentId: doc, sheetName: { __rl: true, mode: "name", value: sheet.tab } };
  const isTrue = (id: string, expression: string) => ({
    conditions: {
      options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
      conditions: [{ id, leftValue: expression, rightValue: "", operator: { type: "boolean", operation: "true", singleValue: true } }],
      combinator: "and",
    },
    options: {},
  });
  const sheetsNode = (id: string, name: string, x: number, y: number, parameters: Record<string, unknown>, extra: Record<string, unknown> = {}): Node => ({
    id, name, type: SHEETS, typeVersion: 4.7, position: [tx + x, top + y], credentials, parameters, onError: "continueRegularOutput", alwaysOutputData: true, ...extra,
  });
  const ifNode = (id: string, name: string, x: number, y: number, expression: string): Node => ({
    id, name, type: "n8n-nodes-base.if", typeVersion: 2.4, position: [tx + x, top + y], parameters: isTrue(id, expression),
  });
  const to = (name: string) => [{ node: name, type: "main", index: 0 }];
  const conns = copy.connections as Record<string, { main?: Array<Array<{ node: string; type: string; index: number }>> }>;

  // The app adds ?aiOfficeClear=1 to the test call for a happy-path run only.
  // A trigger that cannot carry that note has it written into the copy (`clearNow`): the office updates the copy for the first test of a pass.
  const asked = kind === "webhook" ? `$(${JSON.stringify(trigger.name)}).first().json.query?.${CLEAR_PARAM} === '1'` : clearNow === true ? "true" : "false";
  const headerKeys = "Object.keys($json).filter((k) => k !== 'row_number')";
  const SEP = "|~|";
  // "Read header row" returns every row in the tab; the steps after it must still run only once.
  const once = { executeOnce: true };

  nodes.push(sheetsNode("test-setup-create", SETUP.createTab, 220, 0, { resource: "sheet", operation: "create", authentication: "oAuth2", documentId: doc, title: sheet.tab, options: {} }, { executeOnce: true }));

  if (columns.length === 0) {
    // Columns unknown: only make sure the tab exists and clear old rows when asked.
    if (kind === "webhook" || clearNow !== undefined) {
      nodes.push(
        ifNode("test-setup-clear-q", SETUP.clearAsked, 440, 0, `={{ ${asked} }}`),
        sheetsNode("test-setup-clear", SETUP.clearRows, 660, 0, { ...onTab, operation: "clear", clear: "wholeSheet", keepFirstRow: true }, once),
      );
      conns[SETUP.createTab] = { main: [to(SETUP.clearAsked)] };
      conns[SETUP.clearAsked] = { main: [to(SETUP.clearRows), []] };
    }
  } else {
    nodes.push(
      // Row 1 read as data: its keys are the tab's real column names; nothing comes back when row 1 is empty.
      sheetsNode("test-setup-read", SETUP.readHeader, 440, 0, { ...onTab, operation: "read", options: { dataLocationOnSheet: { values: { rangeDefinition: "specifyRange", headerRow: 1, firstDataRow: 1 } } } }, { executeOnce: true }),
      ifNode("test-setup-correct-q", SETUP.headerCorrect, 660, 0, `={{ ${headerKeys}.join('${SEP}') === ${JSON.stringify(columns.join(SEP))} }}`),
      ifNode("test-setup-clear-q", SETUP.clearAsked, 880, -100, `={{ ${asked} }}`),
      sheetsNode("test-setup-clear", SETUP.clearRows, 1100, -100, { ...onTab, operation: "clear", clear: "wholeSheet", keepFirstRow: true }, once),
      ifNode("test-setup-reset-q", SETUP.resetAsked, 880, 100, `={{ ${headerKeys}.length === 0 || ${asked} }}`),
      sheetsNode("test-setup-clear-tab", SETUP.clearTab, 1100, 100, { ...onTab, operation: "clear", clear: "wholeSheet", keepFirstRow: false }, once),
      {
        id: "test-setup-cols", name: SETUP.headerColumns, type: "n8n-nodes-base.set", typeVersion: 3.4, position: [tx + 1320, top + 100],
        // One item whose keys are the column names (blank values).
        parameters: { mode: "raw", jsonOutput: JSON.stringify(Object.fromEntries(columns.map((c) => [c, ""]))), options: {} },
        executeOnce: true,
      },
      // On an empty tab, appending with automatic mapping writes the item's keys as the header row.
      sheetsNode("test-setup-write", SETUP.writeHeader, 1540, 100, { ...onTab, operation: "append", columns: { mappingMode: "autoMapInputData", value: {}, matchingColumns: [], schema: [] }, options: { handlingExtraData: "insertInNewColumn" } }, { alwaysOutputData: false, ...once }),
    );
    conns[SETUP.createTab] = { main: [to(SETUP.readHeader)] };
    conns[SETUP.readHeader] = { main: [to(SETUP.headerCorrect)] };
    conns[SETUP.headerCorrect] = { main: [to(SETUP.clearAsked), to(SETUP.resetAsked)] };
    conns[SETUP.clearAsked] = { main: [to(SETUP.clearRows), []] };
    conns[SETUP.resetAsked] = { main: [to(SETUP.clearTab), []] };
    conns[SETUP.clearTab] = { main: [to(SETUP.headerColumns)] };
    conns[SETUP.headerColumns] = { main: [to(SETUP.writeHeader)] };
  }

  const out = ((conns[trigger.name] ??= {}).main ??= [[]]);
  (out[0] ??= []).unshift({ node: SETUP.createTab, type: "main", index: 0 });
}

/**
 * Re-checks the workflow as it is in n8n right now (the owner may have edited
 * it): refuses to test if anything could reach someone other than the owner,
 * or touch a spreadsheet other than the test sheet.
 */
export function unsafeNodes(
  live: N8nWorkflowInput,
  ownerEmail: string,
  opts: {
    sheet?: TestSheet; mustStayOff?: string[]; testChannels?: TestChannel[];
    /** The IDs of this job's own test tables. A Data Table step may only be on when it points at one of them; without the list, never. */
    testTables?: string[];
  } = {},
): string[] {
  const problems: string[] = [];
  for (const name of opts.mustStayOff ?? []) {
    const n = (live.nodes as Node[]).find((x) => x.name === name);
    if (n && n.disabled !== true) problems.push(`"${name}" was switched off for safety but is switched on again.`);
  }
  for (const n of live.nodes as Node[]) {
    if (n.disabled === true) continue;
    const email = EMAIL_NODES[n.type];
    if (email && sendsEmail(n)) {
      const to = String(n.parameters?.[email.to] ?? "").trim();
      const holder = (email.ccBccIn ? n.parameters?.[email.ccBccIn] : n.parameters) as Record<string, unknown> | undefined;
      const extra = email.ccBcc.filter((k) => String(holder?.[k] ?? "").trim() !== "");
      if (to.toLowerCase() !== ownerEmail.toLowerCase()) problems.push(`"${n.name}" would email "${to || "(empty)"}", not your own address.`);
      if (extra.length) problems.push(`"${n.name}" has cc/bcc recipients.`);
    } else if (RISKY_WITHOUT_LOGIN.has(n.type)) {
      problems.push(`"${n.name}" (it runs another workflow or a command) is switched on.`);
    } else if (isDataTable(n)) {
      // A test never touches a real data table: the step must work on rows, of one of this job's own test tables, named by its ID.
      const { id } = tableChoice(n.parameters);
      if (!worksOnRows(n)) problems.push(`"${n.name}" (data table step) is switched on, and ${notRowsWhy(n)}.`);
      else if (!id || !(opts.testTables ?? []).includes(id)) problems.push(`"${n.name}" (data table step) is switched on, and it does not use one of the office's own [TEST] tables.`);
    } else if (sendsMessage(n) || repliesByEmail(n)) {
      // A message step may only be on when it points at the test channel the owner named for this job.
      const channel = repliesByEmail(n) ? undefined : (opts.testChannels ?? []).find((c) => c.nodeType === n.type);
      if (!channel) problems.push(`"${n.name}" (messaging node) is switched on.`);
      else if (JSON.stringify(n.parameters?.[channel.param]) !== JSON.stringify(channel.value)) problems.push(`"${n.name}" (messaging node) does not point at your test channel "${channel.label}".`);
    }
    else if (isWriteHttp(n)) problems.push(`"${n.name}" (HTTP ${String(n.parameters?.method)}) is switched on.`);
    else if (n.type === SHEETS && opts.sheet) {
      const doc = n.parameters?.documentId as { value?: unknown } | string | undefined;
      const id = typeof doc === "string" ? doc : String(doc?.value ?? "");
      if (id !== opts.sheet.id) problems.push(`"${n.name}" points at a spreadsheet that is not your test sheet.`);
      else if (n.parameters?.operation !== "create") {
        const tab = n.parameters?.sheetName as { value?: unknown } | string | undefined;
        const name = typeof tab === "string" ? tab : String(tab?.value ?? "");
        if (name !== opts.sheet.tab) problems.push(`"${n.name}" points at the tab "${name}", not this job's test tab "${opts.sheet.tab}".`);
      } else if (String(n.parameters?.title ?? "") !== opts.sheet.tab) {
        problems.push(`"${n.name}" would create a tab that is not this job's test tab.`);
      }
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
  /** The header the workflow's Sheets nodes expect, and the tab it is checked against (when a test sheet is set). */
  sheetColumns?: string[];
  sheetTab?: string;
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
  sheet?: TestSheet,
): TestExpectations {
  const mine = testCases.filter((t) => t.payloadFile === test);
  const happyCase = mine.find((t) => t.kind === "happy_path");
  const happyPath = !!happyCase || (mine.length === 0 && /happy/i.test(test));
  const header = sheet ? { sheetColumns: expectedSheetColumns(original), sheetTab: sheet.tab } : {};
  if (!happyPath) return { happyPath, mustRun: [], rowNodes: [], rowValues: [], ...header };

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
    ...header,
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
    // "Create test tab" fails on every run after the first (the tab exists): that is expected.
    .filter(([name]) => name !== SETUP.createTab)
    .map(([name, runs]) => ({ name, error: runs.find((r) => r.error)?.error ?? continuedError(runs) }))
    .filter((x) => x.error);
  // A node that failed but continued (onError) still counts as a failure of the test.
  const nodeError = errors.find((x) => !x.name.startsWith(SETUP_PREFIX));
  const setupError = errors.find((x) => x.name.startsWith(SETUP_PREFIX));
  const setupNote = setupError
    ? ` Note: the test-sheet helper "${setupError.name}" failed (${setupError.error?.message ?? "error"}). Check the job's tab in the test sheet yourself.`
    : "";
  const base = { test, executionId: ex.id ?? null, nodesRun, at: now };
  const last = result?.lastNodeExecuted && !result.lastNodeExecuted.startsWith(SETUP_PREFIX) ? result.lastNodeExecuted : nodesRun.at(-1);

  if (ex.status === "running" || ex.status === "new" || ex.status === "waiting") {
    return { ...base, status: "not_run", message: `The run has not finished yet (status: ${ex.status}). Check again in a moment.`, failedNode: null };
  }

  // Test sheet header mismatch: say exactly that, with both column lists, instead of a generic failure.
  const firstJson = (node: string) => (runData[node] ?? []).flatMap((run) => (run.data?.main ?? []).flatMap((branch) => branch ?? []))[0]?.json;
  if (expect?.sheetColumns?.length) {
    const read = firstJson(SETUP.readHeader);
    const readFailed = !!read && Object.keys(read).length === 1 && typeof read.error === "string";
    const actual = read && !readFailed ? Object.keys(read).filter((k) => k !== "row_number") : null;
    const headerRewritten = !!runData[SETUP.writeHeader] && !errors.some((e) => e.name === SETUP.writeHeader || e.name === SETUP.clearTab);
    const wrong = actual !== null && actual.length > 0 && actual.join("|~|") !== expect.sheetColumns.join("|~|");
    const n8nSaysSo = /column names were updated/i.test(`${result?.error?.message ?? ""} ${nodeError?.error?.message ?? ""}`);
    if ((wrong && !headerRewritten) || n8nSaysSo) {
      const failedNode = result?.error?.node?.name ?? nodeError?.name ?? null;
      return {
        ...base, status: "fail", failedNode,
        message:
          `Test sheet header mismatch${expect.sheetTab ? ` in the tab "${expect.sheetTab}"` : ""}. ` +
          `Expected columns: ${expect.sheetColumns.join(", ")}. ` +
          `Actual columns: ${actual === null ? "could not be read" : actual.length ? actual.join(", ") : "(row 1 is empty)"}. ` +
          `Run the happy-path test to reset the tab, or correct row 1 yourself.${failedNode ? ` (Stopped at "${failedNode}".)` : ""}`,
      };
    }
  }
  if (ex.status !== "success" || nodeError) {
    const failedNode = result?.error?.node?.name ?? nodeError?.name ?? result?.lastNodeExecuted ?? null;
    const why = result?.error?.message ?? nodeError?.error?.message ?? `Execution status: ${ex.status ?? "unknown"}`;
    const hint = result?.error?.description ?? nodeError?.error?.description;
    return { ...base, status: "fail", message: `${failedNode ? `Failed at "${failedNode}": ` : ""}${why}${hint ? ` (${hint})` : ""}${setupNote}`, failedNode };
  }

  // No errors. For the happy path that is not enough: check what actually happened.
  // Every kind of output counts: a chat model plugged into an AI step answers on "ai_languageModel", not on "main".
  const outputs = (node: string) =>
    (runData[node] ?? []).flatMap((run) =>
      Object.values((run.data ?? {}) as Record<string, Array<Array<{ json?: Record<string, unknown> }> | null> | undefined>).flatMap((branches) =>
        (branches ?? []).flatMap((branch) => (branch ?? []).map((item) => item?.json ?? {})),
      ),
    );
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

/** What to say when the test webhook ran out of time and no finished run was found afterwards. `button` is the caller's own test button. */
export function slowWebhookMessage(button: string): string {
  return (
    "n8n took longer than 30 seconds to answer the test, and the run had not finished when I looked. " +
    "That usually means a slow step (an AI model, for example), not a connection problem. " +
    'Open the [TEST] workflow in n8n and look under "Executions" to see how the run ended. ' +
    `To test again: click "Execute workflow" in n8n, then press ${button}.`
  );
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
): Promise<{ ok: true } | { ok: false; message: string; /** n8n was reached but did not answer in time: the run may still be going */ timedOut?: boolean }> {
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
  } catch (e) {
    // Out of time is not "unreachable": a webhook that answers when its last step is done can simply be slow.
    if ((e as { name?: string } | null)?.name === "TimeoutError") {
      return { ok: false, timedOut: true, message: "n8n took longer than 30 seconds to answer the test. That usually means a slow step (an AI model, for example), not a connection problem." };
    }
    return { ok: false, message: "Could not reach the test webhook on your n8n. Check your internet connection." };
  }
  if (res.status === 404) {
    return { ok: false, message: 'n8n isn\'t listening. Open the [TEST] workflow in n8n, click "Execute workflow" (it then waits for the test event), and press Send again within about 2 minutes.' };
  }
  // Any other status means the webhook received the payload; the execution result decides pass/fail.
  return { ok: true };
}
