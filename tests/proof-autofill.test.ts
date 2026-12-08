import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GENERATED_SECRET_STANDIN, withSecret } from "@/lib/handover/check";
import { PROOF_CLIENT, PROOF_COLUMNS, PROOF_EMAIL, PROOF_TABLE, PROOF_TITLE, freeProofTable, judgeCopy, offReason, proofJob, type ProofFacts } from "@/lib/handover/proof";
import { newSecret } from "@/lib/handover/run";
import { DATA_TABLE, TEST_TABLE_PREFIX } from "@/lib/handover/tables";
import { loadCatalog } from "@/lib/knowledge";
import type { N8nWorkflowInput } from "@/lib/n8n-client";
import { BriefSchema } from "@/lib/schemas/maya";
import { ArchitectureSchema, BuildSchema, RequirementsSchema, type Build } from "@/lib/schemas/team";
import { OFF_NOTE, TEST_NOTE, makeTestCopy, type TestTableTwin } from "@/lib/test-run";
import { validateWorkflows } from "@/lib/validator";

/**
 * The proof of the autofill work (the owner's request of 2026-12-08, point 8:
 * "Prove it with one small test build"; `npm run proof:autofill`).
 *
 * The proof's verdict comes from `judgeCopy`, so the judge is tested here:
 * a copy the office itself makes from a build like the one the made-up job
 * asks for passes every line, and every rule that is broken on purpose is
 * caught by its own line.
 */

const ME = "owner@example.com";
const NOW = "2026-12-08T00:00:00.000Z";
const REAL = "tblProofOrders01";
const TWIN_ID = "tblProofTwin0001";
const GMAIL = { id: "cred-gmail", name: "Shop Gmail", type: "gmailOAuth2" };
const TWIN: TestTableTwin = { id: TWIN_ID, name: `${TEST_TABLE_PREFIX}${PROOF_TABLE}`, realId: REAL, names: [PROOF_TABLE] };
const SECRET = newSecret();
const src = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

type AnyNode = Record<string, any>;
const version = (type: string) => loadCatalog().find((c) => c.type === type)?.typeVersion ?? 1;
const node = (name: string, type: string, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): AnyNode => ({
  id: name, name, type, typeVersion: version(type), position: [0, 0], parameters, ...extra,
});
const table = (id: string) => ({ __rl: true, mode: "list", value: id, cachedResultName: PROOF_TABLE });
const tokenCheck = (name: string, hook: string) =>
  node(name, "n8n-nodes-base.if", {
    conditions: {
      options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 }, combinator: "and",
      conditions: [{ id: `c-${name}`, leftValue: `={{ $('${hook}').item.json.query.token }}`, rightValue: GENERATED_SECRET_STANDIN, operator: { type: "string", operation: "equals" } }],
    },
    options: {},
  });
const reply = (name: string, code: number, body: string) => node(name, "n8n-nodes-base.respondToWebhook", { respondWith: "json", responseBody: body, options: { responseCode: code } });
const to = (name: string) => [{ node: name, type: "main", index: 0 }];

/** A build like the one the made-up job asks Kai for, after the office filled in the table's real ID and the saved login. */
function sampleBuild(): Build {
  const nodes = [
    node("New Order Webhook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "autofill-proof-order", responseMode: "responseNode", options: {} }),
    tokenCheck("Order Token OK?", "New Order Webhook"),
    node(
      "Save Order", DATA_TABLE,
      {
        resource: "row", operation: "insert", dataTableId: table(REAL),
        columns: { mappingMode: "defineBelow", value: { OrderId: "={{ $json.body.orderId }}", CustomerName: "={{ $json.body.customerName }}", Total: "={{ $json.body.total }}", PaidOnline: "={{ $json.body.paidOnline }}" } },
      },
      { onError: "continueErrorOutput" },
    ),
    node(
      "Email Shop", "n8n-nodes-base.gmail",
      { resource: "message", operation: "send", sendTo: PROOF_EMAIL, subject: "New order", message: "=Order {{ $json.OrderId }} from {{ $json.CustomerName }}", options: {} },
      { credentials: { gmailOAuth2: { id: GMAIL.id, name: GMAIL.name } }, retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, onError: "continueRegularOutput" },
    ),
    reply("Reply Saved", 200, '={{ { "ok": true, "orderId": $(\'Save Order\').item.json.OrderId } }}'),
    reply("Reply Problem", 500, '={{ { "ok": false } }}'),
    reply("Reply Refused", 401, '={{ { "ok": false, "error": "Not allowed" } }}'),
    node("Order Status Webhook", "n8n-nodes-base.webhook", { httpMethod: "GET", path: "autofill-proof-status", responseMode: "responseNode", options: {} }),
    tokenCheck("Status Token OK?", "Order Status Webhook"),
    node(
      "Find Order", DATA_TABLE,
      {
        resource: "row", operation: "get", dataTableId: table(REAL), matchType: "allConditions",
        filters: { conditions: [{ keyName: "OrderId", condition: "eq", keyValue: "={{ $('Order Status Webhook').item.json.query.orderId }}" }] },
      },
      { alwaysOutputData: true },
    ),
    reply("Reply Status", 200, '={{ { "found": !!$json.OrderId, "order": $json } }}'),
    node("Notes", "n8n-nodes-base.stickyNote", { content: "## Orders\nThe first webhook saves an order and emails the shop. The second answers a status question." }),
  ];
  const connections = {
    "New Order Webhook": { main: [to("Order Token OK?")] },
    "Order Token OK?": { main: [to("Save Order"), to("Reply Refused")] },
    "Save Order": { main: [to("Email Shop"), to("Reply Problem")] },
    "Email Shop": { main: [to("Reply Saved")] },
    "Order Status Webhook": { main: [to("Status Token OK?")] },
    "Status Token OK?": { main: [to("Find Order"), to("Reply Refused")] },
    "Find Order": { main: [to("Reply Status")] },
  };
  return BuildSchema.parse({
    summary: "Two webhooks with one secret token: save an order to the data table and email the shop; answer a status question.",
    workflow: { name: "Autofill proof: web orders", nodes, connections, settings: { executionOrder: "v1" } },
    errorWorkflow: null,
    credentialPlaceholders: [{ credentialType: "gmailOAuth2", placeholderName: GMAIL.name, usedByNodes: ["Email Shop"] }],
    uncertain: [],
    generatedSecrets: [
      { webhookNode: "New Order Webhook", sentAs: "query", name: "token" },
      { webhookNode: "Order Status Webhook", sentAs: "query", name: "token" },
    ],
    dataTables: [{ name: PROOF_TABLE, columns: PROOF_COLUMNS.map((c) => ({ ...c })), firstRows: [] }],
  });
}

/** What the judge is given: the copy the office makes from that build, as n8n would give it back. `change` breaks it on purpose. */
function facts(change: (f: ProofFacts) => void = () => {}): ProofFacts {
  const build = sampleBuild();
  const made = makeTestCopy(withSecret(build, SECRET).workflow as unknown as N8nWorkflowInput, ME, "abc123", {
    credentials: [GMAIL], tables: [TWIN], real: { allowWrites: false, testChannels: [] },
  });
  const f: ProofFacts = {
    copy: { ...structuredClone(made.workflow), active: false, activeVersionId: null },
    build, secret: SECRET, logins: [GMAIL],
    tables: [
      { id: REAL, name: PROOF_TABLE, columns: PROOF_COLUMNS.map((c) => ({ ...c })) },
      { id: TWIN_ID, name: TWIN.name, columns: PROOF_COLUMNS.map((c) => ({ ...c })) },
    ],
    jobTables: [{ id: REAL, name: PROOF_TABLE, declared: PROOF_TABLE, made: true, at: NOW }],
    testTables: [{ id: TWIN_ID, name: TWIN.name, of: PROOF_TABLE, at: NOW }],
    ownerEmail: ME, mustStayOff: made.switchedOff,
  };
  change(f);
  return f;
}
const findings = (f: ProofFacts) => judgeCopy(f).filter((l) => !l.ok);
const parts = (f: ProofFacts) => findings(f).map((l) => l.part);
const inCopy = (f: ProofFacts, name: string) => (f.copy.nodes as AnyNode[]).find((n) => n.name === name)!;
const inBuild = (f: ProofFacts, name: string) => (f.build.workflow.nodes as AnyNode[]).find((n) => n.name === name)!;

describe("the made-up job of the proof", () => {
  it("is a brief, requirements and a plan the office accepts", () => {
    const job = proofJob();
    expect(BriefSchema.parse(job.brief).clientName).toBe(PROOF_CLIENT);
    expect(RequirementsSchema.parse(job.requirements).userStories).toHaveLength(4);
    const plan = ArchitectureSchema.parse(job.architecture);
    expect(plan.steps.map((s) => s.nodeType)).toEqual(expect.arrayContaining([DATA_TABLE, "n8n-nodes-base.webhook", "n8n-nodes-base.gmail", "n8n-nodes-base.if"]));
    // Two entry points, so a test copy must switch one off and say why.
    expect(plan.steps.filter((s) => s.nodeType === "n8n-nodes-base.webhook")).toHaveLength(2);
    expect(job.brief.jobTitle).toBe(PROOF_TITLE);
  });

  it("names its table and its columns exactly, capitals included, and nothing real", () => {
    const job = proofJob();
    const text = JSON.stringify(job);
    expect(text).toContain(`\\"${PROOF_TABLE}\\"`);
    for (const c of PROOF_COLUMNS) expect(text, c.name).toContain(c.name);
    expect(PROOF_COLUMNS.some((c) => c.name !== c.name.toLowerCase())).toBe(true);
    // Nothing of the owner's and nothing real: a made-up address that can belong to nobody, and no "[TEST]" table name.
    expect(PROOF_EMAIL.endsWith(".example")).toBe(true);
    expect(text).not.toMatch(/gmail\.com|Timesheet|BrightPath|Sunrise|cKdGosy0b8Olnmai/i);
    expect(PROOF_TABLE.startsWith("[TEST]")).toBe(false);
    // The office's own stand-in is Kai's to write: the documents only say that the workflow checks a secret.
    expect(text).not.toContain(GENERATED_SECRET_STANDIN);
    expect(text).toMatch(/secret token/);
  });

  it("takes a table name under another number when the plain one, or its test table, is already in n8n", () => {
    expect(freeProofTable([])).toBe(PROOF_TABLE);
    expect(freeProofTable(["Orders", "Money inbox"])).toBe(PROOF_TABLE);
    expect(freeProofTable([PROOF_TABLE.toUpperCase()])).toBe(`${PROOF_TABLE} 2`);
    expect(freeProofTable([`${TEST_TABLE_PREFIX}${PROOF_TABLE}`])).toBe(`${PROOF_TABLE} 2`);
    expect(freeProofTable([PROOF_TABLE, `${TEST_TABLE_PREFIX}${PROOF_TABLE} 2`])).toBe(`${PROOF_TABLE} 3`);
    expect(freeProofTable([PROOF_TABLE, ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `${PROOF_TABLE} ${n}`)])).toBeNull();
    expect(proofJob(`${PROOF_TABLE} 2`).architecture.steps.find((s) => s.name === "Save Order")!.purpose).toContain(`"${PROOF_TABLE} 2"`);
  });
});

describe("the judge of the saved copy", () => {
  it("passes a copy the office itself makes from a build like the one the job asks for", () => {
    const f = facts();
    // The sample build is one the office would accept from Kai.
    expect(validateWorkflows({ workflow: f.build.workflow, errorWorkflow: null }, loadCatalog()).ok).toBe(true);
    const lines = judgeCopy(f);
    expect(lines.filter((l) => !l.ok).map((l) => `${l.part}: ${l.detail}`)).toEqual([]);
    expect(lines.length).toBeGreaterThanOrEqual(12);
    // What the lines say, in words the owner can check in n8n.
    const text = lines.map((l) => l.detail).join("\n");
    expect(text).toContain(`"Save Order" -> "${TWIN.name}" (OrderId: string, CustomerName: string, Total: number, PaidOnline: boolean)`);
    expect(text).toContain(`"Email Shop": your login "${GMAIL.name}"`);
    expect(text).toContain(`"Order Status Webhook": ${OFF_NOTE}`);
    // The secret is compared, never shown.
    expect(text).not.toContain(SECRET);
  });

  it("reads the reason of a switched-off step from the step itself", () => {
    const f = facts();
    const off = inCopy(f, "Order Status Webhook");
    expect(off.disabled).toBe(true);
    expect(offReason(off)).toContain("another way to start this workflow");
    expect(offReason({ notes: off.notes, notesInFlow: false })).toBeNull();
    expect(offReason({ notes: "a note of the owner's", notesInFlow: true })).toBeNull();
    // The first webhook is the one a test starts at: it stays on.
    expect(inCopy(f, "New Order Webhook").disabled).not.toBe(true);
  });

  it("catches a copy that is switched on, or is not named as a copy", () => {
    expect(parts(facts((f) => { f.copy.active = true; }))).toContain("It is saved as a [TEST] copy, and it is switched off");
    expect(parts(facts((f) => { f.copy.activeVersionId = "v1"; }))).toContain("It is saved as a [TEST] copy, and it is switched off");
    const renamed = parts(facts((f) => { f.copy.name = "Autofill proof: web orders"; }));
    expect(renamed).toContain("It is saved as a [TEST] copy, and it is switched off");
    expect(renamed).toContain("The office's safety check of the copy finds nothing");
  });

  it("catches a copy without its note at the top, and a step that did not arrive", () => {
    const note = "A note at the top of the copy says that it is a copy and what differs";
    expect(parts(facts((f) => { f.copy.nodes = f.copy.nodes.filter((n) => n.name !== TEST_NOTE); }))).toEqual([note]);
    // A note that does not say what the copy is, or leaves out a step that is off, is not that note.
    expect(parts(facts((f) => { (f.copy.nodes.find((n) => n.name === TEST_NOTE)!.parameters as AnyNode).content = "Orders"; }))).toEqual([note]);
    expect(parts(facts((f) => {
      const top = f.copy.nodes.find((n) => n.name === TEST_NOTE)!.parameters as AnyNode;
      top.content = String(top.content).split('"Order Status Webhook"').join('"a step"');
    }))).toEqual([note]);
    expect(parts(facts((f) => { f.copy.nodes = f.copy.nodes.filter((n) => n.name !== "Reply Status"); }))).toContain("Every step Kai built is in the copy");
  });

  it("catches a data table step of the job's own workflow without the real ID, or with a table that is not the job's", () => {
    const line = "In the job's own workflow every data table step holds the real ID of the job's table, with the declared columns";
    expect(parts(facts((f) => { inBuild(f, "Save Order").parameters.dataTableId = { __rl: true, mode: "list", value: "", cachedResultName: PROOF_TABLE }; }))).toContain(line);
    expect(parts(facts((f) => { inBuild(f, "Find Order").parameters.dataTableId = table("tblSomebodyElse1"); }))).toContain(line);
    expect(parts(facts((f) => { f.tables = f.tables.filter((t) => t.id !== REAL); }))).toContain(line);
    // A column whose capitals differ is not the declared column.
    expect(parts(facts((f) => { f.tables.find((t) => t.id === REAL)!.columns[0].name = "orderid"; }))).toEqual([line]);
    expect(parts(facts((f) => { f.tables.find((t) => t.id === REAL)!.columns[2].type = "string"; }))).toEqual([line]);
  });

  it("catches a data table step of the copy that is not on a test table of the job's own, with exactly the declared columns", () => {
    const line = "In the copy every data table step uses a test table of the job's own, with exactly the declared columns (capitals included)";
    // Pointed at the job's real table: a test must never write there.
    const real = parts(facts((f) => { inCopy(f, "Save Order").parameters.dataTableId = table(REAL); }));
    expect(real).toContain(line);
    expect(real).toContain("The office's safety check of the copy finds nothing");
    expect(parts(facts((f) => { f.testTables[0].inUse = { at: NOW, by: ['"[TEST] something" (switched on)'] }; }))).toContain(line);
    expect(parts(facts((f) => { f.testTables[0].gone = NOW; }))).toContain(line);
    expect(parts(facts((f) => { f.tables = f.tables.filter((t) => t.id !== TWIN_ID); }))).toEqual([line]);
    expect(parts(facts((f) => { f.tables.find((t) => t.id === TWIN_ID)!.columns[1].name = "customername"; }))).toEqual([line]);
    expect(parts(facts((f) => { f.tables.find((t) => t.id === TWIN_ID)!.columns.push({ name: "Extra", type: "string" }); }))).toEqual([line]);
    expect(parts(facts((f) => { f.tables.find((t) => t.id === TWIN_ID)!.name = PROOF_TABLE; }))).toEqual([line]);
  });

  it("catches a step without one of the owner's saved logins, in the build or in the copy", () => {
    const line = "Every step that needs a login has one of your saved logins, in the build and in the copy";
    expect(parts(facts((f) => { delete inCopy(f, "Email Shop").credentials; }))).toEqual([line]);
    expect(parts(facts((f) => { inCopy(f, "Email Shop").credentials.gmailOAuth2.id = "cred-other"; }))).toEqual([line]);
    expect(parts(facts((f) => { inBuild(f, "Email Shop").credentials.gmailOAuth2.id = "PLACEHOLDER-ID"; }))).toContain(line);
    expect(parts(facts((f) => { f.logins = []; }))).toContain(line);
    // The right name with another type is not that login.
    expect(parts(facts((f) => { f.logins = [{ ...GMAIL, type: "googleSheetsOAuth2Api" }]; }))).toContain(line);
    // A step the build itself says needs a login, and has none.
    expect(parts(facts((f) => { delete inBuild(f, "Email Shop").credentials; }))).toContain(line);
  });

  it("catches a switched-off step without its reason, and a step that was switched on again", () => {
    const why = "Every step that is switched off in the copy says why, on the step itself";
    expect(parts(facts((f) => { delete inCopy(f, "Order Status Webhook").notes; }))).toEqual([why]);
    expect(parts(facts((f) => { inCopy(f, "Order Status Webhook").notesInFlow = false; }))).toEqual([why]);
    // A step somebody switched off afterwards: no reason on it, and the note at the top does not name it.
    expect(parts(facts((f) => { inCopy(f, "Reply Status").disabled = true; }))).toEqual(["A note at the top of the copy says that it is a copy and what differs", why]);
    const on = parts(facts((f) => { inCopy(f, "Order Status Webhook").disabled = false; }));
    expect(on).toContain("Every step the office switched off for the test is still off in n8n");
    expect(on).toContain("The office's safety check of the copy finds nothing");
    // In the job's own workflow nothing may be off at all.
    expect(parts(facts((f) => { inBuild(f, "Order Status Webhook").disabled = true; }))).toContain("In the job's own workflow nothing is switched off");
  });

  it("catches stand-in text and an empty chooser", () => {
    expect(parts(facts((f) => { inCopy(f, "Email Shop").parameters.subject = "REPLACE_WITH_SUBJECT"; }))).toEqual(["No stand-in text is left in any step (no REPLACE_WITH, no placeholder)"]);
    expect(parts(facts((f) => { inCopy(f, "Reply Saved").parameters.responseBody = "YOUR_ANSWER_HERE"; }))).toEqual(["No stand-in text is left in any step (no REPLACE_WITH, no placeholder)"]);
    expect(parts(facts((f) => { inCopy(f, "Email Shop").parameters.labelId = { __rl: true, mode: "list", value: "" }; }))).toEqual(["No chooser of a step that is switched on is empty"]);
  });

  it("catches a secret that is not letters and numbers, is missing from the copy, or reached the build an AI is sent", () => {
    const line = "The secret is made by the office: letters and numbers only, in the copy, and never in the build an AI is sent";
    for (const bad of ["abc?def@ghi&jkl mno", `${SECRET.slice(0, 31)}-`, SECRET.slice(0, 20)]) {
      expect(findings(facts((f) => { f.secret = bad; })).map((l) => l.part), bad).toContain(line);
    }
    expect(parts(facts((f) => { f.secret = null; }))).toEqual([line]);
    // The stand-in reached n8n: the office did not put the secret in.
    const left = findings(facts((f) => { f.copy.nodes = JSON.parse(JSON.stringify(f.copy.nodes).split(SECRET).join(GENERATED_SECRET_STANDIN)); }));
    expect(left.map((l) => l.part)).toEqual(expect.arrayContaining([line, "No stand-in text is left in any step (no REPLACE_WITH, no placeholder)"]));
    // The stored build must keep the stand-in, so the secret is never part of what an AI is sent.
    const told = findings(facts((f) => { f.build = withSecret(f.build, SECRET); }));
    expect(told.map((l) => l.part)).toEqual([line]);
    for (const l of [...left, ...told]) expect(l.detail).not.toContain(SECRET);
    // A build that checks no secret at all is not what the job asks for.
    const none = facts((f) => {
      f.build = JSON.parse(JSON.stringify(f.build).split(GENERATED_SECRET_STANDIN).join("fixed")) as Build;
      f.build.generatedSecrets = [];
      f.secret = null;
    });
    expect(parts(none)).toContain(line);
  });

  it("catches a copy that could email somebody else", () => {
    const f = facts((x) => { inCopy(x, "Email Shop").parameters.sendTo = PROOF_EMAIL; });
    const safety = findings(f).find((l) => l.part === "The office's safety check of the copy finds nothing");
    expect(safety?.detail).toContain("not your own address");
  });
});

describe("the proof command", () => {
  const script = src("scripts/proof-autofill.ts");

  it("works on a scratch copy of the database, reads .env first, and never rewrites the real lists", () => {
    expect(script).toMatch(/config\(\{ path: "\.env"/);
    expect(script).toContain("dbFile()");
    expect(script).toMatch(/new Database\(dbFile\(\), \{ readonly: true \}\)/);
    expect(script).toContain('process.env.CANT_DO_FILE = ""');
    expect(script).toContain("process.env.PROJECTS_DIR");
    expect(JSON.parse(src("package.json")).scripts["proof:autofill"]).toBe("tsx scripts/proof-autofill.ts");
  });

  it("changes n8n only through the office's own save, and never runs or publishes anything", () => {
    // Its own calls of the client: reads, and the delete of the [TEST] copy it made. Tables are made by prepareSave and
    // createTestCopy, exactly as the buttons do.
    expect(script).toContain("prepareSave(");
    expect(script).toContain("createTestCopy(");
    expect(script).toContain("deleteTestWorkflow(");
    expect(script).not.toMatch(/\.(createWorkflow|updateWorkflow|updateTestWorkflow|archiveWorkflow|createDataTable|emptyTestTable|pushJobToN8n)\(/);
    expect(script).not.toMatch(/pushAndVerify|startTestRun|testWithPins|runSelfFix|finishJob|runTest\(/);
    // The owner's live Timesheet app is named only to say that it must not be touched, and to read that it was not.
    expect(script).toContain('NEVER_TOUCH = "cKdGosy0b8Olnmai"');
  });

  it("stops spending at its limit, which is never more than one dollar", () => {
    expect(script).toMatch(/budget > 0 && budget <= 1\b/);
    expect(script).toContain("withinBudget(");
    expect(script).toContain("cost_cap_usd: budget");
  });
});
