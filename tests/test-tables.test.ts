import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer } from "@/lib/agents/llm";
import { KNOWN } from "@/lib/cant-do";
import { createClient, createJob, getClient, getFlow, getJob, insertRun, listRuns, openDb, setFlow, updateJob, type DB, type JobFlowState } from "@/lib/db";
import { GENERATED_SECRET_STANDIN } from "@/lib/handover/check";
import { useHandoverTools, useTableSource } from "@/lib/handover/run";
import { prepareTestTables, resetTestTables, testTableIds, testTablesOf, testTablesTaken, testTablesUsed } from "@/lib/handover/setup";
import { TEST_TABLE_PREFIX } from "@/lib/handover/tables";
import { loadCatalog } from "@/lib/knowledge";
import { N8nError, toCreateBody, type N8nClient, type N8nExecution, type N8nTableUsers, type N8nWorkflow, type N8nWorkflowInput } from "@/lib/n8n-client";
import { createTestCopy, runTest } from "@/lib/n8n-jobs";
import { TEST_TABLES_HINT, USED_TABLES_HINT, copyIntro, testTablesLine, testTablesMd } from "@/lib/save-words";
import { goLiveList } from "@/lib/self-fix/finish";
import { runSelfFix, selfFixReportMd } from "@/lib/self-fix/loop";
import { OFF_NOTE, TEST_NOTE, TestRunError, makeTestCopy, unsafeNodes, type TestChannel, type TestTableTwin } from "@/lib/test-run";
import { validateWorkflows } from "@/lib/validator";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS } from "./fixtures";
import { LOGINS, fixedBuild } from "./handover-fixtures";
import { TABLES, byName, memoryTables, tableStep } from "./tables-fixtures";

/**
 * Autofill, step 4 (the owner's request and yes of 2026-12-08).
 *
 * The request: "Never leave webhooks or steps switched off unless I asked, or
 * the reason is written down", and a [TEST] copy that "could not even start"
 * because most steps had no login.
 *
 * The owner's yes to test tables: each [TEST] copy gets its own "[TEST] ..."
 * tables, emptied before a test pass, so tests never write into a real table.
 * And: "keep a list of every [TEST] table the office creates, and show it in
 * the job's report so I can delete old ones by hand. Never delete a table
 * yourself."
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-testtables-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});
afterEach(() => {
  useHandoverTools(undefined);
  useTableSource(undefined);
});

const ME = "owner@example.com";
const src = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
type AnyNode = Record<string, any>;
const n = (name: string, type: string, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): AnyNode => ({
  id: name, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra,
});
const chain = (...names: string[]) =>
  Object.fromEntries(names.slice(0, -1).map((from, i) => [from, { main: [[{ node: names[i + 1], type: "main", index: 0 }]] }]));
const hook = () => n("Order Webhook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "orders" }, { typeVersion: 2.2 });
/** A workflow: the webhook, then the given steps in a row. */
const flowOf = (...steps: AnyNode[]): N8nWorkflowInput =>
  ({ name: "Cafe: orders", nodes: [hook(), ...steps], connections: chain("Order Webhook", ...steps.map((s) => s.name)), settings: { executionOrder: "v1" } }) as unknown as N8nWorkflowInput;
const byId = (id: string, name = "") => ({ __rl: true, mode: "list", value: id, cachedResultName: name });
const COLUMNS = { mappingMode: "defineBelow", value: { customer: "={{ $json.body.customer }}", total: "={{ $json.body.total }}" } };
/** The job's real table in n8n, and its "[TEST]" twin. */
const REAL = "realOrders000001";
const TWIN: TestTableTwin = { id: "twinOrders000001", name: "[TEST] Cafe Orders", realId: REAL, names: ["Cafe Orders", "Cafe Orders - job ab12"] };
const save = (table: unknown, over: Record<string, unknown> = {}): AnyNode => ({ ...tableStep("Save Order", "insert", { dataTableId: table, columns: COLUMNS }), ...over });
const copyOf = (wf: N8nWorkflowInput, opts: Parameters<typeof makeTestCopy>[3] = {}) => makeTestCopy(wf, ME, "abc123", opts);
const stepOf = (c: { workflow: N8nWorkflowInput } | N8nWorkflowInput, name: string) => (("workflow" in c ? c.workflow : c).nodes as AnyNode[]).find((x) => x.name === name)!;
const NO_TABLE = "the office has no [TEST] table for the data table it uses, and a test never touches a real table";

// ---------- Data Table steps in a test copy ----------

describe("a test never touches a real data table (lib/test-run.ts)", () => {
  it("points a step that works on the rows of the job's table at the job's own test table, and changes nothing else", () => {
    const wf = flowOf(save(byId(REAL, "Cafe Orders - job ab12")));
    const c = copyOf(wf, { tables: [TWIN] });
    expect(stepOf(c, "Save Order").parameters).toEqual({ resource: "row", operation: "insert", dataTableId: { __rl: true, mode: "list", value: TWIN.id, cachedResultName: TWIN.name }, columns: COLUMNS });
    expect(stepOf(c, "Save Order").disabled).toBeUndefined();
    expect(stepOf(c, "Save Order").notes).toBeUndefined();
    expect(c.switchedOff).toEqual([]);
    expect(c.changes).toContain('"Save Order": uses the test table "[TEST] Cafe Orders" for the test, not the real table.');
    // The workflow the copy was made from is not touched.
    expect(stepOf(wf, "Save Order").parameters.dataTableId).toEqual(byId(REAL, "Cafe Orders - job ab12"));
  });

  it("finds the job's table by the name a step calls it by, when the step holds no ID", () => {
    for (const table of [byName("Cafe Orders"), byName("cafe orders"), { __rl: true, mode: "name", value: "Cafe Orders - job ab12" }, byId(REAL)]) {
      const c = copyOf(flowOf(save(table)), { tables: [TWIN] });
      expect(stepOf(c, "Save Order").parameters.dataTableId.value, JSON.stringify(table)).toBe(TWIN.id);
      expect(c.switchedOff).toEqual([]);
    }
  });

  it("an ID decides: a step that holds the ID of another table is never given a test table by its name", () => {
    const table = byId("tblShared0000003", "Cafe Orders");
    const c = copyOf(flowOf(save(table)), { tables: [TWIN] });
    expect(stepOf(c, "Save Order").disabled).toBe(true);
    expect(stepOf(c, "Save Order").parameters.dataTableId).toEqual(table); // left exactly as it was, and off
    expect(c.switchedOff).toEqual(["Save Order"]);
    expect(c.changes).toContain(`"Save Order": switched off for the test (${NO_TABLE}).`);
  });

  it("switches off a step whose table a formula picks, or whose name could mean two tables", () => {
    const formula = copyOf(flowOf(save({ __rl: true, mode: "id", value: "={{ $json.table }}" })), { tables: [TWIN] });
    expect(formula.switchedOff).toEqual(["Save Order"]);
    const two = copyOf(flowOf(save(byName("Cafe Orders"))), { tables: [TWIN, { ...TWIN, id: "twinOther0000002", name: "[TEST] Cafe Orders (2)", realId: "realOther0000002" }] });
    expect(two.switchedOff).toEqual(["Save Order"]);
    const none = copyOf(flowOf(save(byName(""))), { tables: [TWIN] });
    expect(none.switchedOff).toEqual(["Save Order"]);
  });

  it("never runs a step that works on a whole table, or whose kind the office does not know", () => {
    // Every operation n8n has for a whole table. "update" is also the name of a row operation: the resource decides.
    for (const operation of ["clear", "create", "delete", "list", "update"]) {
      const whole = copyOf(flowOf({ ...save(byId(REAL)), parameters: { resource: "table", operation, dataTableId: byId(REAL) } }), { tables: [TWIN] });
      expect(whole.switchedOff, operation).toEqual(["Save Order"]);
      expect(stepOf(whole, "Save Order").notes, operation).toContain("it works on a whole data table: it could make, rename, empty or delete one");
      expect(stepOf(whole, "Save Order").parameters.dataTableId, operation).toEqual(byId(REAL));
    }
    const unknown = copyOf(flowOf(tableStep("Save Order", "truncateAll", { dataTableId: byId(REAL) })), { tables: [TWIN] });
    expect(unknown.switchedOff).toEqual(["Save Order"]);
    expect(stepOf(unknown, "Save Order").notes).toContain("the office does not know what this kind of data table step does");
    // A whole-table operation is not taken for a row operation because the step leaves "resource" out.
    const bare = copyOf(flowOf({ ...save(byId(REAL)), parameters: { operation: "clear", dataTableId: byId(REAL) } }), { tables: [TWIN] });
    expect(bare.switchedOff).toEqual(["Save Order"]);
  });

  it("reads a step the way n8n stores it: a setting left at its default is not stored (seen in the owner's n8n)", () => {
    // No "resource": a row step. No "operation" either: it adds a row.
    for (const parameters of [{ dataTableId: byId(REAL), columns: COLUMNS }, { operation: "update", dataTableId: byId(REAL), columns: COLUMNS }, { operation: "deleteRows", dataTableId: byId(REAL) }]) {
      const c = copyOf(flowOf({ ...save(byId(REAL)), parameters }), { tables: [TWIN] });
      expect(c.switchedOff, JSON.stringify(parameters)).toEqual([]);
      expect(stepOf(c, "Save Order").parameters.dataTableId.value).toBe(TWIN.id);
    }
  });

  it("without test tables, and in every copy of a live workflow, all Data Table steps are off", () => {
    const plain = copyOf(flowOf(save(byId(REAL))));
    expect(plain.switchedOff).toEqual(["Save Order"]);
    expect(stepOf(plain, "Save Order").notes).toContain(NO_TABLE);
    // Hana's copy of a live workflow: never a table, also when one is offered.
    const live = copyOf(flowOf(save(byId(REAL))), { liveWorkflow: true, tables: [TWIN] });
    expect(live.switchedOff).toEqual(["Save Order"]);
    expect(stepOf(live, "Save Order").parameters.dataTableId).toEqual(byId(REAL));
    expect(stepOf(live, "Save Order").notes).toContain("it uses one of your real data tables, and a test never touches a real table");
    // The same step as a tool of an AI step is the same step.
    const tool = (opts: Parameters<typeof makeTestCopy>[3]) => copyOf(flowOf(save(byId(REAL), { type: "n8n-nodes-base.dataTableTool" })), opts);
    expect(tool({}).switchedOff).toEqual(["Save Order"]);
    expect(stepOf(tool({ tables: [TWIN] }), "Save Order").parameters.dataTableId.value).toBe(TWIN.id);
  });

  it("Hana's copy is made without test tables, and her trigger rule is as it was", () => {
    const fix = src("lib/hana/fix.ts");
    expect(fix).toContain("makeTestCopy(fixed, ownerEmail, randomBytes(6).toString(\"hex\"), { sheet, credentials, liveWorkflow: true })");
    expect(fix).not.toMatch(/prepareTestTables|resetTestTables|emptyTestTable|tables:/);
    // A copy tested by hand still starts only from a Webhook or Manual trigger (the owner's decision of 2026-11-15).
    expect(src("lib/test-run.ts")).toContain("const found = opts.auto ? autoTrigger(copy) : testTrigger(copy);");
    // The limit is on the office's "Can't do yet" list, counted where it is met.
    expect(KNOWN.hana_table_steps_off.now).toContain("every Data Table step is switched off");
    expect(fix).toContain('noteCantDo(db, "hana_table_steps_off"');
    expect(KNOWN.table_step_off.title).toContain("only run in a test on the job's own test table");
    expect(src("lib/self-fix/loop.ts")).toContain('cant("table_step_off", off.type)');
  });
});

describe("before a test starts, the copy in n8n is checked again (unsafeNodes)", () => {
  const inN8n = (step: AnyNode): N8nWorkflowInput => ({ name: "[TEST] Cafe: orders", nodes: [hook(), step], connections: {}, settings: {} }) as unknown as N8nWorkflowInput;
  const NOT_OWN = "\"Save Order\" (data table step) is switched on, and it does not use one of the office's own [TEST] tables.";

  it("a Data Table step may only be on when it uses one of the job's own test tables, named by its ID", () => {
    expect(unsafeNodes(inN8n(save(byId(TWIN.id))), ME, { testTables: [TWIN.id] })).toEqual([]);
    // Without the job's list: never. (An older copy, and every copy of Hana's.)
    expect(unsafeNodes(inN8n(save(byId(TWIN.id))), ME)).toEqual([NOT_OWN]);
    expect(unsafeNodes(inN8n(save(byId(TWIN.id))), ME, { testTables: [] })).toEqual([NOT_OWN]);
    // Another table, a name in place of an ID, a formula.
    for (const table of [byId(REAL), byId("tblShared0000003"), byName("[TEST] Cafe Orders"), { __rl: true, mode: "name", value: "[TEST] Cafe Orders" }, { __rl: true, mode: "id", value: `={{ "${TWIN.id}" }}` }]) {
      expect(unsafeNodes(inN8n(save(table)), ME, { testTables: [TWIN.id] }), JSON.stringify(table)).toEqual([NOT_OWN]);
    }
  });

  it("a step that works on a whole table is never allowed, whatever it points at", () => {
    for (const operation of ["clear", "create", "delete", "list", "update"]) {
      const whole = { ...save(byId(TWIN.id)), parameters: { resource: "table", operation, dataTableId: byId(TWIN.id) } };
      expect(unsafeNodes(inN8n(whole), ME, { testTables: [TWIN.id] }), operation).toEqual(["\"Save Order\" (data table step) is switched on, and it works on a whole data table: it could make, rename, empty or delete one."]);
    }
    const unknown = tableStep("Save Order", "truncateAll", { dataTableId: byId(TWIN.id) });
    expect(unsafeNodes(inN8n(unknown), ME, { testTables: [TWIN.id] })).toEqual(["\"Save Order\" (data table step) is switched on, and the office does not know what this kind of data table step does."]);
  });

  it("a copy that was saved in n8n's editor (defaults no longer stored) is still read right, and a step switched on again is said", () => {
    expect(unsafeNodes(inN8n({ ...save(byId(TWIN.id)), parameters: { dataTableId: byId(TWIN.id), columns: COLUMNS } }), ME, { testTables: [TWIN.id] })).toEqual([]);
    // Off: not looked at. On again: said twice over.
    expect(unsafeNodes(inN8n(save(byId(REAL), { disabled: true })), ME, { testTables: [TWIN.id] })).toEqual([]);
    expect(unsafeNodes(inN8n(save(byId(REAL))), ME, { testTables: [TWIN.id], mustStayOff: ["Save Order"] })).toEqual(["\"Save Order\" was switched off for safety but is switched on again.", NOT_OWN]);
  });
});

// ---------- the reason is written down ----------

describe("a step is never switched off without the reason being written down", () => {
  const busy = () =>
    flowOf(
      save(byId("tblShared0000003"), { notes: "Keeps every order." }),
      n("Run Stock Check", "n8n-nodes-base.executeWorkflow", { workflowId: "w9" }),
      n("Tell Team", "n8n-nodes-base.slack", { resource: "message", operation: "post", text: "New order" }),
      n("Second Webhook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "other" }, { typeVersion: 2.2 }),
    );

  it("writes the reason on the step itself, where the owner sees it in n8n, and keeps a note that was already there", () => {
    const wf = busy();
    const c = copyOf(wf);
    expect([...c.switchedOff].sort()).toEqual(["Run Stock Check", "Save Order", "Second Webhook", "Tell Team"]);
    for (const name of c.switchedOff) {
      const s = stepOf(c, name);
      expect(s.disabled, name).toBe(true);
      expect(s.notesInFlow, name).toBe(true);
      expect(String(s.notes).startsWith(`${OFF_NOTE}: `), name).toBe(true);
      expect(s.notes, name).toContain("Your real workflow is not changed.");
      // The line the reports and the loop read still says so, for every one of them.
      expect(c.changes.some((x) => x.startsWith(`"${name}":`) && x.includes("switched off for the test")), name).toBe(true);
    }
    expect(stepOf(c, "Save Order").notes).toBe(`${OFF_NOTE}: ${NO_TABLE}. Your real workflow is not changed.\nKeeps every order.`);
    expect(stepOf(c, "Second Webhook").notes).toContain("it is another way to start this workflow, and a test starts it in one way only");
    expect(stepOf(c, "Run Stock Check").notes).toContain("it runs another workflow or a command, which a test cannot make safe");
    expect(stepOf(c, "Tell Team").notes).toContain("it could message real people or change another system");
    // A step that stays on gets no note, and the workflow the copy was made from is not touched.
    expect(stepOf(c, "Order Webhook").notes).toBeUndefined();
    expect((wf.nodes as AnyNode[]).some((x) => x.disabled || x.notesInFlow)).toBe(false);
    expect(stepOf(wf, "Save Order").notes).toBe("Keeps every order.");
  });

  it("puts one note at the top of the copy: what it is, what is switched off and why", () => {
    const c = copyOf(busy());
    const note = stepOf(c, TEST_NOTE);
    expect(note.type).toBe("n8n-nodes-base.stickyNote");
    expect(Object.keys(note.parameters).sort()).toEqual(["content", "height", "width"]);
    const text = String(note.parameters.content);
    expect(text).toContain("## [TEST] copy: this is not your real workflow");
    expect(text).toContain('AI Office made this copy of "Cafe: orders" to test it safely.');
    expect(text).toContain("**4 steps are switched off in this copy**");
    for (const name of c.switchedOff) expect(text).toContain(`- "${name}": `);
    expect(text).toContain(`- "Save Order": ${NO_TABLE}.`);
    expect(text).toContain("Your real workflow is not changed by any of this.");
    // Above every step, with no connection: it never runs.
    const others = (c.workflow.nodes as AnyNode[]).filter((x) => x.name !== TEST_NOTE).map((x) => x.position[1] as number);
    expect(note.position[1] + note.parameters.height).toBeLessThan(Math.min(...others));
    expect(JSON.stringify(c.workflow.connections)).not.toContain(TEST_NOTE);
    expect(new Set((c.workflow.nodes as AnyNode[]).map((x) => x.name)).size).toBe(c.workflow.nodes.length);
  });

  it("says what else differs from the real workflow, and says plainly when nothing is off", () => {
    const c = copyOf(flowOf(save(byId(REAL)), n("Confirm", "n8n-nodes-base.gmail", { resource: "message", operation: "send", sendTo: "={{ $json.body.email }}" }, { typeVersion: 2.2 })), { tables: [TWIN] });
    const text = String(stepOf(c, TEST_NOTE).parameters.content);
    expect(c.switchedOff).toEqual([]);
    expect(text).toContain("No step is switched off in this copy.");
    expect(text).toContain("**Also different from the real workflow:**");
    expect(text).toContain("- Data Table steps use this job's own test tables (their names start with [TEST]), never a real table.");
    expect(text).toContain("- Every email goes to your own address; cc and bcc are removed.");
  });

  it("says it once: a copy made from a copy has one note, and one reason on each step", () => {
    const first = copyOf(busy());
    const again = makeTestCopy(first.workflow, ME, "def456", { liveWorkflow: true });
    expect((again.workflow.nodes as AnyNode[]).filter((x) => x.name === TEST_NOTE)).toHaveLength(1);
    expect([...again.switchedOff].sort()).toEqual(["Run Stock Check", "Save Order", "Second Webhook", "Tell Team"]);
    for (const name of again.switchedOff) expect(String(stepOf(again, name).notes).split(OFF_NOTE).length - 1, name).toBe(1);
    expect(stepOf(again, "Save Order").notes).toBe(`${OFF_NOTE}: it uses one of your real data tables, and a test never touches a real table. Your real workflow is not changed.\nKeeps every order.`);
  });

  it("the n8n client sends the reasons and the note along", () => {
    const body = toCreateBody(copyOf(busy()).workflow);
    const sent = (body.nodes as AnyNode[]).find((x) => x.name === "Save Order")!;
    expect(sent).toMatchObject({ disabled: true, notesInFlow: true });
    expect(sent.notes).toContain(OFF_NOTE);
    expect((body.nodes as AnyNode[]).some((x) => x.name === TEST_NOTE && x.type === "n8n-nodes-base.stickyNote")).toBe(true);
  });
});

// ---------- the copy tested by hand keeps the real logins ----------

const SLACK_TEST: TestChannel = { nodeType: "n8n-nodes-base.slack", param: "channelId", label: "social", value: { __rl: true, mode: "id", value: "C222", cachedResultName: "social" } };

describe("the copy tested by hand keeps the owner's saved logins (the copy \"could not even start\")", () => {
  /** Booking Webhook -> Only Discovery Calls -> Create Lead Page (Notion, a real login) -> Post New Lead (Slack, a real login). */
  const booking = () => fixedBuild().workflow as unknown as N8nWorkflowInput;

  it("keeps them under the loop's rules, and stays a copy the owner starts by hand", () => {
    const c = makeTestCopy(booking(), ME, "abc", { credentials: LOGINS, real: { allowWrites: true, testChannels: [SLACK_TEST] } });
    expect(stepOf(c, "Create Lead Page").credentials).toEqual({ notionApi: { id: "cred-notion", name: "Notion account" } });
    expect(stepOf(c, "Post New Lead").credentials).toEqual({ slackOAuth2Api: { id: "cred-slack", name: "Slack account" } });
    expect(stepOf(c, "Post New Lead").parameters.channelId).toEqual(SLACK_TEST.value);
    expect(c.switchedOff).toEqual([]);
    expect(c.todo).toEqual([]);
    expect(c.trigger).toBe("webhook");
    // Not the office's to start: the owner clicks "Execute workflow" in n8n, as before.
    expect((c.workflow.settings as Record<string, unknown>).availableInMCP).toBeUndefined();
    expect(unsafeNodes(c.workflow, ME, { testChannels: [SLACK_TEST] })).toEqual([]);
    expect(unsafeNodes(c.workflow, ME)).toEqual(["\"Post New Lead\" (messaging node) is switched on."]);
  });

  it("never assumes the owner's yes: without it a step that writes, and a message step, stay off, with the reason", () => {
    const c = makeTestCopy(booking(), ME, "abc", { credentials: LOGINS, real: { allowWrites: false, testChannels: [] } });
    expect([...c.switchedOff].sort()).toEqual(["Create Lead Page", "Post New Lead"]);
    expect(stepOf(c, "Create Lead Page").notes).toContain("it would change real data, and test records were not allowed for this job");
    expect(stepOf(c, "Post New Lead").notes).toContain("it could message real people or change another system");
    // The login stays on the step, so switching it on by hand later needs nothing else.
    expect(stepOf(c, "Create Lead Page").credentials).toEqual({ notionApi: { id: "cred-notion", name: "Notion account" } });
  });

  it("does not keep a login the owner's n8n does not have, and still starts only from a Webhook or Manual trigger", () => {
    const b = booking();
    (b.nodes[2] as AnyNode).credentials = { notionApi: { id: "made-up", name: "Notion (client)" } };
    const c = makeTestCopy(b, ME, "abc", { credentials: LOGINS, real: { allowWrites: true, testChannels: [SLACK_TEST] } });
    expect(stepOf(c, "Create Lead Page").credentials).toBeUndefined();
    expect(c.todo.join(" ")).toContain("Create Lead Page");
    const form = { ...booking(), nodes: [n("Order Form", "n8n-nodes-base.formTrigger", { formTitle: "Order" }, { typeVersion: 2.2 }), ...booking().nodes.slice(1)] } as unknown as N8nWorkflowInput;
    expect(() => makeTestCopy(form, ME, "abc", { credentials: LOGINS, real: { allowWrites: true, testChannels: [] } })).toThrow(TestRunError);
    expect(() => makeTestCopy(form, ME, "abc", { credentials: LOGINS, real: { allowWrites: true, testChannels: [] } })).toThrow(/Webhook or Manual/);
  });
});

// ---------- the job's own test tables ----------

const col = (name: string, type: "string" | "number" | "boolean" | "date" = "string") => ({ name, type });
const ORDERS = { name: "Cafe Orders", columns: [col("customer"), col("total", "number")], firstRows: [] as Array<Record<string, string | number | boolean | null>> };
const SETTINGS = { name: "Cafe Settings", columns: [col("setting"), col("value")], firstRows: [{ setting: "token", value: GENERATED_SECRET_STANDIN }, { setting: "maxPerDay", value: "40" }] };
const safe = { onError: "continueRegularOutput", retryOnFail: true, maxTries: 3 };
const readSettings = (): AnyNode => ({ ...tableStep("Read Settings", "get", { dataTableId: byName("Cafe Settings"), filters: { conditions: [{ keyName: "setting", condition: "eq", keyValue: "token" }] } }, 220), ...safe });
const saveOrder = (): AnyNode => ({ ...tableStep("Save Order", "insert", { dataTableId: byName("Cafe Orders"), columns: COLUMNS }, 440), ...safe });
const NOTE = () => n("Note", "n8n-nodes-base.stickyNote", { content: "## Orders\nEvery order is kept in one of n8n's own tables." });
/** Order Webhook -> Read Settings -> Save Order, with the steps the given ones add after them. */
const cafeWorkflow = (...more: AnyNode[]) => ({
  name: "Cafe: orders",
  nodes: [hook(), readSettings(), saveOrder(), ...more, NOTE()],
  connections: chain("Order Webhook", "Read Settings", "Save Order", ...more.map((m) => m.name)),
  settings: { executionOrder: "v1" },
});
const cafeBuild = (over: Record<string, unknown> = {}) => ({ ...SAMPLE_BUILD, workflow: cafeWorkflow(), credentialPlaceholders: [], uncertain: [], generatedSecrets: [], dataTables: [ORDERS, SETTINGS], ...over });
const QA = {
  ...SAMPLE_QA_PASS,
  testCases: [{ id: "T1", title: "New order", kind: "happy_path", payloadFile: "happy-path.json", mustRunNodes: ["Order Webhook", "Read Settings", "Save Order"], steps: ["Send the sample order"], expected: "The order is in the table" }],
  payloads: [{ fileName: "happy-path.json", description: "A new order", payload: { customer: "Test Customer", total: 12, email: "test@example.com" } }],
};

/** The same plan with a second order: two tests in one pass. */
const QA_TWO = {
  ...QA,
  testCases: [...QA.testCases, { id: "T2", title: "A second order", kind: "edge_case", payloadFile: "second-order.json", mustRunNodes: ["Order Webhook", "Read Settings", "Save Order"], steps: ["Send a second order"], expected: "The second order is in the table too" }],
  payloads: [...QA.payloads, { fileName: "second-order.json", description: "A second order", payload: { customer: "Second Customer", total: 30, email: "second@example.com" } }],
};

let made = 0;
/** A finished job whose newest build is `build`, with a test plan. */
function jobWith(db: DB, build: unknown, flow: Partial<JobFlowState> = {}, qa: unknown = QA) {
  const client = createClient(db, `Test Table Cafe ${++made}`);
  const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
  const add = (agent: string, json: unknown) => insertRun(db, { job_id: job.id, agent_id: agent, status: "done", output_json: JSON.stringify(json), finished_at: new Date().toISOString() });
  add("maya", SAMPLE_BRIEF);
  add("arjun", SAMPLE_REQUIREMENTS);
  add("lena", SAMPLE_ARCHITECTURE);
  add("kai", build);
  add("rosa", qa);
  updateJob(db, job.id, { stage: "done", status: "done" });
  setFlow(db, job.id, { ...getFlow(db, job.id), ...flow });
  return job;
}
const NOW = new Date("2026-12-08T04:00:00.000Z");
const LATER = new Date("2026-12-09T04:00:00.000Z");
const realOrders = { id: REAL, name: "Cafe Orders - job ab12", declared: "Cafe Orders", made: true, at: "2026-12-08T03:00:00.000Z" };

describe("the job's own test tables (lib/handover/setup.ts)", () => {
  it("the sample workflow passes the office's automatic checks", () => {
    const report = validateWorkflows({ workflow: cafeWorkflow() as never, errorWorkflow: null }, loadCatalog());
    expect(report.checks.filter((c) => !c.passed).map((c) => c.label)).toEqual([]);
  });

  it("makes one for each table the build declares, with the declared columns and first rows, and keeps the list", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild(), { tables: [realOrders] });
    const n8n = memoryTables();
    const r = await prepareTestTables(db, job.id, n8n.keeper, NOW);

    expect(r.problems).toEqual([]);
    expect(r.twins).toEqual([
      { id: "made000000000001", name: "[TEST] Cafe Orders", realId: REAL, names: ["Cafe Orders", "Cafe Orders - job ab12"] },
      { id: "made000000000002", name: "[TEST] Cafe Settings", realId: null, names: ["Cafe Settings"] },
    ]);
    expect(n8n.calls).toEqual(["list", "create [TEST] Cafe Orders", "create [TEST] Cafe Settings"]);
    expect(n8n.tables.find((t) => t.name === "[TEST] Cafe Orders")!.columns).toEqual(ORDERS.columns);
    expect(n8n.tables.find((t) => t.name === "[TEST] Cafe Settings")!.columns).toEqual(SETTINGS.columns);

    const flow = getFlow(db, job.id);
    expect(flow.testTables).toEqual([
      { id: "made000000000001", name: "[TEST] Cafe Orders", of: "Cafe Orders", at: NOW.toISOString() },
      { id: "made000000000002", name: "[TEST] Cafe Settings", of: "Cafe Settings", at: NOW.toISOString() },
    ]);
    expect(testTablesOf(flow)).toEqual(["[TEST] Cafe Orders", "[TEST] Cafe Settings"]);
    expect(testTableIds(flow)).toEqual(["made000000000001", "made000000000002"]);
    // The job's real table is still the job's real table.
    expect(flow.tables).toEqual([realOrders]);

    // The job's secret is in the first row in n8n, and nowhere in what the owner is shown or in the record.
    const secret = flow.webhookSecret!;
    expect(secret).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(n8n.rows.get("made000000000002")).toEqual([{ setting: "token", value: secret }, { setting: "maxPerDay", value: "40" }]);
    expect(JSON.stringify([r.notes, flow.testTables])).not.toContain(secret);
    expect(r.notes).toEqual([
      "The office made the test table \"[TEST] Cafe Orders\" in your n8n (2 columns). In this job's test copies the Data Table steps use it instead of \"Cafe Orders - job ab12\", so a test never touches a real table.",
      "The office made the test table \"[TEST] Cafe Settings\" in your n8n (2 columns and 2 first rows). In this job's test copies the Data Table steps use it instead of \"Cafe Settings\", so a test never touches a real table.",
    ]);

    // A second time they are found on the job's own list: nothing is made.
    const again = await prepareTestTables(db, job.id, n8n.keeper, LATER);
    expect(again).toEqual({ twins: r.twins, notes: [], problems: [] });
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(getFlow(db, job.id).testTables).toEqual(flow.testTables);
  });

  it("never takes a table it did not make for this job, whatever its name", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild({ dataTables: [ORDERS] }));
    const tag = job.id.slice(0, 4);
    // Somebody's table already has the name a test table would get (also one that differs only in capitals).
    for (const taken of ["[TEST] Cafe Orders", "[test] cafe orders"]) {
      const n8n = memoryTables({ tables: [...TABLES, { id: "someoneElses0001", name: taken, columns: ORDERS.columns }] });
      setFlow(db, job.id, { ...getFlow(db, job.id), testTables: [] });
      const r = await prepareTestTables(db, job.id, n8n.keeper, NOW);
      expect(r.twins.map((t) => t.name), taken).toEqual([`[TEST] Cafe Orders - job ${tag}`]);
      expect(r.twins[0].id).not.toBe("someoneElses0001");
      expect(n8n.calls).toEqual(["list", `create [TEST] Cafe Orders - job ${tag}`]);
    }
    // Every name the office would give it is taken: nothing is made, and the owner is told.
    const names = ["[TEST] Cafe Orders", `[TEST] Cafe Orders - job ${tag}`, ...[2, 3, 4, 5].map((i) => `[TEST] Cafe Orders - job ${tag} (${i})`)];
    const full = memoryTables({ tables: names.map((name, i) => ({ id: `taken00000000000${i}`, name, columns: ORDERS.columns })) });
    setFlow(db, job.id, { ...getFlow(db, job.id), testTables: [] });
    const none = await prepareTestTables(db, job.id, full.keeper, NOW);
    expect(none.twins).toEqual([]);
    expect(none.problems).toHaveLength(1);
    expect(none.problems[0]).toContain("No test table was made for \"Cafe Orders\"");
    expect(full.calls).toEqual(["list"]);
  });

  it("makes a new one when the job's own no longer fits, and leaves the old one where it is", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild({ dataTables: [ORDERS] }));
    const tag = job.id.slice(0, 4);
    const n8n = memoryTables();
    const first = await prepareTestTables(db, job.id, n8n.keeper, NOW);
    expect(first.twins.map((t) => t.name)).toEqual(["[TEST] Cafe Orders"]);

    // Kai's fix adds a column to the declared table. A table is never changed: the copy gets a new test table.
    const wider = { ...ORDERS, columns: [...ORDERS.columns, col("paid", "boolean")] };
    insertRun(db, { job_id: job.id, agent_id: "kai", status: "done", output_json: JSON.stringify(cafeBuild({ dataTables: [wider] })), finished_at: new Date().toISOString() });
    const second = await prepareTestTables(db, job.id, n8n.keeper, LATER);
    expect(second.twins.map((t) => t.name)).toEqual([`[TEST] Cafe Orders - job ${tag}`]);
    expect(n8n.tables.find((t) => t.name === `[TEST] Cafe Orders - job ${tag}`)!.columns).toEqual(wider.columns);
    // The old one is still in n8n, untouched, and still on the list for the owner.
    expect(n8n.tables.find((t) => t.name === "[TEST] Cafe Orders")!.columns).toEqual(ORDERS.columns);
    expect(testTablesOf(getFlow(db, job.id))).toEqual(["[TEST] Cafe Orders", `[TEST] Cafe Orders - job ${tag}`]);
    expect(n8n.calls.some((c) => c.startsWith("empty"))).toBe(false);

    // Renamed in n8n by hand: it is no longer taken for the job's test table.
    n8n.tables.find((t) => t.id === second.twins[0].id)!.name = "Orders I keep";
    const third = await prepareTestTables(db, job.id, n8n.keeper, LATER);
    expect(third.twins[0].id).not.toBe(second.twins[0].id);
    expect(n8n.tables.some((t) => t.name === "Orders I keep")).toBe(true);
  });

  it("gives each declared table its own test table, also when two tables have the same columns", async () => {
    const db = openDb(":memory:");
    const archive = { ...ORDERS, name: "Cafe Orders Archive" };
    const job = jobWith(db, cafeBuild({ dataTables: [ORDERS, archive] }));
    const n8n = memoryTables();
    const first = await prepareTestTables(db, job.id, n8n.keeper, NOW);
    expect(first.twins.map((t) => [t.name, t.names])).toEqual([["[TEST] Cafe Orders", ["Cafe Orders"]], ["[TEST] Cafe Orders Archive", ["Cafe Orders Archive"]]]);
    // Found again: each under its own name, never one table for both.
    const again = await prepareTestTables(db, job.id, n8n.keeper, LATER);
    expect(again.twins).toEqual(first.twins);
    expect(new Set(again.twins.map((t) => t.id)).size).toBe(2);
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    // So a step that saves an order and one that archives it never write into the same table in a test.
    const wf = flowOf(save(byName("Cafe Orders")), { ...save(byName("cafe orders archive")), name: "Archive Order" });
    const c = copyOf(wf, { tables: again.twins });
    expect(stepOf(c, "Save Order").parameters.dataTableId.value).toBe(first.twins[0].id);
    expect(stepOf(c, "Archive Order").parameters.dataTableId.value).toBe(first.twins[1].id);
  });

  it("marks a test table the owner deleted, shows only those still there, and makes a fresh one", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild({ dataTables: [ORDERS] }));
    const n8n = memoryTables();
    const first = await prepareTestTables(db, job.id, n8n.keeper, NOW);
    // The owner deletes it by hand in n8n. (The office never deletes a table.)
    n8n.tables.splice(n8n.tables.findIndex((t) => t.id === first.twins[0].id), 1);

    const second = await prepareTestTables(db, job.id, n8n.keeper, LATER);
    const list = getFlow(db, job.id).testTables!;
    expect(list).toEqual([
      { id: first.twins[0].id, name: "[TEST] Cafe Orders", of: "Cafe Orders", at: NOW.toISOString(), gone: LATER.toISOString() },
      { id: second.twins[0].id, name: "[TEST] Cafe Orders", of: "Cafe Orders", at: LATER.toISOString() },
    ]);
    expect(second.twins[0].id).not.toBe(first.twins[0].id);
    expect(testTablesOf(getFlow(db, job.id))).toEqual(["[TEST] Cafe Orders"]);
    expect(testTableIds(getFlow(db, job.id))).toEqual([second.twins[0].id]);
  });

  it("makes nothing when the build declares no table or n8n's tables cannot be read, and says what could not be made", async () => {
    const db = openDb(":memory:");
    const plain = jobWith(db, cafeBuild({ dataTables: [] }));
    const quiet = memoryTables();
    expect(await prepareTestTables(db, plain.id, quiet.keeper)).toEqual({ twins: [], notes: [], problems: [] });
    expect(quiet.calls).toEqual([]); // n8n is not even asked

    const job = jobWith(db, cafeBuild());
    const down = memoryTables();
    const r = await prepareTestTables(db, job.id, { ...down.keeper, listDataTables: async () => { throw new Error("n8n did not answer within 20 seconds."); } });
    expect(r.twins).toEqual([]);
    expect(r.problems).toEqual(["The data tables in your n8n could not be read (n8n did not answer within 20 seconds), so no test table was made or found: the Data Table steps are switched off in this copy."]);
    expect(getFlow(db, job.id).testTables).toBeUndefined();

    // One table cannot be made: the other is, and the steps of the missing one stay off in the copy, with the reason.
    const half = memoryTables({ failCreate: (name) => (name.includes("Settings") ? "n8n returned HTTP 500. boom" : null) });
    const some = await prepareTestTables(db, job.id, half.keeper, NOW);
    expect(some.twins.map((t) => t.name)).toEqual(["[TEST] Cafe Orders"]);
    expect(some.problems).toEqual(["The test table for \"Cafe Settings\" could not be made (n8n returned HTTP 500. boom). The steps that use that table are switched off in this copy."]);
    const c = makeTestCopy(cafeWorkflow() as unknown as N8nWorkflowInput, ME, "abc", { tables: some.twins });
    expect(c.switchedOff).toEqual(["Read Settings"]);
    expect(stepOf(c, "Save Order").parameters.dataTableId.value).toBe(some.twins[0].id);
  });

  it("empties only the job's own test tables at the start of a pass, and writes the first rows again", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild());
    const n8n = memoryTables();
    const r = await prepareTestTables(db, job.id, n8n.keeper, NOW);
    const [orders, settings] = r.twins;
    const secret = getFlow(db, job.id).webhookSecret!;
    // An earlier pass left rows behind.
    n8n.rows.set(orders.id, [{ customer: "[TEST] Jordan", total: 12 }]);
    n8n.rows.set(settings.id, [{ setting: "token", value: "changed by a test" }]);

    expect(await resetTestTables(db, job.id, n8n.keeper, r.twins)).toEqual({ emptied: ["[TEST] Cafe Orders", "[TEST] Cafe Settings"], problems: [], stops: [] });
    // Before anything is emptied, n8n is asked what uses each of them: every workflow, and n8n's own list for each table.
    expect(n8n.calls.slice(-5)).toEqual(["workflows", `users ${orders.id}`, `users ${settings.id}`, "empty [TEST] Cafe Orders", "empty [TEST] Cafe Settings"]);
    expect(n8n.rows.get(orders.id)).toEqual([]);
    expect(n8n.rows.get(settings.id)).toEqual([{ setting: "token", value: secret }, { setting: "maxPerDay", value: "40" }]);
    expect(n8n.calls.slice(-2)).toEqual(["empty [TEST] Cafe Orders", "empty [TEST] Cafe Settings"]);
    // The tables themselves are as they were: same ones, same names, same columns.
    expect(n8n.tables.filter((t) => t.name.startsWith(TEST_TABLE_PREFIX)).map((t) => [t.id, t.name, t.columns])).toEqual([[orders.id, orders.name, ORDERS.columns], [settings.id, settings.name, SETTINGS.columns]]);
  });

  it("never names a table to n8n that is not on the job's own list of test tables", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild(), { tables: [{ id: "tblSettings00001", name: "Roster Settings", declared: "Cafe Settings", made: false, at: NOW.toISOString() }] });
    const n8n = memoryTables({
      tables: [...TABLES, { id: "liveSettings0001", name: "TEST Timesheet Settings", columns: SETTINGS.columns }, { id: "otherJobsTwin001", name: "[TEST] Other Orders", columns: ORDERS.columns }],
    });
    const r = await prepareTestTables(db, job.id, n8n.keeper, NOW);
    const before = n8n.calls.length;
    const others = [
      { id: "tblSettings00001", name: "Roster Settings" }, // the job's REAL table
      { id: "liveSettings0001", name: "TEST Timesheet Settings" }, // a live table whose name only looks like a test
      { id: "otherJobsTwin001", name: "[TEST] Other Orders" }, // another job's test table
      { id: r.twins[0].id, name: "[TEST] Something Else" }, // the job's own id under another name
    ];
    const done = await resetTestTables(db, job.id, n8n.keeper, others);
    expect(done.emptied).toEqual([]);
    expect(done.problems).toHaveLength(4);
    for (const p of done.problems) expect(p).toContain("is not on this job's list of test tables, so the office did not empty it");
    expect(n8n.calls.slice(before)).toEqual([]); // n8n was not asked at all

    // A record that was tampered with does not help: a name that is not a test name is never emptied, and never counted.
    const flow = getFlow(db, job.id);
    flow.testTables = [...flow.testTables!, { id: "tblSettings00001", name: "Roster Settings", of: "Cafe Settings", at: NOW.toISOString() }];
    setFlow(db, job.id, flow);
    expect((await resetTestTables(db, job.id, n8n.keeper, [{ id: "tblSettings00001", name: "Roster Settings" }])).emptied).toEqual([]);
    expect(n8n.calls.slice(before)).toEqual([]);
    expect(testTableIds(getFlow(db, job.id))).toEqual(r.twins.map((t) => t.id));

    // A table marked as deleted is not emptied either.
    const gone = getFlow(db, job.id);
    gone.testTables![0].gone = LATER.toISOString();
    setFlow(db, job.id, gone);
    expect((await resetTestTables(db, job.id, n8n.keeper, [r.twins[0]])).emptied).toEqual([]);
    expect(n8n.calls.slice(before)).toEqual([]);
  });

  it("goes on when one table cannot be emptied, and says so", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild());
    const n8n = memoryTables({ failEmpty: (name) => (name.includes("Orders") ? "n8n refused the API key (HTTP 403)." : null) });
    const r = await prepareTestTables(db, job.id, n8n.keeper, NOW);
    expect(await resetTestTables(db, job.id, n8n.keeper, r.twins)).toEqual({
      emptied: ["[TEST] Cafe Settings"],
      problems: ["The test table \"[TEST] Cafe Orders\" could not be emptied before the tests (n8n refused the API key (HTTP 403)), so it may still hold rows of earlier tests."],
      stops: [],
    });
    expect(await resetTestTables(db, job.id, n8n.keeper, [])).toEqual({ emptied: [], problems: [], stops: [] });
  });
});

// ---------- a test table that something else has started to use ----------

/** Puts a [TEST] copy on the job's record, as "Upload [TEST] copy" does. */
const recordCopy = (db: DB, jobId: string, workflowId: string) =>
  setFlow(db, jobId, {
    ...getFlow(db, jobId),
    testRun: { workflowId, url: `https://n8n.example.test/workflow/${workflowId}`, trigger: "webhook", webhookPath: "ai-office-test-x", httpMethod: "POST", changes: [], todo: [], createdAt: NOW.toISOString(), results: {} },
  });
/** What n8n itself says uses a table. */
const usedBy = (...by: Array<{ id: string; name: string; type?: string }>): N8nTableUsers => ({ users: by.map((w) => ({ id: w.id, name: w.name, type: w.type ?? "parentWorkflow" })), hidden: 0 });
const OWN_COPY = { id: "copy1", name: "[TEST] Cafe: orders" };
const REAL_ROWS = [{ customer: "Real Customer", total: 99 }];
const inUseWhy = (by: string, table = "[TEST] Cafe Orders") =>
  `The data table "${table}" was made for this job's tests, but it is now used by ${by}. It may hold real data, so it is no longer a test table: the office will not empty it or test with it again.`;

/**
 * The owner turned a [TEST] copy into a live app once (the Timesheet app, 2026-11-16). With test tables that must
 * never cost a row: from the moment a copy is switched on, or anything else uses one of its tables, the table is
 * not the office's to empty.
 */
describe("a test table is the office's only while nothing but the job's own switched-off test copy uses it", () => {
  type Tables = ReturnType<typeof memoryTables>;
  /** A job with one declared table, its test table made, and its [TEST] copy "copy1" in n8n, switched off. */
  async function withCopy(tables: unknown[] = [ORDERS]) {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild({ dataTables: tables }));
    const n8n = memoryTables();
    const twins = (await prepareTestTables(db, job.id, n8n.keeper, NOW)).twins;
    recordCopy(db, job.id, OWN_COPY.id);
    n8n.workflows.push({ ...OWN_COPY, active: false, nodes: [hook(), ...twins.map((t, i) => ({ ...save(byId(t.id, t.name)), name: `Step ${i + 1}` }))] });
    for (const t of twins) {
      n8n.users[t.id] = usedBy(OWN_COPY);
      // What is in it by now: perhaps a real customer's row.
      n8n.rows.set(t.id, structuredClone(REAL_ROWS));
    }
    return { db, job, n8n, twins, twin: twins[0] };
  }
  const emptied = (n8n: Tables) => n8n.calls.filter((c) => c.startsWith("empty"));

  it("the owner switched the job's [TEST] copy on: its table is never emptied or tested with again", async () => {
    const { db, job, n8n, twin } = await withCopy();
    // While the copy is switched off it is the job's test copy, and the table is the office's.
    expect(await testTablesTaken(db, job.id, n8n.keeper, [twin], NOW)).toEqual([]);
    expect((await resetTestTables(db, job.id, n8n.keeper, [twin], NOW)).emptied).toEqual(["[TEST] Cafe Orders"]);
    n8n.rows.set(twin.id, structuredClone(REAL_ROWS));

    // The owner finishes the copy by hand and switches it on.
    n8n.workflows[0].active = true;
    const by = "\"[TEST] Cafe: orders\" (switched on)";
    const stop = { id: twin.id, name: "[TEST] Cafe Orders", taken: true, why: inUseWhy(by) };
    expect(await resetTestTables(db, job.id, n8n.keeper, [twin], LATER)).toEqual({ emptied: [], problems: [], stops: [stop] });
    expect(emptied(n8n)).toHaveLength(1); // only the one from before
    expect(n8n.rows.get(twin.id)).toEqual(REAL_ROWS);

    // Marked on the job's list for good: no longer a test table, and shown apart.
    const flow = getFlow(db, job.id);
    expect(flow.testTables).toEqual([{ id: twin.id, name: "[TEST] Cafe Orders", of: "Cafe Orders", at: NOW.toISOString(), inUse: { at: LATER.toISOString(), by: [by] } }]);
    expect(testTableIds(flow)).toEqual([]);
    expect(testTablesOf(flow)).toEqual([]);
    expect(testTablesUsed(flow)).toEqual([{ name: "[TEST] Cafe Orders", by: [by] }]);

    // Also when the app is switched off for a while, or gone: the rows in it are not the office's. n8n is not even asked.
    n8n.workflows.length = 0;
    delete n8n.users[twin.id];
    const asked = n8n.calls.length;
    expect(await testTablesTaken(db, job.id, n8n.keeper, [twin], LATER)).toEqual([stop]);
    expect((await resetTestTables(db, job.id, n8n.keeper, [twin], LATER)).stops).toEqual([stop]);
    expect(n8n.calls.slice(asked)).toEqual([]);

    // The job's next copy gets a test table of its own. The old one stays exactly as it is.
    const next = await prepareTestTables(db, job.id, n8n.keeper, LATER);
    const fresh = `[TEST] Cafe Orders - job ${job.id.slice(0, 4)}`;
    expect(next.twins.map((t) => t.name)).toEqual([fresh]);
    expect(next.twins[0].id).not.toBe(twin.id);
    expect(n8n.rows.get(twin.id)).toEqual(REAL_ROWS);
    expect(n8n.tables.find((t) => t.id === twin.id)).toMatchObject({ name: "[TEST] Cafe Orders", columns: ORDERS.columns });
    expect(testTablesOf(getFlow(db, job.id))).toEqual([fresh]);
    expect(testTablesUsed(getFlow(db, job.id))).toEqual([{ name: "[TEST] Cafe Orders", by: [by] }]);
    expect(emptied(n8n)).toHaveLength(1);
  });

  it("is seen when the next copy is made, too: the copy gets a new table, and the owner is told why", async () => {
    const { db, job, n8n, twin } = await withCopy();
    n8n.workflows[0].active = true;
    const r = await prepareTestTables(db, job.id, n8n.keeper, LATER);
    const fresh = `[TEST] Cafe Orders - job ${job.id.slice(0, 4)}`;
    expect(r.twins.map((t) => t.name)).toEqual([fresh]);
    expect(r.problems).toEqual([]);
    expect(r.notes).toEqual([
      `${inUseWhy("\"[TEST] Cafe: orders\" (switched on)")} This job gets a new test table.`,
      `The office made the test table "${fresh}" in your n8n (2 columns). In this job's test copies the Data Table steps use it instead of "Cafe Orders", so a test never touches a real table.`,
    ]);
    expect(emptied(n8n)).toEqual([]);
    expect(n8n.rows.get(twin.id)).toEqual(REAL_ROWS);
    // A copy made now points at the new table only.
    const c = copyOf(flowOf(save(byName("Cafe Orders"))), { tables: r.twins });
    expect(stepOf(c, "Save Order").parameters.dataTableId.value).toBe(r.twins[0].id);
  });

  it("counts every other use: a workflow that is switched on, one that is not a [TEST] copy, another [TEST] copy, whatever n8n names", async () => {
    const cases: Array<{ what: string; set: (n8n: Tables, t: TestTableTwin) => void; by: string }> = [
      { what: "another workflow, switched on", set: (n8n, t) => n8n.workflows.push({ id: "w2", name: "Cafe app", active: true, nodes: [save(byId(t.id))] }), by: "\"Cafe app\" (switched on)" },
      { what: "published, by n8n's newer flag", set: (n8n, t) => n8n.workflows.push({ id: "w2", name: "[TEST] Timesheet app", activeVersionId: "v9", nodes: [save(byId(t.id))] }), by: "\"[TEST] Timesheet app\" (switched on)" },
      { what: "another workflow, switched off", set: (n8n, t) => n8n.workflows.push({ id: "w2", name: "Cafe app", active: false, nodes: [save(byId(t.id))] }), by: "\"Cafe app\" (switched off)" },
      { what: "another [TEST] copy whose step on the table is on", set: (n8n, t) => n8n.workflows.push({ id: "w2", name: "[TEST] Cafe: orders (2)", active: false, nodes: [save(byId(t.id))] }), by: "\"[TEST] Cafe: orders (2)\" (switched off)" },
      { what: "an archived workflow", set: (n8n, t) => n8n.workflows.push({ id: "w2", name: "Old cafe app", isArchived: true, nodes: [save(byId(t.id))] }), by: "\"Old cafe app\" (archived)" },
      { what: "a step that names the table by its name only", set: (n8n) => n8n.workflows.push({ id: "w2", name: "Cafe app", active: true, nodes: [save(byName("[test] cafe orders"))] }), by: "\"Cafe app\" (switched on)" },
      { what: "a switched-on workflow whose step on the table is switched off", set: (n8n, t) => n8n.workflows.push({ id: "w2", name: "Cafe app", active: true, nodes: [save(byId(t.id), { disabled: true })] }), by: "\"Cafe app\" (switched on)" },
      {
        what: "a workflow n8n names, in which the office finds no step on the table",
        set: (n8n, t) => {
          n8n.workflows.push({ id: "w2", name: "[TEST] Picks its table by a formula", active: false, nodes: [save({ __rl: true, mode: "id", value: "={{ $json.table }}" })] });
          n8n.users[t.id] = usedBy(OWN_COPY, { id: "w2", name: "[TEST] Picks its table by a formula" });
        },
        by: "\"[TEST] Picks its table by a formula\" (switched off)",
      },
      { what: "something n8n names that is not a workflow", set: (n8n, t) => { n8n.users[t.id] = usedBy(OWN_COPY, { id: "agent1", name: "Orders helper", type: "agent" }); }, by: "\"Orders helper\" (agent)" },
      { what: "users this API key may not see", set: (n8n, t) => { n8n.users[t.id] = { ...usedBy(OWN_COPY), hidden: 2 }; }, by: "2 more that this API key may not see" },
    ];
    for (const c of cases) {
      const { db, job, n8n, twin } = await withCopy();
      c.set(n8n, twin);
      expect(await testTablesTaken(db, job.id, n8n.keeper, [twin], LATER), c.what).toEqual([{ id: twin.id, name: twin.name, taken: true, why: inUseWhy(c.by) }]);
      expect(getFlow(db, job.id).testTables![0].inUse, c.what).toEqual({ at: LATER.toISOString(), by: [c.by] });
      expect((await resetTestTables(db, job.id, n8n.keeper, [twin], LATER)).emptied, c.what).toEqual([]);
      expect(emptied(n8n), c.what).toEqual([]);
      expect(n8n.rows.get(twin.id), c.what).toEqual(REAL_ROWS);
    }
  });

  it("does not count the job's own switched-off copy, a copy whose steps on the table are all off, or a workflow that is gone", async () => {
    const cases: Array<{ what: string; set: (n8n: Tables, t: TestTableTwin) => void }> = [
      { what: "only the job's own copy", set: () => {} },
      {
        what: "a [TEST] copy in which every step on the table is switched off (a copy Hana made to try a fix)",
        set: (n8n, t) => {
          n8n.workflows.push({ id: "h1", name: "[TEST] [TEST] Cafe: orders", active: false, nodes: [save(byId(t.id), { disabled: true })] });
          n8n.users[t.id] = usedBy(OWN_COPY, { id: "h1", name: "[TEST] [TEST] Cafe: orders" });
        },
      },
      { what: "a copy n8n still names, but that was deleted", set: (n8n, t) => { n8n.users[t.id] = usedBy(OWN_COPY, { id: "old1", name: "[TEST] Cafe: orders" }); } },
      { what: "a workflow that uses another table", set: (n8n) => n8n.workflows.push({ id: "w2", name: "Roster app", active: true, nodes: [save(byId("tblShifts0000002", "Roster Shifts"))] }) },
      { what: "a workflow that names the job's REAL table", set: (n8n) => n8n.workflows.push({ id: "w2", name: "Cafe app", active: true, nodes: [save(byName("Cafe Orders"))] }) },
    ];
    for (const c of cases) {
      const { db, job, n8n, twin } = await withCopy();
      c.set(n8n, twin);
      expect(await testTablesTaken(db, job.id, n8n.keeper, [twin], LATER), c.what).toEqual([]);
      expect(getFlow(db, job.id).testTables![0].inUse, c.what).toBeUndefined();
      expect(await resetTestTables(db, job.id, n8n.keeper, [twin], LATER), c.what).toEqual({ emptied: ["[TEST] Cafe Orders"], problems: [], stops: [] });
      // The one n8n named but did not list was asked for by its ID, and n8n said it is not there.
      expect(n8n.calls.includes("workflow old1"), c.what).toBe(c.what.includes("deleted"));
    }
  });

  it("a deleted workflow n8n names is read by its ID, and is judged like any other when it is still there", async () => {
    const { db, job, n8n, twin } = await withCopy();
    n8n.users[twin.id] = usedBy(OWN_COPY, { id: "w7", name: "Cafe app" });
    // n8n's list of workflows does not show it, but it exists and is switched on.
    const client = { ...n8n.keeper, getWorkflow: async (id: string) => ({ id, name: "Cafe app", active: true, nodes: [save(byId(twin.id))] }) };
    expect(await testTablesTaken(db, job.id, client, [twin], LATER)).toEqual([{ id: twin.id, name: twin.name, taken: true, why: inUseWhy("\"Cafe app\" (switched on)") }]);
  });

  it("leaves a table alone when n8n cannot say what uses it, without marking it and without making another", async () => {
    const boom = (text: string, status?: number) => async () => { throw Object.assign(new Error(text), status ? { status } : {}); };
    const cases: Array<{ what: string; client: (n8n: Tables) => Tables["keeper"]; users?: boolean; why: string }> = [
      { what: "the list of workflows", client: (n8n) => ({ ...n8n.keeper, listWorkflows: boom("n8n did not answer within 20 seconds.") }), why: "n8n did not answer within 20 seconds" },
      { what: "n8n's own list of what uses the table", client: (n8n) => ({ ...n8n.keeper, dataTableUsers: boom("n8n returned HTTP 500.") }), why: "n8n returned HTTP 500" },
      { what: "a workflow n8n names but does not list", users: true, client: (n8n) => ({ ...n8n.keeper, getWorkflow: boom("n8n returned HTTP 502.", 502) }), why: "n8n returned HTTP 502" },
    ];
    for (const c of cases) {
      const { db, job, n8n, twin } = await withCopy();
      if (c.users) n8n.users[twin.id] = usedBy(OWN_COPY, { id: "old1", name: "[TEST] Cafe: orders" });
      const client = c.client(n8n);
      const stop = { id: twin.id, name: twin.name, taken: false, why: `The office could not check what else uses the test table "[TEST] Cafe Orders" (${c.why}), so it left the table alone.` };
      expect(await testTablesTaken(db, job.id, client, [twin], LATER), c.what).toEqual([stop]);
      expect(await resetTestTables(db, job.id, client, [twin], LATER), c.what).toEqual({ emptied: [], problems: [], stops: [stop] });
      expect(emptied(n8n), c.what).toEqual([]);
      expect(getFlow(db, job.id).testTables![0].inUse, c.what).toBeUndefined();
      // No copy is given a table that could not be checked, and no new one is made in its place.
      const r = await prepareTestTables(db, job.id, client, LATER);
      expect(r.twins, c.what).toEqual([]);
      expect(r.problems, c.what).toEqual([`${stop.why} The steps that use that table are switched off in this copy.`]);
      expect(n8n.calls.filter((x) => x.startsWith("create")), c.what).toHaveLength(1);
      // Asked again once n8n answers: it is the office's as before.
      expect(await testTablesTaken(db, job.id, n8n.keeper, [twin], LATER), c.what).toEqual([]);
      expect((await prepareTestTables(db, job.id, n8n.keeper, LATER)).twins.map((t) => t.id), c.what).toEqual([twin.id]);
    }
  });

  it("empties nothing when one of the copy's tables is in use: all or nothing", async () => {
    const { db, job, n8n, twins } = await withCopy([ORDERS, SETTINGS]);
    const [orders, settings] = twins;
    // Another workflow has started to use the settings table only.
    n8n.workflows.push({ id: "w2", name: "Cafe app", active: true, nodes: [save(byId(settings.id))] });
    const r = await resetTestTables(db, job.id, n8n.keeper, twins, LATER);
    expect(r.emptied).toEqual([]);
    expect(r.stops).toEqual([{ id: settings.id, name: "[TEST] Cafe Settings", taken: true, why: inUseWhy("\"Cafe app\" (switched on)", "[TEST] Cafe Settings") }]);
    expect(emptied(n8n)).toEqual([]);
    expect(n8n.rows.get(orders.id)).toEqual(REAL_ROWS);
    expect(n8n.rows.get(settings.id)).toEqual(REAL_ROWS);
    // The orders table is still the office's, and is emptied when it is asked for by itself.
    expect((await resetTestTables(db, job.id, n8n.keeper, [orders], LATER)).emptied).toEqual(["[TEST] Cafe Orders"]);
    expect(testTablesOf(getFlow(db, job.id))).toEqual(["[TEST] Cafe Orders"]);
    expect(testTablesUsed(getFlow(db, job.id))).toEqual([{ name: "[TEST] Cafe Settings", by: ["\"Cafe app\" (switched on)"] }]);
  });
});

// ---------- "Upload [TEST] copy" and "Send test" ----------

/** A stand-in for n8n: workflows in memory, the tables of `memoryTables`, and the runs given. */
function fakeN8n(o: { tables?: ReturnType<typeof memoryTables>; live?: (wf: N8nWorkflow) => N8nWorkflow; executions?: N8nExecution[]; logins?: Array<{ id: string; name: string; type: string }> } = {}) {
  const tables = o.tables ?? memoryTables();
  const created: N8nWorkflowInput[] = [];
  const store = new Map<string, N8nWorkflow>();
  const client = {
    ...tables.keeper,
    baseUrl: "https://n8n.example.test",
    workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
    async createWorkflow(input: N8nWorkflowInput, opts: { stripCredentials?: boolean } = {}) {
      const wf = toCreateBody(input, opts); // exactly what the real client would send
      const saved = { ...structuredClone(wf), id: `wf${created.length + 1}`, active: false } as unknown as N8nWorkflow;
      created.push(structuredClone(wf));
      store.set(saved.id, saved);
      return saved;
    },
    async getWorkflow(id: string) {
      const wf = store.get(id);
      if (!wf) throw new N8nError("n8n could not find that (HTTP 404).", 404);
      return o.live ? o.live(structuredClone(wf)) : structuredClone(wf);
    },
    // Every workflow this n8n holds, as the office's look at "what else uses a table" sees it.
    async listWorkflows() { return { data: [...store.values()].map((wf) => (o.live ? o.live(structuredClone(wf)) : structuredClone(wf))), nextCursor: null }; },
    async listCredentials() { return o.logins ?? []; },
    async deleteTestWorkflow(id: string) {
      // As the real client: only ever a switched-off workflow named [TEST].
      const wf = store.get(id);
      if (wf && (wf.active || !wf.name.startsWith("[TEST]"))) throw new N8nError(`Refused to delete workflow ${id}: it is not a switched-off [TEST] workflow.`);
      return store.delete(id);
    },
    async listExecutions() { return { data: o.executions ?? [] }; },
    async getExecution(id: string) { return (o.executions ?? []).find((e) => e.id === id)!; },
  } as unknown as N8nClient;
  return { client, created, store, tables };
}
const ran = (json: object) => [{ data: { main: [[{ json }]] } }];
const goodRun = (id = "7"): N8nExecution =>
  ({ id, status: "success", startedAt: new Date(Date.now() + 1000).toISOString(), data: { resultData: { runData: {
    "Order Webhook": ran({ body: { customer: "Test Customer", total: 12 } }), "Read Settings": ran({ setting: "token" }), "Save Order": ran({ id: 1, customer: "Test Customer" }),
  } } } }) as N8nExecution;
const fast = { sleep: async () => {}, tries: 2, sheet: null };

describe("\"Upload [TEST] copy\" and \"Send test\" (lib/n8n-jobs.ts)", () => {
  it("makes the job's test tables, points the copy at them, starts from clean tables, and keeps the list for the owner", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild());
    const f = fakeN8n();
    const tr = await createTestCopy(db, job.id, f.client, ME, undefined);
    const sent = f.created[0];

    expect(sent.name).toBe("[TEST] Cafe: orders");
    expect(stepOf(sent, "Save Order").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: "made000000000001", cachedResultName: "[TEST] Cafe Orders" });
    expect(stepOf(sent, "Read Settings").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: "made000000000002", cachedResultName: "[TEST] Cafe Settings" });
    expect(stepOf(sent, "Save Order").disabled).toBeUndefined();
    expect((sent.nodes as AnyNode[]).some((x) => x.name === TEST_NOTE)).toBe(true);
    expect(tr.switchedOff).toEqual([]);
    expect(tr.tables).toEqual([{ id: "made000000000001", name: "[TEST] Cafe Orders" }, { id: "made000000000002", name: "[TEST] Cafe Settings" }]);
    expect(tr.changes.join("\n")).toContain("The office made the test table \"[TEST] Cafe Orders\" in your n8n");
    expect(tr.changes).toContain('"Save Order": uses the test table "[TEST] Cafe Orders" for the test, not the real table.');
    // Read, made, then emptied: a fresh copy starts from clean tables. No other table is named to n8n.
    expect(f.tables.calls).toEqual(["list", "create [TEST] Cafe Orders", "create [TEST] Cafe Settings", "users made000000000001", "users made000000000002", "empty [TEST] Cafe Orders", "empty [TEST] Cafe Settings"]);
    // The secret is in the test table's first row, and in nothing the owner or the record is shown.
    const flow = getFlow(db, job.id);
    expect(f.tables.rows.get("made000000000002")![0]).toEqual({ setting: "token", value: flow.webhookSecret });
    expect(JSON.stringify([tr, flow.testTables])).not.toContain(flow.webhookSecret!);
    expect(testTablesOf(flow)).toEqual(["[TEST] Cafe Orders", "[TEST] Cafe Settings"]);

    // A second copy uses the same tables: none is made twice.
    await createTestCopy(db, job.id, f.client, ME, undefined);
    expect(f.tables.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(stepOf(f.created[1], "Save Order").parameters.dataTableId.value).toBe("made000000000001");
  });

  it("a happy-path test starts from clean test tables, and the results file lists them", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild());
    const f = fakeN8n({ executions: [goodRun()] });
    await createTestCopy(db, job.id, f.client, ME, undefined);
    f.tables.rows.set("made000000000001", [{ customer: "left by an earlier test", total: 1 }]);
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(String(url));
      // By the time the test is sent the table is clean again.
      expect(f.tables.rows.get("made000000000001")).toEqual([]);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl });
    expect(r).toMatchObject({ status: "pass", executionId: "7" });
    expect(calls).toHaveLength(1);
    const slug = getClient(db, getJob(db, job.id)!.client_id)!.slug;
    const md = fs.readFileSync(path.join(tmp, slug, job.id, "test-results.md"), "utf8");
    expect(md).toContain("## [TEST] data tables of this job\n- [TEST] Cafe Orders\n- [TEST] Cafe Settings\n");
    expect(md).toContain(TEST_TABLES_HINT);
  });

  it("refuses to send a test when the copy in n8n points a Data Table step at a real table", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild());
    // Somebody changed the copy in n8n: "Save Order" now points at a real table.
    const f = fakeN8n({ executions: [goodRun()], live: (wf) => { stepOf(wf as unknown as N8nWorkflowInput, "Save Order").parameters.dataTableId = byId("tblSettings00001", "Roster Settings"); return wf; } });
    await createTestCopy(db, job.id, f.client, ME, undefined);
    const emptied = f.tables.calls.filter((c) => c.startsWith("empty")).length;
    let sent = 0;
    const fetchImpl = (async () => { sent++; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    await expect(runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl })).rejects.toThrow(
      "could reach someone other than you or change real data:\n- \"Save Order\" (data table step) is switched on, and it does not use one of the office's own [TEST] tables.",
    );
    expect(sent).toBe(0);
    expect(f.tables.calls.filter((c) => c.startsWith("empty"))).toHaveLength(emptied); // nothing was emptied for a test that was not sent
  });

  it("a table on the copy's record that is not on the job's own list of test tables counts for nothing", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild());
    const f = fakeN8n({ executions: [goodRun()], live: (wf) => { stepOf(wf as unknown as N8nWorkflowInput, "Save Order").parameters.dataTableId = byId("tblSettings00001", "Roster Settings"); return wf; } });
    await createTestCopy(db, job.id, f.client, ME, undefined);
    // The copy's record was changed to name a real table as one of its test tables.
    const flow = getFlow(db, job.id);
    flow.testRun!.tables = [...flow.testRun!.tables!, { id: "tblSettings00001", name: "Roster Settings" }];
    setFlow(db, job.id, flow);
    const before = f.tables.calls.length;
    let sent = 0;
    const fetchImpl = (async () => { sent++; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    await expect(runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl })).rejects.toThrow("it does not use one of the office's own [TEST] tables");
    expect(sent).toBe(0);
    expect(f.tables.calls.slice(before)).toEqual([]);
    expect(f.tables.rows.get("tblSettings00001")).toBeUndefined(); // the stand-in's real table was never written to or emptied
  });

  it("after the owner switched the uploaded copy on, no test reaches its tables, and a fresh copy gets tables of its own", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild(), {}, QA_TWO);
    const tag = job.id.slice(0, 4);
    const f = fakeN8n({ executions: [goodRun()] });
    const tr = await createTestCopy(db, job.id, f.client, ME, undefined);
    let sent = 0;
    const fetchImpl = (async () => { sent++; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    const empties = () => f.tables.calls.filter((c) => c.startsWith("empty")).length;

    // A test that is not the main one does not empty the tables: it may build on what the main test wrote.
    const before = empties();
    expect((await runTest(db, job.id, f.client, ME, "second-order.json", { ...fast, fetchImpl })).status).toBe("pass");
    expect(empties()).toBe(before);
    expect(sent).toBe(1);

    // The copy becomes the owner's live app: real rows in its tables, and switched on.
    f.tables.rows.set("made000000000001", structuredClone(REAL_ROWS));
    f.store.get(tr.workflowId)!.active = true;
    const by = "\"[TEST] Cafe: orders\" (switched on)";
    for (const test of ["second-order.json", "happy-path.json"]) {
      await expect(runTest(db, job.id, f.client, ME, test, { ...fast, fetchImpl }), test).rejects.toThrow(/^Test not sent/);
    }
    expect(sent).toBe(1);
    expect(empties()).toBe(before);
    expect(f.tables.rows.get("made000000000001")).toEqual(REAL_ROWS);
    expect(testTablesOf(getFlow(db, job.id))).toEqual([]);
    expect(testTablesUsed(getFlow(db, job.id))).toEqual([{ name: "[TEST] Cafe Orders", by: [by] }, { name: "[TEST] Cafe Settings", by: [by] }]);

    // "Upload [TEST] copy" again: new tables for the new copy. The live one keeps its tables and is not deleted.
    const tr2 = await createTestCopy(db, job.id, f.client, ME, undefined);
    expect(tr2.tables!.map((t) => t.name)).toEqual([`[TEST] Cafe Orders - job ${tag}`, `[TEST] Cafe Settings - job ${tag}`]);
    expect(stepOf(f.created[1], "Save Order").parameters.dataTableId.value).toBe(tr2.tables![0].id);
    expect(tr2.tables![0].id).not.toBe("made000000000001");
    expect(f.store.get(tr.workflowId)).toMatchObject({ active: true });
    expect(stepOf(f.store.get(tr.workflowId) as unknown as N8nWorkflowInput, "Save Order").parameters.dataTableId.value).toBe("made000000000001");
    expect(tr2.changes.join("\n")).toContain("The previous [TEST] copy was not deleted");
    expect(f.tables.rows.get("made000000000001")).toEqual(REAL_ROWS);
    expect(f.tables.calls.filter((c) => c.startsWith("empty")).slice(before)).toEqual([`empty [TEST] Cafe Orders - job ${tag}`, `empty [TEST] Cafe Settings - job ${tag}`]);

    // The new copy is tested as usual, and the results file names the old tables apart: "do not delete".
    expect((await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl })).status).toBe("pass");
    const slug = getClient(db, getJob(db, job.id)!.client_id)!.slug;
    const md = fs.readFileSync(path.join(tmp, slug, job.id, "test-results.md"), "utf8");
    expect(md).toContain(`## [TEST] data tables of this job\n- [TEST] Cafe Orders - job ${tag}\n- [TEST] Cafe Settings - job ${tag}\n`);
    expect(md).toContain(`## Data tables that are no longer test tables: do not delete\n- [TEST] Cafe Orders: now used by ${by}\n- [TEST] Cafe Settings: now used by ${by}\n\n${USED_TABLES_HINT}`);
    expect(f.tables.rows.get("made000000000001")).toEqual(REAL_ROWS);
  });

  it("a table found in use only when it is about to be emptied is not given to the copy: its steps stay off", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild({ dataTables: [ORDERS] }));
    const f = fakeN8n();
    await createTestCopy(db, job.id, f.client, ME, undefined); // n8n is asked once about the table (before it is emptied)
    f.tables.rows.set("made000000000001", structuredClone(REAL_ROWS));
    // The second time a copy is made: free when the table is chosen (asked the 2nd time), in use a moment later (the 3rd).
    f.store.set("w9", { id: "w9", name: "Cafe app", active: true, nodes: [], connections: {}, settings: {} } as unknown as N8nWorkflow);
    let asked = 1;
    const client = { ...f.client, dataTableUsers: async () => (++asked > 2 ? usedBy({ id: "w9", name: "Cafe app" }) : { users: [], hidden: 0 }) } as unknown as N8nClient;
    const tr = await createTestCopy(db, job.id, client, ME, undefined);
    expect(asked).toBe(3);
    expect(tr.tables).toEqual([]);
    expect(tr.switchedOff).toEqual(["Read Settings", "Save Order"]); // "Read Settings" has no declared table in this build
    expect(stepOf(f.created[1], "Save Order")).toMatchObject({ disabled: true, parameters: { dataTableId: byName("Cafe Orders") } });
    expect(tr.changes).toContain(`${inUseWhy("\"Cafe app\" (switched on)")} The steps that use that table are switched off in this copy.`);
    expect(f.tables.rows.get("made000000000001")).toEqual(REAL_ROWS);
    expect(f.tables.calls.filter((c) => c.startsWith("empty"))).toHaveLength(1); // only the one for the first copy
  });

  it("says why a test was not sent: a table in use needs a fresh copy, one that could not be checked another try", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild({ dataTables: [ORDERS] }), {}, QA_TWO);
    const f = fakeN8n({ executions: [goodRun()] });
    await createTestCopy(db, job.id, f.client, ME, undefined);
    let sent = 0;
    const fetchImpl = (async () => { sent++; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    // n8n cannot say what uses the table: nothing is sent, nothing is marked.
    const down = { ...f.client, dataTableUsers: async () => { throw new Error("n8n returned HTTP 500."); } } as unknown as N8nClient;
    await expect(runTest(db, job.id, down, ME, "happy-path.json", { ...fast, fetchImpl })).rejects.toThrow(
      "Test not sent. The office could not check what else uses the test table \"[TEST] Cafe Orders\" (n8n returned HTTP 500), so it left the table alone. Try again in a minute.",
    );
    expect(testTablesOf(getFlow(db, job.id))).toEqual(["[TEST] Cafe Orders"]);
    // Another workflow uses it: nothing is sent, and the owner is told what to do.
    f.store.set("w2", { id: "w2", name: "Cafe app", active: true, nodes: [save(byId("made000000000001"))], connections: {}, settings: {} } as unknown as N8nWorkflow);
    await expect(runTest(db, job.id, f.client, ME, "second-order.json", { ...fast, fetchImpl })).rejects.toThrow(
      `Test not sent. ${inUseWhy("\"Cafe app\" (switched on)")} Upload a fresh [TEST] copy: it gets test tables of its own.`,
    );
    expect(sent).toBe(0);
    expect(f.tables.calls.filter((c) => c.startsWith("empty"))).toHaveLength(1); // only the one when the copy was made
  });

  it("a test cannot require a step the copy left off, and its result says the step was not tested", async () => {
    const db = openDb(":memory:");
    // The build declares only the settings table: "Save Order" has no test table and stays off.
    const job = jobWith(db, cafeBuild({ dataTables: [SETTINGS] }));
    const f = fakeN8n({ executions: [goodRun()] });
    const tr = await createTestCopy(db, job.id, f.client, ME, undefined);
    expect(tr.switchedOff).toEqual(["Save Order"]);
    expect(stepOf(f.created[0], "Save Order").notes).toContain(NO_TABLE);
    const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch });
    expect(r.status).toBe("pass");
    expect(r.message).toContain("Not tested, because the [TEST] copy has this step switched off (the reason is written on the step in n8n): \"Save Order\".");
  });

  it("keeps the owner's saved logins once the test questions are answered, and never assumes the answers", async () => {
    const logins = [{ id: "cred-cal", name: "Google Calendar account", type: "googleCalendarOAuth2Api" }, { id: "cred-slack", name: "Slack account", type: "slackOAuth2Api" }];
    const book = n("Book Pickup", "n8n-nodes-base.googleCalendar", { resource: "event", operation: "create", calendar: { __rl: true, mode: "id", value: "primary" } }, { typeVersion: 1.3, credentials: { googleCalendarOAuth2Api: { id: "cred-cal", name: "Google Calendar account" } }, ...safe });
    const tell = n("Tell Team", "n8n-nodes-base.slack", { resource: "message", operation: "post", channelId: { __rl: true, mode: "id", value: "C111", cachedResultName: "orders" }, text: "New order" }, { typeVersion: 2.3, credentials: { slackOAuth2Api: { id: "cred-slack", name: "Slack account" } }, ...safe });
    const build = cafeBuild({ workflow: cafeWorkflow(book, tell) });
    expect(validateWorkflows({ workflow: build.workflow as never, errorWorkflow: null }, loadCatalog()).checks.filter((c) => !c.passed).map((c) => c.label)).toEqual([]);

    // Nobody answered the two questions yet: the logins are kept, but nothing is written and nobody is messaged.
    const db = openDb(":memory:");
    const job = jobWith(db, build);
    const f = fakeN8n({ logins });
    const tr = await createTestCopy(db, job.id, f.client, ME, undefined);
    expect([...tr.switchedOff!].sort()).toEqual(["Book Pickup", "Tell Team"]);
    expect(tr.todo).toEqual([]); // no "pick a credential by hand": the copy can start
    expect(stepOf(f.created[0], "Book Pickup").credentials).toEqual({ googleCalendarOAuth2Api: { id: "cred-cal", name: "Google Calendar account" } });
    expect(stepOf(f.created[0], "Book Pickup").notes).toContain("test records were not allowed for this job");
    expect(stepOf(f.created[0], "Tell Team").parameters.channelId.value).toBe("C111"); // untouched, and off

    // The owner's answers (asked once per job by "Test and fix"): test records allowed, and a test channel.
    setFlow(db, job.id, { ...getFlow(db, job.id), testSetup: { answeredAt: NOW.toISOString(), allowWrites: true, testChannels: [SLACK_TEST] } });
    const tr2 = await createTestCopy(db, job.id, f.client, ME, undefined);
    expect(tr2.switchedOff).toEqual([]);
    expect(stepOf(f.created[1], "Book Pickup").disabled).toBeUndefined();
    expect(stepOf(f.created[1], "Tell Team").parameters.channelId).toEqual(SLACK_TEST.value);
    expect(stepOf(f.created[1], "Tell Team").credentials).toEqual({ slackOAuth2Api: { id: "cred-slack", name: "Slack account" } });
  });
});

// ---------- "Test and fix" ----------

describe("\"Test and fix\" uses the job's test tables (lib/self-fix/loop.ts)", () => {
  /** A stand-in for n8n as the loop needs it: workflows, tables, and runs the office starts itself. */
  function office(tables = memoryTables()) {
    const workflows = new Map<string, N8nWorkflow>();
    const runs = new Map<string, N8nExecution>();
    const log = { created: [] as string[], updated: [] as string[], started: 0, emptiedBeforeRun: [] as string[][] };
    let ids = 0;
    const client = {
      ...tables.keeper,
      baseUrl: "https://n8n.example.test",
      workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
      listCredentials: async () => [],
      createWorkflow: async (wf: N8nWorkflowInput) => {
        const id = `t${++ids}`;
        workflows.set(id, { ...structuredClone(wf), id, active: false, activeVersionId: null, versionId: `v${id}` } as unknown as N8nWorkflow);
        log.created.push(id);
        return workflows.get(id)!;
      },
      getWorkflow: async (id: string) => {
        const wf = workflows.get(id);
        if (!wf) throw new N8nError("n8n could not find that (HTTP 404).", 404);
        return structuredClone(wf);
      },
      updateTestWorkflow: async (id: string, wf: N8nWorkflowInput) => {
        // As the real client: only ever a switched-off workflow named [TEST].
        const now = workflows.get(id);
        if (!now) throw new N8nError("n8n could not find that (HTTP 404).", 404);
        if (now.active || !now.name.startsWith("[TEST]")) throw new N8nError(`Refused to change workflow ${id}: it is not a switched-off [TEST] workflow.`);
        workflows.set(id, { ...structuredClone(wf), id, active: false, activeVersionId: null } as unknown as N8nWorkflow);
        log.updated.push(id);
        return workflows.get(id)!;
      },
      deleteTestWorkflow: async (id: string) => {
        const wf = workflows.get(id);
        if (wf && (wf.active || !wf.name.startsWith("[TEST]"))) throw new N8nError(`Refused to delete workflow ${id}: it is not a switched-off [TEST] workflow.`);
        return workflows.delete(id);
      },
      listWorkflows: async () => ({ data: [...workflows.values()].map((wf) => structuredClone(wf)), nextCursor: null }),
      getExecution: async (id: string) => runs.get(id)!,
    } as unknown as N8nClient;
    const mcp = {
      callTool: async (name: string) => {
        if (name !== "execute_workflow") throw new Error(`unexpected tool ${name}`);
        log.started++;
        log.emptiedBeforeRun.push(tables.calls.filter((c) => c.startsWith("empty")));
        const id = String(100 + log.started);
        runs.set(id, goodRun(id));
        return { executionId: id };
      },
    };
    return { client, mcp, workflows, log, tables };
  }
  const noModel: ModelStreamer = { async stream(): Promise<FinalMessage> { throw new Error("no paid call is expected in this test"); } };
  const answered = { testAsk: { askedAt: "x", writes: [], messages: [] }, testSetup: { answeredAt: "x", allowWrites: false, testChannels: [] } };
  const deps = (o: ReturnType<typeof office>) => ({ client: o.client, mcp: o.mcp as never, ownerEmail: ME, sheet: null, tools: null, sleep: async () => {}, waitTries: 2 });

  it("makes them, runs the copy on them, empties them once per pass, and lists them in its report", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild(), answered, QA_TWO);
    const o = office();
    const state = await runSelfFix(db, job.id, noModel, deps(o));

    expect(state.status).toBe("passed");
    expect(state.tries.map((t) => [t.test, t.status])).toEqual([["happy-path.json", "pass"], ["second-order.json", "pass"]]);
    const copy = o.workflows.get(o.log.created[0])!;
    expect(copy.name).toBe("[TEST] Cafe: orders");
    expect(stepOf(copy as unknown as N8nWorkflowInput, "Save Order").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: "made000000000001", cachedResultName: "[TEST] Cafe Orders" });
    expect(stepOf(copy as unknown as N8nWorkflowInput, "Read Settings").parameters.dataTableId.value).toBe("made000000000002");
    expect(state.notTested).toEqual([]);
    // Made once; emptied before the first run of the pass and not again before the second (the second test may need
    // what the first one wrote).
    const emptied = ["empty [TEST] Cafe Orders", "empty [TEST] Cafe Settings"];
    expect(o.tables.calls).toEqual(["list", "create [TEST] Cafe Orders", "create [TEST] Cafe Settings", "users made000000000001", "users made000000000002", ...emptied]);
    expect(o.log.started).toBe(2);
    expect(o.log.emptiedBeforeRun).toEqual([emptied, emptied]);

    // The owner's rule: the list is in the job's report.
    const flow = getFlow(db, job.id);
    expect(flow.testRun).toMatchObject({ auto: true, tables: [{ id: "made000000000001", name: "[TEST] Cafe Orders" }, { id: "made000000000002", name: "[TEST] Cafe Settings" }] });
    expect(state.testTables).toEqual({ names: ["[TEST] Cafe Orders", "[TEST] Cafe Settings"], notes: [] });
    const reports = listRuns(db, job.id).filter((r) => r.agent_id === "rosa" && r.output_md?.startsWith("# Test and fix"));
    expect(reports).toHaveLength(1);
    const report = reports[0].output_md!;
    expect(report).toBe(selfFixReportMd(state));
    expect(report).toContain("## [TEST] data tables of this job\n- [TEST] Cafe Orders\n- [TEST] Cafe Settings\n");
    expect(report).toContain("The office never deletes a table");
    expect(report).not.toContain(flow.webhookSecret!);

    // The next go finds them on the job's list: none is made twice, and they are emptied again.
    const second = await runSelfFix(db, job.id, noModel, deps(o));
    expect(second.status).toBe("passed");
    expect(o.tables.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(o.tables.calls.filter((c) => c.startsWith("empty"))).toHaveLength(4);
    expect(o.log.started).toBe(4);
    expect(o.log.created).toHaveLength(1); // the same copy, updated in place
  });

  it("refuses to start a test when the copy in n8n points a Data Table step at a real table", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild(), answered);
    const o = office();
    const get = o.client.getWorkflow.bind(o.client);
    // Somebody changed the copy in n8n after the office made it.
    (o.client as unknown as { getWorkflow: (id: string) => Promise<N8nWorkflow> }).getWorkflow = async (id: string) => {
      const wf = await get(id);
      const stepNow = (wf.nodes as AnyNode[]).find((x) => x.name === "Save Order");
      if (stepNow && wf.name.startsWith("[TEST]") && o.log.created.length) stepNow.parameters.dataTableId = byId("tblSettings00001", "Roster Settings");
      return wf;
    };
    const state = await runSelfFix(db, job.id, noModel, deps(o));
    expect(state.status).toBe("failed");
    expect(state.summary).toContain("\"Save Order\" (data table step) is switched on, and it does not use one of the office's own [TEST] tables.");
    expect(o.log.started).toBe(0);
    expect(o.tables.calls.some((c) => c.startsWith("empty"))).toBe(false); // nothing was emptied for a test that did not start
  });

  it("leaves the tables of a copy the owner switched on alone, and goes on with a fresh copy and tables of its own", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild(), answered);
    const tag = job.id.slice(0, 4);
    const o = office();
    expect((await runSelfFix(db, job.id, noModel, deps(o))).status).toBe("passed");
    const first = o.log.created[0];
    // The owner makes that copy the live app: real rows, switched on.
    o.tables.rows.set("made000000000001", structuredClone(REAL_ROWS));
    o.workflows.get(first)!.active = true;
    const before = o.tables.calls.filter((c) => c.startsWith("empty")).length;

    const state = await runSelfFix(db, job.id, noModel, deps(o));
    expect(state.status).toBe("passed");
    // A fresh copy: the one that is switched on is never changed.
    expect(o.log.created).toHaveLength(2);
    expect(o.log.updated).toEqual([]);
    expect(o.workflows.get(first)).toMatchObject({ active: true, name: "[TEST] Cafe: orders" });
    expect(stepOf(o.workflows.get(first) as unknown as N8nWorkflowInput, "Save Order").parameters.dataTableId.value).toBe("made000000000001");
    const fresh = o.workflows.get(o.log.created[1]) as unknown as N8nWorkflowInput;
    expect(stepOf(fresh, "Save Order").parameters.dataTableId.cachedResultName).toBe(`[TEST] Cafe Orders - job ${tag}`);
    expect(stepOf(fresh, "Read Settings").parameters.dataTableId.cachedResultName).toBe(`[TEST] Cafe Settings - job ${tag}`);
    // Only the new tables were emptied; the live app's rows are as they were.
    expect(o.tables.calls.filter((c) => c.startsWith("empty")).slice(before)).toEqual([`empty [TEST] Cafe Orders - job ${tag}`, `empty [TEST] Cafe Settings - job ${tag}`]);
    expect(o.tables.rows.get("made000000000001")).toEqual(REAL_ROWS);
    // The report lists the new ones as test tables, and the old ones apart with "do not delete".
    const by = ["\"[TEST] Cafe: orders\" (switched on)"];
    expect(state.testTables).toEqual({
      names: [`[TEST] Cafe Orders - job ${tag}`, `[TEST] Cafe Settings - job ${tag}`], notes: [],
      used: [{ name: "[TEST] Cafe Orders", by }, { name: "[TEST] Cafe Settings", by }],
    });
    const report = selfFixReportMd(state);
    expect(report).toContain(`## [TEST] data tables of this job\n- [TEST] Cafe Orders - job ${tag}\n- [TEST] Cafe Settings - job ${tag}\n`);
    expect(report).toContain(`## Data tables that are no longer test tables: do not delete\n- [TEST] Cafe Orders: now used by ${by[0]}\n- [TEST] Cafe Settings: now used by ${by[0]}\n\n${USED_TABLES_HINT}`);
  });

  it("starts no test, and empties nothing, when a table is found in use at the start of a pass", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild(), answered);
    const o = office();
    // A workflow that n8n will name as a user of the two test tables, but only from the moment the second go's
    // tests are about to start (in which the office itself finds no step on them).
    o.workflows.set("w9", { id: "w9", name: "Cafe app", active: true, nodes: [], connections: {}, settings: {} } as unknown as N8nWorkflow);
    let asked = 0;
    const firstTwo = ["made000000000001", "made000000000002"];
    (o.client as unknown as { dataTableUsers: (id: string) => Promise<N8nTableUsers> }).dataTableUsers = async (id) =>
      (++asked > 4 && firstTwo.includes(id) ? usedBy({ id: "w9", name: "Cafe app" }) : { users: [], hidden: 0 });

    expect((await runSelfFix(db, job.id, noModel, deps(o))).status).toBe("passed"); // asked twice, before the first test
    expect(asked).toBe(2);
    o.tables.rows.set("made000000000001", structuredClone(REAL_ROWS));
    const emptied = o.tables.calls.filter((c) => c.startsWith("empty")).length;

    // Second go: free when the copy is made (asked 3 and 4), in use when the pass is about to start (5 and 6).
    const state = await runSelfFix(db, job.id, noModel, deps(o));
    expect(state.status).toBe("failed");
    expect(state.summary).toContain(`Test not started. ${inUseWhy("\"Cafe app\" (switched on)")}`);
    expect(state.summary).toContain('Press "Test and fix" again: the copy gets test tables of its own.');
    expect(o.log.started).toBe(1); // only the test of the first go
    expect(o.tables.calls.filter((c) => c.startsWith("empty"))).toHaveLength(emptied);
    expect(o.tables.rows.get("made000000000001")).toEqual(REAL_ROWS);
    expect(state.testTables!.used!.map((u) => u.name)).toEqual(["[TEST] Cafe Orders", "[TEST] Cafe Settings"]);

    // Pressing again: tables of its own, and the tests run.
    const third = await runSelfFix(db, job.id, noModel, deps(o));
    expect(third.status).toBe("passed");
    expect(third.testTables!.names).toEqual([`[TEST] Cafe Orders - job ${job.id.slice(0, 4)}`, `[TEST] Cafe Settings - job ${job.id.slice(0, 4)}`]);
    expect(o.tables.rows.get("made000000000001")).toEqual(REAL_ROWS);
  });

  it("leaves a step without a test table off, says it was not tested, and counts the limit", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild({ dataTables: [SETTINGS] }), answered);
    const o = office();
    const state = await runSelfFix(db, job.id, noModel, deps(o));
    expect(state.status).toBe("passed");
    expect(state.notTested).toEqual([`"Save Order": switched off for the test (${NO_TABLE}).`]);
    expect(state.cantDo).toContain(KNOWN.table_step_off.title);
    expect(state.summary).toContain("1 step was left off for safety and not tested");
    const copy = o.workflows.get(o.log.created[0])! as unknown as N8nWorkflowInput;
    expect(stepOf(copy, "Save Order")).toMatchObject({ disabled: true, notesInFlow: true });
  });

  it("tests through one entry point: every other one is off with its reason, reported as not tested, and counted", async () => {
    const db = openDb(":memory:");
    const base = cafeWorkflow();
    // A second way in: its own webhook, which joins the same steps.
    const twoWays = {
      ...base,
      nodes: [...base.nodes, n("Cancel Webhook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "cancel" }, { typeVersion: 2.2 })],
      connections: { ...base.connections, "Cancel Webhook": { main: [[{ node: "Read Settings", type: "main", index: 0 }]] } },
    };
    const job = jobWith(db, cafeBuild({ workflow: twoWays }), answered);
    const o = office();
    const state = await runSelfFix(db, job.id, noModel, deps(o));
    expect(state.status).toBe("passed");
    expect(state.notTested).toEqual(['"Cancel Webhook": extra trigger switched off for the test.']);
    expect(state.cantDo).toContain(KNOWN.other_entry_off.title);
    expect(KNOWN.other_entry_off.upgrade).toContain("every entry point is run at least once");
    // The reason is on the step itself in n8n, and the first entry point is the one that stays on.
    const copy = o.workflows.get(o.log.created[0])! as unknown as N8nWorkflowInput;
    expect(stepOf(copy, "Cancel Webhook")).toMatchObject({ disabled: true, notesInFlow: true });
    expect(String(stepOf(copy, "Cancel Webhook").notes)).toContain("it is another way to start this workflow");
    expect(stepOf(copy, "Order Webhook").disabled).toBeUndefined();
  });

  it("says in the report when a test table could not be emptied, and goes on", async () => {
    const db = openDb(":memory:");
    const job = jobWith(db, cafeBuild(), answered);
    const o = office(memoryTables({ failEmpty: (name) => (name.includes("Orders") ? "n8n refused the API key (HTTP 403)." : null) }));
    const state = await runSelfFix(db, job.id, noModel, deps(o));
    expect(state.status).toBe("passed");
    expect(state.testTables!.notes).toEqual(["The test table \"[TEST] Cafe Orders\" could not be emptied before the tests (n8n refused the API key (HTTP 403)), so it may still hold rows of earlier tests."]);
    expect(selfFixReportMd(state)).toContain("## What went wrong with a test table\n- The test table \"[TEST] Cafe Orders\" could not be emptied before the tests");
  });
});

// ---------- the list, wherever the owner reads about the job ----------

describe("every [TEST] table the office made is shown to the owner, who deletes old ones by hand", () => {
  it("the words are the same in both offices and in every report", () => {
    expect(testTablesLine([])).toBeNull();
    expect(testTablesLine(undefined)).toBeNull();
    expect(testTablesLine(["[TEST] Cafe Orders"])).toBe(`Test table the office made in your n8n for this job: “[TEST] Cafe Orders”. ${TEST_TABLES_HINT}`);
    expect(testTablesLine(["[TEST] A", "[TEST] B"])).toBe(`Test tables the office made in your n8n for this job: “[TEST] A”, “[TEST] B”. ${TEST_TABLES_HINT}`);
    expect(TEST_TABLES_HINT).toContain("The office never deletes a table");
    expect(TEST_TABLES_HINT).toContain("delete them yourself in n8n (the “Data tables” tab of your project)");
    expect(testTablesMd([])).toEqual([]);
    expect(testTablesMd(["[TEST] A"])).toEqual(["## [TEST] data tables of this job", "- [TEST] A", "", TEST_TABLES_HINT, ""]);
    // A table another workflow uses now is never among the ones to delete: it is said apart, with "do not delete".
    const used = [{ name: "[TEST] B", by: ["\"Cafe app\" (switched on)"] }];
    expect(testTablesLine([], used)).toBe(`“[TEST] B” is now used by "Cafe app" (switched on). ${USED_TABLES_HINT}`);
    expect(testTablesLine(["[TEST] A"], used)).toBe(`Test table the office made in your n8n for this job: “[TEST] A”. ${TEST_TABLES_HINT} “[TEST] B” is now used by "Cafe app" (switched on). ${USED_TABLES_HINT}`);
    expect(testTablesLine(["[TEST] A"], [])).toBe(testTablesLine(["[TEST] A"]));
    expect(USED_TABLES_HINT).toContain("the office no longer empties it or tests with it");
    expect(USED_TABLES_HINT).toContain("Do not delete it while that workflow needs it.");
    expect(testTablesMd([], used)).toEqual(["## Data tables that are no longer test tables: do not delete", "- [TEST] B: now used by \"Cafe app\" (switched on)", "", USED_TABLES_HINT, ""]);
    expect(testTablesMd(["[TEST] A"], used).slice(0, 5)).toEqual(testTablesMd(["[TEST] A"]));
    // What the card says before the first copy exists.
    expect(copyIntro(true)).toContain("It keeps your saved logins.");
    expect(copyIntro(true)).toContain("Data Table steps use this job's own [TEST] tables, never a real one.");
    expect(copyIntro(true)).toContain("the reason is written on the step and in a note at the top of the copy");
    expect(copyIntro(true)).toContain("Google Sheets steps use your test sheet.");
    expect(copyIntro(false)).toContain("Set TEST_SHEET_ID in .env");
    expect(src("lib/save-words.ts")).not.toMatch(/^import /m);
  });

  it("the job's state gives their names, and both cards show the same line", () => {
    expect(src("app/api/jobs/[id]/state/route.ts")).toContain("testTables: testTablesOf(flow),");
    expect(src("app/api/jobs/[id]/state/route.ts")).toContain("testTablesUsed: testTablesUsed(flow),");
    for (const card of ["components/N8nPanels.tsx", "components/studio/Work.tsx"]) {
      const text = src(card);
      expect(text, card).toContain("const testTables = testTablesLine(live.testTables, live.testTablesUsed);");
      expect(text, card).toContain("{testTables && <p");
      expect(text, card).toContain("{copyIntro(live.testSheetSet)}");
    }
  });

  it("the go-live list and the loop's report name them; a table the owner deleted is no longer shown", () => {
    const flow = {
      ...getFlow(openDb(":memory:"), "none"),
      testTables: [
        { id: "a", name: "[TEST] Cafe Orders", of: "Cafe Orders", at: NOW.toISOString() },
        { id: "b", name: "[TEST] Cafe Settings", of: "Cafe Settings", at: NOW.toISOString(), gone: LATER.toISOString() },
      ],
    } as JobFlowState;
    const list = goLiveList({ build: cafeBuild() as never, qa: null, flow, url: null, errorUrl: null, applied: true, wasLive: false, withoutLogin: [] });
    const line = list.find((x) => x.includes("[TEST] Cafe Orders"))!;
    expect(line).toBe("The office's tests used a data table of their own in your n8n, never a real one: \"[TEST] Cafe Orders\". The office never deletes a table. When you no longer test this job, delete it yourself (n8n: the \"Data tables\" tab of your project).");
    expect(list.join(" ")).not.toContain("[TEST] Cafe Settings");
    expect(testTablesOf(flow)).toEqual(["[TEST] Cafe Orders"]);
    // One that a workflow uses now is never on the "delete it yourself" line: it gets its own line, "do not delete".
    const taken = { ...flow, testTables: [...flow.testTables!, { id: "c", name: "[TEST] Cafe Stock", of: "Cafe Stock", at: NOW.toISOString(), inUse: { at: LATER.toISOString(), by: ["\"Cafe app\" (switched on)"] } }] } as JobFlowState;
    const withTaken = goLiveList({ build: cafeBuild() as never, qa: null, flow: taken, url: null, errorUrl: null, applied: true, wasLive: false, withoutLogin: [] });
    expect(withTaken).toContain(line);
    expect(withTaken).toContain("The data table \"[TEST] Cafe Stock\" was made for the office's tests, but it is now used by \"Cafe app\" (switched on). It may hold real data: the office no longer empties it or tests with it. Do not delete it while that workflow needs it.");
    expect(withTaken.filter((x) => x.includes("[TEST] Cafe Stock"))).toHaveLength(1);
    // A job without test tables says nothing about them.
    expect(goLiveList({ build: cafeBuild() as never, qa: null, flow: { ...flow, testTables: [] }, url: null, errorUrl: null, applied: true, wasLive: false, withoutLogin: [] }).join(" ")).not.toContain("data table");

    const report = selfFixReportMd({ status: "passed", startedAt: NOW.toISOString(), finishedAt: LATER.toISOString(), spentUsd: 0, limitUsd: 1.5, now: "", tries: [], ownerSteps: [], notTested: [], summary: "All 1 test pass in n8n.", testTables: { names: ["[TEST] Cafe Orders"], notes: [] } });
    expect(report).toContain("## [TEST] data tables of this job\n- [TEST] Cafe Orders\n\n" + TEST_TABLES_HINT);
    expect(selfFixReportMd({ status: "passed", startedAt: NOW.toISOString(), finishedAt: LATER.toISOString(), spentUsd: 0, limitUsd: 1.5, now: "", tries: [], ownerSteps: [], notTested: [], summary: "ok" })).not.toContain("data tables of this job");
  });
});

// ---------- who may touch a table, and how ----------

describe("guards: the office's own test tables, and nothing else", () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(rel);
      return /\.(ts|tsx|mts)$/.test(e.name) ? [rel] : [];
    });
  const files = ["lib", "app", "components", "scripts"].flatMap(walk);
  const using = (pattern: RegExp) => files.filter((f) => pattern.test(src(f))).sort();

  it("test tables are made and emptied only where a test copy is made or a test pass starts", () => {
    expect(using(/\bprepareTestTables\(/)).toEqual(["lib/handover/setup.ts", "lib/n8n-jobs.ts", "lib/self-fix/loop.ts"]);
    expect(using(/\bresetTestTables\(/)).toEqual(["lib/handover/setup.ts", "lib/n8n-jobs.ts", "lib/self-fix/loop.ts"]);
    expect(using(/\.emptyTestTable\(/)).toEqual(["lib/handover/setup.ts"]);
    expect(using(/\.createDataTable\(/)).toEqual(["lib/handover/setup.ts"]);
    // Only the n8n client knows n8n's address for tables, and it has no way to delete one or to read a row.
    expect(using(/\/data-tables/)).toEqual(["lib/n8n-client.ts"]);
    const client = src("lib/n8n-client.ts");
    expect(client).not.toMatch(/"DELETE", [`"]\/data-tables\/\$\{encodeURIComponent\(id\)\}[`"]/);
    expect(client).not.toMatch(/"GET", [`"][^`"]*\/rows/);
  });

  it("emptying goes through the job's own list, and the names agree everywhere", () => {
    const setup = src("lib/handover/setup.ts");
    // The one call: a table found on the job's list, under the name on that list.
    expect(setup.split(".emptyTestTable(").length - 1).toBe(1);
    expect(setup).toContain("await client.emptyTestTable(entry.id, entry.name, withSecret(rows, secret))");
    expect(setup).toContain("const entry = list.find((x) => x.id === t.id && x.name === t.name && !x.gone);");
    expect(setup).toContain("if (!entry || !entry.name.startsWith(TEST_TABLE_PREFIX)) {");
    // And never before every one of them was asked about: all or nothing.
    expect(setup.indexOf("out.stops = await testTablesTaken(db, jobId, client, mine, now);")).toBeGreaterThan(0);
    expect(setup.indexOf("out.stops = await testTablesTaken(db, jobId, client, mine, now);")).toBeLessThan(setup.indexOf("await client.emptyTestTable("));
    expect(setup).toContain("if (out.stops.length) return out;");
    // The office names its test tables the same way in the client and in the check.
    expect(TEST_TABLE_PREFIX).toBe("[TEST] ");
    expect(src("lib/n8n-client.ts")).toContain('const TEST_TABLE_NAME = "[TEST] ";');
    // Making tables and test tables never touches a workflow and never starts a run.
    expect(setup).not.toMatch(/execute_workflow|startTestRun|updateWorkflow|createWorkflow|deleteTestWorkflow|archiveWorkflow|callTool|"POST"|"PUT"|"DELETE"|"PATCH"/);
  });

  it("every caller checks the copy in n8n against the job's own test tables before a run", () => {
    const jobs = src("lib/n8n-jobs.ts");
    expect(jobs).toContain("testTables: copyTables.map((t) => t.id)");
    expect(jobs).toContain("const copyTables = (tr.tables ?? []).filter((t) => own.includes(t.id));");
    const loop = src("lib/self-fix/loop.ts");
    expect(loop).toContain("testTables: twins.map((x) => x.id).filter((id) => ownTables.includes(id))");
    // The tables are emptied after the copy was found safe, and only at the start of a pass.
    expect(loop.indexOf("const unsafe = unsafeNodes(live")).toBeLessThan(loop.indexOf("await resetTestTables(db, jobId, deps.client, twins)"));
    expect(loop).toContain("if (firstOfPass && twins.length)");
    // Hana's copies are checked without any test table: a Data Table step may never be on in them.
    expect(src("lib/hana/fix.ts")).toContain("unsafeNodes(liveCopy, ownerEmail, { sheet: t.sheetTab ? sheet : undefined, mustStayOff: t.switchedOff })");
  });
});
