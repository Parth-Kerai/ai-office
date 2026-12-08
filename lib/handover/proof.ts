import { isLive, type N8nCredential, type N8nDataTable } from "../n8n-client";
import type { Brief } from "../schemas/maya";
import type { Architecture, Build, Requirements } from "../schemas/team";
import { OFF_NOTE, TEST_NOTE, unsafeNodes } from "../test-run";
import { GENERATED_SECRET_STANDIN } from "./check";
import { DATA_TABLE, TEST_TABLE_PREFIX, tableChoice, testTableIds, type JobTable, type TestTableEntry } from "./tables";

/**
 * The proof of the "autofill" work (the owner's request of 2026-12-08, point
 * 8: "Prove it with one small test build"). Two pure parts, used by
 * `npm run proof:autofill` (scripts/proof-autofill.ts):
 *
 *  - `proofJob`: a small made-up job, written so that it needs everything the
 *    request is about: one of n8n's own data tables with capitals in its
 *    column names, a step that takes a saved login, two entry points, and a
 *    secret the caller sends in the address. Nothing in it is real: no real
 *    client, no real person, no real address.
 *  - `judgeCopy`: what a [TEST] copy must look like once it is in n8n, read
 *    from the copy exactly as n8n gave it back. It decides nothing about the
 *    office: it only says, line by line, what is there.
 *
 * Nothing here talks to n8n or to an AI.
 */

export const PROOF_CLIENT = "Autofill Proof Cafe";
export const PROOF_TITLE = "Autofill proof: web orders into a data table";
/** The table the made-up job keeps its orders in. A later run takes "... 2", "... 3" when the name is taken. */
export const PROOF_TABLE = "Autofill proof orders";
/** Capitals on purpose: the office must make the columns exactly as declared. */
export const PROOF_COLUMNS = [
  { name: "OrderId", type: "string" },
  { name: "CustomerName", type: "string" },
  { name: "Total", type: "number" },
  { name: "PaidOnline", type: "boolean" },
] as const;
/** A made-up address (the ".example" ending can never belong to anyone). In a test copy every email goes to the owner instead. */
export const PROOF_EMAIL = "orders@autofill-proof.example";

/** The first free name for the proof's table: neither it nor its "[TEST]" twin exists yet. Null when all ten are taken. */
export function freeProofTable(existing: string[]): string | null {
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
  const names = [PROOF_TABLE, ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `${PROOF_TABLE} ${n}`)];
  return names.find((n) => !taken.has(n.toLowerCase()) && !taken.has(`${TEST_TABLE_PREFIX}${n}`.toLowerCase())) ?? null;
}

/** The made-up job's documents, as Maya, Arjun and Lena would hand them to Kai. */
export function proofJob(table: string = PROOF_TABLE): { brief: Brief; requirements: Requirements; architecture: Architecture } {
  const columns = PROOF_COLUMNS.map((c) => `${c.name} (${c.type === "string" ? "text" : c.type === "boolean" ? "true or false" : c.type})`).join(", ");
  const brief: Brief = {
    clientName: PROOF_CLIENT,
    jobTitle: PROOF_TITLE,
    businessType: "A small cafe that takes orders on its website. A made-up business, used only to try the office out.",
    problem:
      "Orders from the cafe's website arrive as emails and staff type them into a list by hand. Orders get lost at busy times, and the website cannot tell a customer whether an order arrived.",
    currentProcess: ["The website emails each order to the shop", "Staff type the order into a list", "Staff answer customers who ask whether their order arrived"],
    desiredOutcome:
      `Every order the website sends is saved as a row in one of n8n's own data tables, named "${table}", the shop gets an email about it, and the website can ask for the status of one order.`,
    trigger: "The website calls a webhook when an order is placed (POST). A second webhook answers a status question about one order (GET).",
    apps: [
      { name: "Website order form", purpose: "Calls the two webhooks", clientHasAccount: "yes" },
      { name: "n8n data table", purpose: `Keeps the orders: the data table "${table}"`, clientHasAccount: "yes" },
      { name: "Gmail", purpose: `Emails the shop (${PROOF_EMAIL}) about each new order`, clientHasAccount: "yes" },
    ],
    dataInvolved: ["Order id", "Customer name", "Total", "Whether it was paid online"],
    volume: "about 20 orders per day",
    dataSensitivity: "Customer names",
    edgeCases: ["A call without the right secret token must be refused", "A status question about an order that does not exist"],
    whoGetsNotified: [`The shop by email (${PROOF_EMAIL}) for every new order`],
    constraints: [
      `The data table is named exactly "${table}" and has exactly these columns: ${columns}.`,
      "Both webhooks are protected by one secret token that the caller sends in the address (?token=...). The workflow itself compares it.",
      "The website sends an order as JSON with the fields orderId, customerName, total and paidOnline.",
    ],
    successCriteria: ["Every order of a week is a row in the data table", "A call without the token is refused"],
    assumptions: ["The website can send a token in the address of its calls"],
    openQuestions: [],
  };
  const requirements: Requirements = {
    summary: "Four user stories: save each website order as a row, email the shop, answer a status question, and refuse calls without the secret token.",
    userStories: [
      {
        id: "US1", asA: "the cafe owner", iWant: "every website order saved as a row in the data table", soThat: "no order is lost",
        acceptanceCriteria: [
          `A POST to the order webhook with the right token adds one row to "${table}" with OrderId, CustomerName, Total and PaidOnline taken from the order`,
          "The website gets the answer 200 with ok true and the order's id",
        ],
      },
      {
        id: "US2", asA: "the shop staff", iWant: "an email for every new order", soThat: "we see it at once",
        acceptanceCriteria: [`After the row is saved, an email with the order id, the customer name and the total is sent to ${PROOF_EMAIL}`],
      },
      {
        id: "US3", asA: "the website", iWant: "to ask for the status of one order", soThat: "a customer can see that the order arrived",
        acceptanceCriteria: ["A GET to the status webhook with the right token and an orderId answers 200 with found true and that order's row, or with found false when there is no such order"],
      },
      {
        id: "US4", asA: "the cafe owner", iWant: "calls without the right secret token refused", soThat: "nobody else can add or read orders",
        acceptanceCriteria: ["A call to either webhook with no token or a wrong token gets the answer 401, and nothing is saved, read or emailed"],
      },
    ],
    outOfScope: ["Changing or deleting an order", "Payments", "Telling the customer by email"],
    roi: { hoursSavedPerMonth: 15, hourlyCost: 30, currency: "AUD", assumptions: ["About 20 orders a day", "About 2 minutes of typing per order", "A made-up job: the numbers are examples"] },
    risks: ["The website must send the fields under exactly these names"],
  };
  const architecture: Architecture = {
    summary: "Two webhooks with one shared secret token: one saves an order to a data table and emails the shop, the other answers a status question.",
    overview:
      `The website posts each order to the first webhook. The workflow checks the secret token from the address, saves the order as a new row in the data table "${table}", emails the shop and answers the website. ` +
      "A second webhook takes a status question: after the same token check it reads the order's row from the same table and answers with it. A call without the right token is answered with 401 and nothing else happens.",
    mermaid:
      'flowchart LR\n  A["New Order Webhook"] --> B{"Order Token OK?"}\n  B -- yes --> C["Save Order"]\n  C --> D["Email Shop"]\n  D --> E["Reply Saved"]\n  C -- error --> P["Reply Problem"]\n  B -- no --> R["Reply Refused"]\n' +
      '  S["Order Status Webhook"] --> T{"Status Token OK?"}\n  T -- yes --> F["Find Order"]\n  F --> G["Reply Status"]\n  T -- no --> R',
    steps: [
      {
        order: 1, name: "New Order Webhook", nodeType: "n8n-nodes-base.webhook", operation: null,
        purpose: "Receives each new order from the website (POST). It answers through a Respond to Webhook step.",
        dataIn: "JSON body: orderId, customerName, total, paidOnline. Address: token",
        dataOut: "body and query", onError: "n8n answers the caller with an error",
      },
      {
        order: 2, name: "Order Token OK?", nodeType: "n8n-nodes-base.if", operation: null,
        purpose: "Lets the order through only when the token in the address equals this job's secret token",
        dataIn: "query.token from New Order Webhook", dataOut: "true: go on to Save Order; false: Reply Refused", onError: "stop",
      },
      {
        order: 3, name: "Save Order", nodeType: DATA_TABLE, operation: "row / insert",
        purpose: `Adds the order as a new row to the data table "${table}"`,
        dataIn: "OrderId = body.orderId, CustomerName = body.customerName, Total = body.total (a number), PaidOnline = body.paidOnline (true or false)",
        dataOut: "the new row", onError: "continue on its error output to Reply Problem",
      },
      {
        order: 4, name: "Email Shop", nodeType: "n8n-nodes-base.gmail", operation: "message / send",
        purpose: `Emails ${PROOF_EMAIL} that a new order arrived`,
        dataIn: "OrderId, CustomerName and Total of the saved row", dataOut: "the sent message",
        onError: "retry 3 times, then continue: the order is already saved",
      },
      {
        order: 5, name: "Reply Saved", nodeType: "n8n-nodes-base.respondToWebhook", operation: null,
        purpose: "Answers the website with 200 and JSON: ok true and the order's id", dataIn: "OrderId", dataOut: "the HTTP answer", onError: "stop",
      },
      {
        order: 6, name: "Reply Problem", nodeType: "n8n-nodes-base.respondToWebhook", operation: null,
        purpose: "Answers the website with 500 and JSON: ok false, when the order could not be saved", dataIn: "the error output of Save Order", dataOut: "the HTTP answer", onError: "stop",
      },
      {
        order: 7, name: "Reply Refused", nodeType: "n8n-nodes-base.respondToWebhook", operation: null,
        purpose: "Answers 401 and JSON: ok false, when the token is missing or wrong. Used by both token checks.", dataIn: "nothing", dataOut: "the HTTP answer", onError: "stop",
      },
      {
        order: 8, name: "Order Status Webhook", nodeType: "n8n-nodes-base.webhook", operation: null,
        purpose: "A second entry point (GET): the website asks for the status of one order. It answers through a Respond to Webhook step.",
        dataIn: "Address: token and orderId", dataOut: "query", onError: "n8n answers the caller with an error",
      },
      {
        order: 9, name: "Status Token OK?", nodeType: "n8n-nodes-base.if", operation: null,
        purpose: "Lets the question through only when the token in the address equals this job's secret token",
        dataIn: "query.token from Order Status Webhook", dataOut: "true: go on to Find Order; false: Reply Refused", onError: "stop",
      },
      {
        order: 10, name: "Find Order", nodeType: DATA_TABLE, operation: "row / get",
        purpose: `Reads the row of the data table "${table}" whose OrderId equals the orderId in the address`,
        dataIn: "query.orderId", dataOut: "the row, or nothing when there is no such order (the step always hands on one item)", onError: "stop",
      },
      {
        order: 11, name: "Reply Status", nodeType: "n8n-nodes-base.respondToWebhook", operation: null,
        purpose: "Answers 200 and JSON: found true with the order's row, or found false", dataIn: "the row from Find Order", dataOut: "the HTTP answer", onError: "stop",
      },
    ],
    credentials: [{ app: "Gmail", usedBySteps: ["Email Shop"], clientMustDo: "Connect the shop's Gmail account in n8n (Credentials, Add credential, Gmail OAuth2)." }],
    errorHandling:
      "No separate error workflow. Save Order continues on its error output to Reply Problem, so the website is told when an order was not saved. Email Shop retries and then continues, because the order is already saved by then.",
    separateErrorWorkflow: false,
    retries: "Email Shop retries 3 times, 2 seconds apart. Nothing else retries.",
    logging: "Every order is a row in the data table. n8n keeps the runs.",
    aiAgent: { needed: false, reason: "Nothing needs judgement: the fields are copied as they are sent." },
    cannotReliablyAutomate: [],
    assumptions: ["The website sends the token in the address of both calls"],
  };
  return { brief, requirements, architecture };
}

// ---------- the judge of the saved copy ----------

export interface ProofLine {
  part: string;
  ok: boolean;
  detail: string;
}

export interface ProofFacts {
  /** The [TEST] copy exactly as n8n gave it back. */
  copy: { name: string; active?: boolean; activeVersionId?: string | null; nodes: Array<Record<string, unknown>>; connections: Record<string, unknown> };
  /** The job's build as the office keeps it after the save was prepared (the stand-in for the secret is still in it). */
  build: Build;
  /** The job's own secret. It is compared, never put into a line. */
  secret: string | null;
  /** The owner's saved logins in n8n: id, name and type. */
  logins: N8nCredential[];
  /** n8n's data tables as they are now. */
  tables: N8nDataTable[];
  /** The job's record of its own tables and of its test tables. */
  jobTables: JobTable[];
  testTables: TestTableEntry[];
  ownerEmail: string;
  /** The steps the copy was made with switched off: they must still be off. */
  mustStayOff: string[];
}

type Step = {
  name: string; type: string; parameters?: Record<string, unknown>; disabled?: unknown; notes?: unknown; notesInFlow?: unknown;
  credentials?: Record<string, { id?: string; name?: string }>;
};

const STICKY = "n8n-nodes-base.stickyNote";
const SECRET_SHAPE = /^[A-Za-z0-9]{32}$/;
/** Text that stands in for a value nobody filled in. */
const STAND_IN = /REPLACE_WITH|REPLACE_ME|PLACEHOLDER|YOUR_[A-Z0-9_]{3,}/;
const q = (names: string[]) => names.map((n) => `"${n}"`).join(", ");
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const columnsOf = (cols: ReadonlyArray<{ name: string; type: string }>) => cols.map((c) => `${c.name}:${c.type}`).sort();
const off = (n: Step) => n.disabled === true;

/** Every chooser of a step (a value picked from a list in n8n) that holds nothing. */
function emptyChoosers(value: unknown, path = "parameters"): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => emptyChoosers(v, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  const o = value as Record<string, unknown>;
  if (o.__rl === true) return typeof o.value === "string" && o.value.trim() !== "" ? [] : typeof o.value === "number" ? [] : [path];
  return Object.entries(o).flatMap(([k, v]) => emptyChoosers(v, `${path}.${k}`));
}

/** The office's own line in a switched-off step's notes: the reason it is off. */
export function offReason(n: { notes?: unknown; notesInFlow?: unknown }): string | null {
  if (typeof n.notes !== "string" || n.notesInFlow !== true) return null;
  const line = n.notes.split("\n").find((l) => l.includes(OFF_NOTE));
  return line ? line.trim() : null;
}

/**
 * What the saved [TEST] copy and the job's build look like, line by line.
 * Every line says what was looked at and what was found; `ok` false is a
 * finding. The made-up job is built to need a data table, a saved login, a
 * second entry point and a secret, so a copy that has none of one kind is a
 * finding too.
 */
export function judgeCopy(f: ProofFacts): ProofLine[] {
  const lines: ProofLine[] = [];
  const say = (part: string, ok: boolean, detail: string) => lines.push({ part, ok, detail });
  const copy = f.copy.nodes as Step[];
  const built = f.build.workflow.nodes as unknown as Step[];
  const inCopy = (name: string) => copy.find((n) => n.name === name);

  // ---- what it is ----
  const live = isLive(f.copy);
  say(
    "It is saved as a [TEST] copy, and it is switched off",
    f.copy.name.startsWith("[TEST]") && !live,
    `"${f.copy.name}" is ${live ? "SWITCHED ON" : "switched off"} in n8n.`,
  );
  // The office's note is a sticky note named TEST_NOTE; it must say that this is not the real workflow, and name every step that is off.
  const note = copy.find((n) => n.type === STICKY && n.name === TEST_NOTE);
  const words = String(note?.parameters?.content ?? "");
  const unnamed = copy.filter((n) => off(n) && !words.includes(`"${n.name}"`)).map((n) => n.name);
  say(
    "A note at the top of the copy says that it is a copy and what differs",
    !!note && /not your real workflow/i.test(words) && unnamed.length === 0,
    !note ? `No note named "${TEST_NOTE}" was found in the copy.`
      : unnamed.length ? `The note does not name these switched-off steps: ${q(unnamed)}.`
      : `The note "${TEST_NOTE}" is on the canvas. Its first lines: ${words.split(/\r?\n/).filter(Boolean).slice(0, 2).join(" ").slice(0, 260)}`,
  );
  const lost = built.filter((n) => !inCopy(n.name)).map((n) => n.name);
  say("Every step Kai built is in the copy", lost.length === 0, lost.length ? `Missing in n8n: ${q(lost)}.` : `All ${built.length} steps are there (with the office's own notes, n8n holds ${copy.length}).`);

  // ---- data tables: the job's own, in the build the office keeps ----
  const declared = f.build.dataTables ?? [];
  const tableSteps = built.filter((n) => n.type === DATA_TABLE);
  const realProblems: string[] = [];
  const realGood: string[] = [];
  for (const n of tableSteps) {
    const { id, name } = tableChoice(n.parameters);
    const mine = f.jobTables.find((t) => t.id === id);
    const there = f.tables.find((t) => t.id === id);
    if (!id) realProblems.push(`"${n.name}" has no table ID (it names "${name || "nothing"}").`);
    else if (!mine) realProblems.push(`"${n.name}" points at a table that is not on this job's record.`);
    else if (!there) realProblems.push(`"${n.name}" points at "${mine.name}", which is not in n8n.`);
    else {
      const want = declared.find((d) => sameName(d.name, mine.declared));
      const missing = (want?.columns ?? []).filter((c) => !there.columns.some((x) => x.name === c.name && x.type === c.type)).map((c) => c.name);
      if (!want) realProblems.push(`"${n.name}" points at "${there.name}", which the build does not declare.`);
      else if (missing.length) realProblems.push(`"${there.name}" has no column ${q(missing)} of the declared type.`);
      else realGood.push(`"${n.name}" -> "${there.name}" (${there.columns.map((c) => c.name).join(", ")})`);
    }
  }
  say(
    "In the job's own workflow every data table step holds the real ID of the job's table, with the declared columns",
    tableSteps.length > 0 && realProblems.length === 0,
    tableSteps.length === 0 ? "The build has no data table step, although the job asks for one." : [...realGood, ...realProblems].join("\n"),
  );

  // ---- data tables: the test tables, in the copy ----
  const twins = testTableIds({ testTables: f.testTables });
  const copyTables = copy.filter((n) => n.type === DATA_TABLE);
  const twinProblems: string[] = [];
  const twinGood: string[] = [];
  for (const n of copyTables) {
    if (off(n)) continue; // a switched-off step is judged below, by its reason
    const { id } = tableChoice(n.parameters);
    const entry = f.testTables.find((t) => t.id === id);
    const there = f.tables.find((t) => t.id === id);
    if (!id || !twins.includes(id) || !entry) twinProblems.push(`"${n.name}" is switched on and does not point, by ID, at one of this job's own test tables.`);
    else if (!there) twinProblems.push(`"${n.name}" points at "${entry.name}", which is not in n8n.`);
    else if (!there.name.startsWith(TEST_TABLE_PREFIX)) twinProblems.push(`"${n.name}" points at "${there.name}", whose name does not start with "${TEST_TABLE_PREFIX.trim()}".`);
    else {
      const want = declared.find((d) => sameName(d.name, entry.of));
      const same = !!want && JSON.stringify(columnsOf(want.columns)) === JSON.stringify(columnsOf(there.columns));
      if (!same) twinProblems.push(`"${there.name}" does not have exactly the declared columns of "${entry.of}" (it has ${there.columns.map((c) => `${c.name}:${c.type}`).join(", ") || "none"}).`);
      else twinGood.push(`"${n.name}" -> "${there.name}" (${there.columns.map((c) => `${c.name}: ${c.type}`).join(", ")})`);
    }
  }
  const onTables = copyTables.filter((n) => !off(n));
  say(
    "In the copy every data table step uses a test table of the job's own, with exactly the declared columns (capitals included)",
    onTables.length > 0 && twinProblems.length === 0,
    onTables.length === 0 ? "No data table step is switched on in the copy." : [...twinGood, ...twinProblems].join("\n"),
  );

  // ---- saved logins ----
  const needs = built.filter((n) => Object.keys(n.credentials ?? {}).length > 0);
  const named = new Set((f.build.credentialPlaceholders ?? []).flatMap((p) => p.usedByNodes));
  const loginProblems: string[] = [];
  const loginGood: string[] = [];
  for (const name of named) if (!needs.some((n) => n.name === name)) loginProblems.push(`"${name}" needs a login, and the build gives it none.`);
  for (const n of needs) {
    const twin = inCopy(n.name);
    for (const [type, cred] of Object.entries(n.credentials ?? {})) {
      const saved = f.logins.find((l) => l.id === cred.id && l.type === type);
      if (!saved) {
        loginProblems.push(`"${n.name}": the build names the login "${cred.name ?? ""}" (${type}), which is not one of your saved logins.`);
        continue;
      }
      if (twin && off(twin)) {
        loginGood.push(`"${n.name}": your login "${saved.name}" (the step is switched off in the copy)`);
        continue;
      }
      const sent = twin?.credentials?.[type];
      if (!sent || sent.id !== saved.id) loginProblems.push(`"${n.name}": in the copy the step has ${sent ? `another login ("${sent.name ?? ""}")` : "no login"} where the build names "${saved.name}".`);
      else loginGood.push(`"${n.name}": your login "${saved.name}" (${type})`);
    }
  }
  say(
    "Every step that needs a login has one of your saved logins, in the build and in the copy",
    needs.length > 0 && loginProblems.length === 0,
    needs.length === 0 && loginProblems.length === 0 ? "No step of the build takes a login, although the job asks for one." : [...loginGood, ...loginProblems].join("\n"),
  );

  // ---- switched-off steps ----
  const offBuilt = built.filter(off).map((n) => n.name);
  say("In the job's own workflow nothing is switched off", offBuilt.length === 0, offBuilt.length ? `Switched off in the build: ${q(offBuilt)}.` : "Every step and every webhook of the build is switched on.");
  const offCopy = copy.filter(off);
  const silent = offCopy.filter((n) => !offReason(n)).map((n) => n.name);
  say(
    "Every step that is switched off in the copy says why, on the step itself",
    offCopy.length > 0 && silent.length === 0,
    offCopy.length === 0
      ? "Nothing is switched off in the copy, although the job has a second entry point."
      : [...offCopy.filter((n) => offReason(n)).map((n) => `"${n.name}": ${offReason(n)}`), ...(silent.length ? [`No reason on: ${q(silent)}.`] : [])].join("\n"),
  );
  const backOn = f.mustStayOff.filter((name) => {
    const n = inCopy(name);
    return !!n && !off(n);
  });
  say("Every step the office switched off for the test is still off in n8n", backOn.length === 0, backOn.length ? `Switched on again: ${q(backOn)}.` : f.mustStayOff.length ? `Still off: ${q(f.mustStayOff)}.` : "The copy was made with nothing switched off.");

  // ---- nothing left empty ----
  const steps = copy.filter((n) => n.type !== STICKY);
  const standIns = steps.filter((n) => STAND_IN.test(JSON.stringify(n.parameters ?? {}))).map((n) => n.name);
  say("No stand-in text is left in any step (no REPLACE_WITH, no placeholder)", standIns.length === 0, standIns.length ? `Stand-in text in: ${q(standIns)}.` : `${steps.length} steps read; none holds a stand-in.`);
  const empty = steps.filter((n) => !off(n)).flatMap((n) => emptyChoosers(n.parameters ?? {}).map((p) => `"${n.name}" (${p})`));
  say("No chooser of a step that is switched on is empty", empty.length === 0, empty.length ? `Empty: ${empty.join(", ")}.` : "Every value picked from a list in n8n is filled in.");

  // ---- the secret ----
  const wants = (f.build.generatedSecrets ?? []).length > 0 || JSON.stringify(f.build).includes(GENERATED_SECRET_STANDIN);
  const copyText = JSON.stringify(f.copy.nodes);
  const buildText = JSON.stringify(f.build);
  const holders = f.secret ? steps.filter((n) => JSON.stringify(n.parameters ?? {}).includes(f.secret!)).map((n) => n.name) : [];
  const secretProblems = [
    !wants && "The build checks no secret, although the job asks for one.",
    wants && !f.secret && "The job has no secret of its own.",
    f.secret && !SECRET_SHAPE.test(f.secret) && "The job's secret is not 32 letters and numbers.",
    f.secret && holders.length === 0 && "The secret is not in the copy.",
    copyText.includes(GENERATED_SECRET_STANDIN) && "The copy still holds the stand-in where the secret goes.",
    f.secret && buildText.includes(f.secret) && "The build the office keeps holds the secret itself (it must hold the stand-in).",
  ].filter((x): x is string => typeof x === "string");
  say(
    "The secret is made by the office: letters and numbers only, in the copy, and never in the build an AI is sent",
    secretProblems.length === 0,
    secretProblems.length ? secretProblems.join("\n") : `32 letters and numbers, nothing else. It is in ${q(holders)} of the copy; the build the office keeps holds the stand-in.`,
  );

  // ---- the office's own safety check, on the copy as n8n has it ----
  const unsafe = unsafeNodes(f.copy, f.ownerEmail, { mustStayOff: f.mustStayOff, testChannels: [], testTables: twins });
  say("The office's safety check of the copy finds nothing", unsafe.length === 0, unsafe.length ? unsafe.join("\n") : "No step can email anyone but you, message anyone, or touch a real data table.");
  return lines;
}
