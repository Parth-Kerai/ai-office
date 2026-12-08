import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadJobFiles } from "@/lib/agents/team";
import { listCantDo } from "@/lib/cant-do";
import { createClient, createJob, getFlow, insertRun, openDb, setFlow, updateJob, type DB, type JobFlowState } from "@/lib/db";
import { buildTables, useHandoverTools, useTableSource } from "@/lib/handover/run";
import { checkAgain, prepareSave, stillOpen } from "@/lib/handover/save";
import { prepareTestTables, setUpTables } from "@/lib/handover/setup";
import { COLUMN_TYPES, columnKind, openTableText, planTables, tablesFromSteps, tablesOf, type DeclaredTable } from "@/lib/handover/tables";
import { DataTableSchema, type Build } from "@/lib/schemas/team";
import { TABLES, byName, fakeN8nWithTables, memoryTables, tableBuild, tableStep } from "./tables-fixtures";

/**
 * A data table the build does not declare (the owner's request of 2026-12-08,
 * "Fix it for ALL jobs, old and new"). A job built before Kai declared tables
 * named the table "Processed Emails" in five steps and listed its eleven
 * columns in one of them. "Check again" put five things on the owner's list
 * and told the owner to make the table by hand.
 *
 * The office now reads such a table from the build's own steps, and it then
 * counts like a declared one: one rule for every job. Nothing is guessed: a
 * table the steps do not fully describe stays the owner's, as ONE line that
 * says what is missing.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-steps-"));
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

/** The eleven columns of the real case, with the kind the writing step gave each. */
const COLUMNS: Array<[string, string]> = [
  ["messageId", "string"], ["threadId", "string"], ["loggedAt", "date"], ["receivedAt", "date"], ["fromAddress", "string"], ["subject", "string"],
  ["category", "string"], ["dedupeKey", "string"], ["actionTaken", "string"], ["aiFallback", "boolean"], ["isAutomated", "boolean"],
];
const AS_DECLARED = COLUMNS.map(([name, type]) => ({ name, type }));
/** One column of a writing step's own column list, with every field n8n's Data Table step puts there. */
const field = (id: string, type?: unknown) => ({ id, displayName: id, required: false, defaultMatch: false, display: true, ...(type === undefined ? {} : { type }), readOnly: false, removed: false });
const match = (keyName: string) => ({ keyName, keyValue: `={{ $json.${keyName} }}` });
const mapped = (columns: Array<[string, unknown]>, schema = true) => ({
  mappingMode: "defineBelow",
  value: Object.fromEntries(columns.map(([c]) => [c, `={{ $json.${c} }}`])),
  ...(schema ? { schema: columns.map(([c, t]) => field(c, t)) } : {}),
});

const FIVE = ["Skip Already Processed", "Is Repeat Issue", "Is New Issue", "Log Processed Email", "Get Last 24h Log"];
/** The five steps of the real case: three ask whether a row is there, one writes a row, one reads the last day's rows. */
const fiveSteps = (table: unknown = byName("Processed Emails"), columns: unknown = mapped(COLUMNS)) => [
  tableStep(FIVE[0], "rowNotExists", { dataTableId: table, filters: { conditions: [match("messageId")] } }),
  tableStep(FIVE[1], "rowExists", { dataTableId: table, filters: { conditions: [match("dedupeKey")] } }, 440),
  tableStep(FIVE[2], "rowNotExists", { dataTableId: table, filters: { conditions: [match("dedupeKey")] } }, 660),
  tableStep(FIVE[3], "insert", { dataTableId: table, columns }, 880),
  tableStep(FIVE[4], "get", { dataTableId: table, filters: { conditions: [{ keyName: "loggedAt", condition: "gte", keyValue: "={{ $now.minus({ hours: 24 }).toISO() }}" }] } }, 1100),
];
/** A build made before Kai declared tables: it has no "dataTables" at all. */
const oldBuild = (nodes: Array<Record<string, unknown>> = fiveSteps(), over: Record<string, unknown> = {}): Build => {
  const b = tableBuild(nodes, over) as unknown as Record<string, unknown>;
  if (!("dataTables" in over)) delete b.dataTables;
  return b as unknown as Build;
};
const nodeOf = (b: Build, name: string) => b.workflow.nodes.find((n) => n.name === name)!;

let n = 0;
/** A finished job whose newest build is `build`. */
function jobOf(db: DB, build: unknown, flow: Partial<JobFlowState> = {}) {
  const client = createClient(db, `Steps Cafe ${++n}`);
  const job = createJob(db, client.id, "Inbox: triage");
  updateJob(db, job.id, { stage: "done", status: "done" });
  setFlow(db, job.id, { ...getFlow(db, job.id), ...flow });
  insertRun(db, { job_id: job.id, agent_id: "kai", status: "done", summary: "Built.", output_json: JSON.stringify(build), finished_at: new Date().toISOString() });
  return job;
}
/** The office with a stand-in n8n: the tables in memory, and n8n's own definitions of the Data Table step. */
function office(o: Parameters<typeof memoryTables>[0] = {}) {
  const n8n = memoryTables(o);
  useTableSource(n8n.maker);
  useHandoverTools(fakeN8nWithTables({ source: null }).tools);
  return n8n;
}
const created = (n8n: ReturnType<typeof memoryTables>) => n8n.calls.filter((c) => c.startsWith("create"));

// ---------- the kinds of column ----------

describe("the kind of a column, as a step's own column list says it (columnKind)", () => {
  it("is one of the four kinds n8n's tables have, in n8n's own words", () => {
    expect(COLUMN_TYPES).toEqual(["string", "number", "boolean", "date"]);
    for (const kind of COLUMN_TYPES) expect(columnKind(kind)).toBe(kind);
    // The same four the request that makes a table accepts (n8n's own description of its API, from the owner's n8n).
    const api = fs.readFileSync(path.join(process.cwd(), "knowledge/n8n-openapi.yml"), "utf8");
    expect(api).toMatch(/enum:\s*\n\s*- string\s*\n\s*- number\s*\n\s*- boolean\s*\n\s*- date\s*\n\s*description: Column data type/);
  });

  it('reads "dateTime" as a date: that is the word n8n\'s step writes for a date column', () => {
    expect(columnKind("dateTime")).toBe("date");
  });

  it("knows no other word, and never makes one up", () => {
    for (const word of ["text", "Date", "datetime", "DATE", "time", "array", "object", "options", "url", "json", "", " string", undefined, null, 1, true, {}]) expect(columnKind(word), String(word)).toBeNull();
  });
});

// ---------- reading a table from the steps ----------

describe("a table the build does not declare, read from its own steps (tablesFromSteps)", () => {
  it("the real case: five steps name the table, one of them lists its eleven columns with their kinds", () => {
    const read = tablesFromSteps(oldBuild());
    expect(read.open).toEqual([]);
    expect(read.tables).toEqual([{ name: "Processed Emails", columns: AS_DECLARED, fromSteps: FIVE }]);
    // Exact names and capitals, in the order the writing step lists them; 7 texts, 2 dates and 2 yes/no.
    expect(read.tables[0].columns.map((c) => c.name).join(", ")).toBe("messageId, threadId, loggedAt, receivedAt, fromAddress, subject, category, dedupeKey, actionTaken, aiFallback, isAutomated");
    expect(read.tables[0].columns.filter((c) => c.type === "date").map((c) => c.name)).toEqual(["loggedAt", "receivedAt"]);
    expect(read.tables[0].columns.filter((c) => c.type === "boolean").map((c) => c.name)).toEqual(["aiFallback", "isAutomated"]);
  });

  it("is a table n8n would take and Kai could have declared", () => {
    const [table] = tablesFromSteps(oldBuild()).tables;
    expect(DataTableSchema.safeParse({ name: table.name, columns: table.columns }).success).toBe(true);
    // The same rules a declared table has: no "[TEST]" name, none of n8n's own three columns, no column twice.
    expect(table.name.startsWith("[TEST]")).toBe(false);
    expect(table.columns.filter((c) => ["id", "createdat", "updatedat"].includes(c.name.toLowerCase()))).toEqual([]);
    expect(new Set(table.columns.map((c) => c.name.toLowerCase())).size).toBe(table.columns.length);
  });

  it('takes "dateTime" for a date, as a step saved from n8n\'s own editor writes it', () => {
    const columns = COLUMNS.map(([name, type]): [string, string] => [name, type === "date" ? "dateTime" : type]);
    expect(tablesFromSteps(oldBuild(fiveSteps(byName("Processed Emails"), mapped(columns)))).tables[0].columns).toEqual(AS_DECLARED);
  });

  it("never guesses: a table the steps do not fully describe is not read, and the reason is said", () => {
    const why = (nodes: Array<Record<string, unknown>>) => {
      const read = tablesFromSteps(oldBuild(nodes));
      expect(read.tables, JSON.stringify(read.tables)).toEqual([]);
      expect(read.open).toHaveLength(1);
      return read.open[0].why;
    };
    const write = (columns: unknown, table: unknown = byName("Orders")) => tableStep("Save", "insert", { dataTableId: table, columns });
    const find = (keyName: string, table: unknown = byName("Orders")) => tableStep("Find", "rowExists", { dataTableId: table, filters: { conditions: [match(keyName)] } }, 440);

    // Columns named, no kind anywhere: the build was written without a column list.
    expect(why([write(mapped([["customer", "string"], ["total", "number"]], false))])).toBe('the build does not say what kind of columns "customer", "total" are (text, number, yes/no or date)');
    // A column only a condition names: a condition carries no kind.
    expect(why([write(mapped([["customer", "string"]])), find("orderNo")])).toBe('the build does not say what kind of column "orderNo" is (text, number, yes/no or date)');
    // A table that is only read.
    expect(why([find("orderNo")])).toBe('the build does not say what kind of column "orderNo" is (text, number, yes/no or date)');
    // A column list entry without a kind.
    expect(why([write({ mappingMode: "defineBelow", value: { customer: "x" }, schema: [field("customer")] })])).toBe('the build does not say what kind of column "customer" is (text, number, yes/no or date)');
    // A kind a data table does not have.
    expect(why([write(mapped([["customer", "string"], ["items", "array"], ["extra", "object"]]))])).toBe('the build gives the columns "items", "extra" a kind a data table does not have ("array", "object")');
    // Two steps that disagree.
    expect(why([write(mapped([["total", "number"]])), tableStep("Save Again", "insert", { dataTableId: byName("Orders"), columns: mapped([["total", "string"]]) }, 440)]))
      .toBe('the steps give the column "total" more than one kind ("number", "string")');
    // A column whose name is worked out when the workflow runs.
    expect(why([write(mapped([["customer", "string"]])), find("={{ $json.column }}")])).toBe('the step "Find" names a column with a formula, so the build does not list every column of this table');
    // "Map Automatically" with no column list: the columns are whatever the data has.
    expect(why([write({ mappingMode: "autoMapInputData", value: {} })])).toBe('the step "Save" maps its columns automatically, so the build does not list the columns of this table');
    // No column at all.
    expect(why([tableStep("Read All", "get", { dataTableId: byName("Orders") })])).toBe("the build does not say which columns it has");
    // A name n8n refuses.
    expect(why([write(mapped([["order no", "string"], ["2nd", "string"]]))])).toBe('n8n does not accept "order no", "2nd" as column names (a column name starts with a letter and has only letters, numbers and _, at most 63)');
    // One of n8n's own columns with other capitals, one column written two ways, one table written two ways.
    expect(why([write(mapped([["customer", "string"], ["ID", "number"]]))])).toBe('the column "ID" is written like a column n8n makes itself (id, createdAt, updatedAt), but with other capitals');
    expect(why([write(mapped([["staffName", "string"]])), find("staffname")])).toBe('the steps write one column in more than one way ("staffName", "staffname")');
    expect(why([write(mapped([["customer", "string"]])), find("customer", byName("orders"))])).toBe('the steps write its name in 2 ways ("Orders", "orders")');
    // A name the office keeps for its own test tables, and one that is too long.
    expect(why([write(mapped([["customer", "string"]]), byName("[TEST] Orders"))])).toBe('its name starts with "[TEST]", which the office keeps for the tables of its own test copies');
    expect(why([write(mapped([["customer", "string"]]), byName("x".repeat(101)))])).toBe("its name is longer than the 100 letters the office allows for a table it makes");
  });

  it("says which steps name such a table and which columns they name, for the owner who makes it by hand", () => {
    const [open] = tablesFromSteps(oldBuild(fiveSteps(byName("Processed Emails"), mapped(COLUMNS, false)))).open;
    expect(open).toMatchObject({ name: "Processed Emails", steps: FIVE });
    // Every column a step names, the conditions' columns included; none of them has a kind.
    expect(open.columns).toEqual(["messageId", "threadId", "loggedAt", "receivedAt", "fromAddress", "subject", "category", "dedupeKey", "actionTaken", "aiFallback", "isAutomated"]);
    expect(openTableText({ name: "Orders", steps: ["Save"], columns: ["customer", "total"], why: "the build does not say which kind they are" })).toBe(
      'The office does not make this table by itself, because the build does not say which kind they are. In n8n: open the "Data tables" tab of your project and make "Orders" by hand with the columns "customer", "total", then press "Check again".',
    );
    expect(openTableText({ name: "Orders", steps: ["Read All"], columns: [], why: "the build does not say which columns it has" })).toContain('make "Orders" by hand, then press "Check again".');
  });

  it("leaves a table Kai declares exactly as he declared it", () => {
    const declared: DeclaredTable = { name: "Processed Emails", columns: [{ name: "messageId", type: "string" }], firstRows: [] };
    const b = oldBuild(fiveSteps(), { dataTables: [declared] });
    expect(tablesFromSteps(b)).toEqual({ tables: [], open: [] });
    expect(tablesOf(b)).toEqual({ tables: [declared], open: [] });
    // Also when the steps write the name with other capitals: it is the same table.
    expect(tablesFromSteps(oldBuild(fiveSteps(byName("processed emails")), { dataTables: [declared] }))).toEqual({ tables: [], open: [] });
  });

  it("puts the declared tables first, then the ones only the steps describe", () => {
    const settings: DeclaredTable = { name: "Settings", columns: [{ name: "setting", type: "string" }], firstRows: [] };
    const all = tablesOf(oldBuild(fiveSteps(), { dataTables: [settings] }));
    expect(all.tables.map((t) => [t.name, t.fromSteps !== undefined])).toEqual([["Settings", false], ["Processed Emails", true]]);
    expect(tablesOf(null)).toEqual({ tables: [], open: [] });
    expect(tablesOf(undefined)).toEqual({ tables: [], open: [] });
  });

  it("a step describes the table it names: by its name, or by the job's own record of the ID it holds", () => {
    const names = (nodes: Array<Record<string, unknown>>, o: Parameters<typeof tablesFromSteps>[1] = {}) => tablesFromSteps(oldBuild(nodes), o).tables.map((t) => t.name);
    const write = (table: unknown) => tableStep("Save", "insert", { dataTableId: table, columns: mapped([["customer", "string"]]) });
    expect(names([write(byName("Orders"))])).toEqual(["Orders"]);
    // n8n's "by name" way of choosing: the value is the name.
    expect(names([write({ __rl: true, mode: "name", value: "Orders" })])).toEqual(["Orders"]);
    // An ID with the table's name beside it.
    expect(names([write({ __rl: true, mode: "list", value: "tbl0000000000001", cachedResultName: "Orders" })])).toEqual(["Orders"]);
    // An ID of a table on the job's own record: the name that table stands for, whatever it is called in n8n now.
    const held = { __rl: true, mode: "list", value: "made000000000001", cachedResultName: "Orders - job ab12" };
    expect(names([write(held)], { record: [{ id: "made000000000001", declared: "Orders" }] })).toEqual(["Orders"]);
    expect(names([write(held)])).toEqual(["Orders - job ab12"]);
    // Nothing to go by: an ID alone, an empty chooser, a formula, a stand-in, no chooser at all.
    expect(names([write({ __rl: true, mode: "id", value: "tbl0000000000001" })])).toEqual([]);
    expect(names([write({ __rl: true, mode: "list", value: "" })])).toEqual([]);
    expect(names([write({ __rl: true, mode: "name", value: "={{ $json.table }}" })])).toEqual([]);
    expect(names([write(byName("REPLACE_WITH_TABLE_NAME"))], { isStandIn: (text) => text.startsWith("REPLACE_WITH_") })).toEqual([]);
    expect(names([write(undefined)])).toEqual([]);
    // Another kind of step is not read at all, whatever it holds: only the step whose definition was read from n8n.
    expect(names([{ ...write(byName("Orders")), type: "n8n-nodes-base.googleSheets" }])).toEqual([]);
    expect(names([{ ...write(byName("Orders")), type: "n8n-nodes-base.dataTableTool" }])).toEqual([]);
    expect(tablesFromSteps(oldBuild([{ ...write(byName("Orders")), type: "n8n-nodes-base.dataTableTool" }])).open).toEqual([]);
  });

  it("reads the steps of the error workflow too, and says where a step is", () => {
    const b = oldBuild([tableStep("Save", "insert", { dataTableId: byName("Errors"), columns: mapped([["message", "string"]]) })]);
    (b as unknown as { errorWorkflow: unknown }).errorWorkflow = { name: "Errors", nodes: [tableStep("Log Error", "insert", { dataTableId: byName("Errors"), columns: mapped([["message", "string"], ["at", "date"]]) })], connections: {} };
    expect(tablesFromSteps(b).tables).toEqual([{ name: "Errors", columns: [{ name: "message", type: "string" }, { name: "at", type: "date" }], fromSteps: ["Save", "Log Error (error workflow)"] }]);
  });

  it("never makes one of n8n's own three columns, and counts the column rows are sorted by only when sorting is on", () => {
    const write = tableStep("Save", "insert", { dataTableId: byName("Orders"), columns: mapped([["customer", "string"]]) });
    const read = (over: Record<string, unknown>) => tableStep("Read", "get", { dataTableId: byName("Orders"), ...over }, 440);
    const of = (nodes: Array<Record<string, unknown>>) => tablesFromSteps(oldBuild(nodes));
    // Finding and sorting by id, createdAt and updatedAt is fine: n8n gives every table those.
    const own = of([write, read({ filters: { conditions: [{ keyName: "id", condition: "eq", keyValue: "1" }, { keyName: "updatedAt", condition: "gte", keyValue: "x" }] }, orderBy: true, orderByColumn: "createdAt" })]);
    expect(own).toEqual({ tables: [{ name: "Orders", columns: [{ name: "customer", type: "string" }], fromSteps: ["Save", "Read"] }], open: [] });
    // Sorting switched off: the column in that field is not used.
    expect(of([write, read({ orderBy: false, orderByColumn: "pickedUpAt" })]).open).toEqual([]);
    // Sorting switched on by a column no step gives a kind for.
    expect(of([write, read({ orderBy: true, orderByColumn: "pickedUpAt" })]).open[0].why).toBe('the build does not say what kind of column "pickedUpAt" is (text, number, yes/no or date)');
    // A condition that names no column is n8n's default (id), and an empty mapping names nothing.
    expect(of([write, read({ filters: { conditions: [{ condition: "eq", keyValue: "1" }] } })]).open).toEqual([]);
  });
});

// ---------- Kai's check ----------

describe("Kai's check and a table only the steps describe", () => {
  it("the real case: nothing is left for the owner, and the five open things are one line of what the office does", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();

    const checked = await checkAgain(db, job.id);
    expect(checked).toMatchObject({ checked: true, open: [], tables: { made: [], notes: [], problems: [] } });
    expect(getFlow(db, job.id).handover!.owner).toEqual([]);
    expect(getFlow(db, job.id).handover!.later).toEqual([
      'The office makes the data table "Processed Emails" with the 11 columns its steps name when the workflow is saved to n8n (the steps "Skip Already Processed", "Is Repeat Issue", "Is New Issue", "Log Processed Email", "Get Last 24h Log" use it).',
    ]);
    // "Check again" only reads: no table was made, and nothing is on the job's record.
    expect(created(n8n)).toEqual([]);
    expect(getFlow(db, job.id).tables).toBeUndefined();
    // The steps keep the name: there is no ID yet, and none is invented.
    const build = loadJobFiles(db, job.id).build!;
    for (const step of FIVE) expect(nodeOf(build, step).parameters.dataTableId, step).toEqual(byName("Processed Emails"));
    // Nothing is missing that the office does not make, so nothing is counted on the "Can't do yet" list.
    expect(listCantDo(db).find((r) => r.kind === "missing_not_made")?.seen_count ?? 0).toBe(0);
  });

  it("a table the steps do not fully describe is ONE thing on the owner's list, with what is missing and how to make it", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild(fiveSteps(byName("Processed Emails"), mapped(COLUMNS, false))));
    const n8n = office();

    const checked = await checkAgain(db, job.id);
    expect(checked.open).toHaveLength(1);
    expect(checked.open[0]).toBe(
      'The steps "Skip Already Processed", "Is Repeat Issue", "Is New Issue", "Log Processed Email", "Get Last 24h Log": "dataTableId" is not chosen. Kai named "Processed Emails", which is not in the list. ' +
        "Your n8n has: Roster Settings, Roster Shifts, Shared Entries. " +
        'The office does not make this table by itself, because the build does not say what kind of columns "messageId", "threadId", "loggedAt", "receivedAt", "fromAddress", "subject", "category", "dedupeKey", "actionTaken", "aiFallback", "isAutomated" are (text, number, yes/no or date). ' +
        'In n8n: open the "Data tables" tab of your project and make "Processed Emails" by hand with the columns "messageId", "threadId", "loggedAt", "receivedAt", "fromAddress", "subject", "category", "dedupeKey", "actionTaken", "aiFallback", "isAutomated", then press "Check again".',
    );
    expect(getFlow(db, job.id).handover).toMatchObject({ owner: checked.open, later: [] });
    expect(created(n8n)).toEqual([]);
    // It is still something the office does not make: counted once, by kind of step.
    expect(listCantDo(db).find((r) => r.kind === "missing_not_made")).toMatchObject({ seen_count: 1, seen_with: "dataTable" });
    // A save stops for ONE open thing, not for five.
    const stopped = await prepareSave(db, job.id, n8n.maker);
    expect(stillOpen(stopped, undefined)).toContain("Not saved to n8n: 1 thing in this workflow is still open");
    expect(created(n8n)).toEqual([]);

    // The owner makes the table by hand, then "Check again" fills it into all five steps.
    n8n.tables.push({ id: "tblByHand0000001", name: "Processed Emails", columns: AS_DECLARED });
    const again = await checkAgain(db, job.id);
    expect(again.open).toEqual([]);
    expect(again.changed.filter((c) => c.includes('"Processed Emails" (dataTableId) was found in your n8n and its real ID was filled in.'))).toHaveLength(5);
  });

  it("one finding names every step, also for Kai, and a single step reads as it always did", async () => {
    const { checkHandover, itemsForKai } = await import("@/lib/handover/check");
    const { tableJob } = await import("@/lib/handover/run");
    const db = openDb(":memory:");
    const five = oldBuild(fiveSteps(byName("Processed Emails"), mapped(COLUMNS, false)));
    const job = jobOf(db, five);
    const run = (b: Build) => checkHandover(b, fakeN8nWithTables({ source: memoryTables().maker, job: tableJob(db, job.id, b) }).tools);

    const r = await run(five);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ kind: "not_found", workflow: "main", steps: FIVE, lesson: { errorType: "wrong_resource", nodeType: "n8n-nodes-base.dataTable" } });
    expect(r.items[0].problem).toBe('In the steps "Skip Already Processed", "Is Repeat Issue", "Is New Issue", "Log Processed Email", "Get Last 24h Log", dataTableId is not filled in. Kai named "Processed Emails", which is not in the list.');
    const [forKai] = itemsForKai(r);
    expect(forKai.kai).toContain('In "Skip Already Processed", "Is Repeat Issue", "Is New Issue", "Log Processed Email", "Get Last 24h Log", dataTableId is not filled in.');
    expect(forKai.kai).toContain('declare it under "dataTables"');
    // The lesson is written for any workflow: no step or table name in it.
    expect(JSON.stringify(r.items[0].lesson)).not.toMatch(/Processed Emails|Skip Already|Log Processed/);

    // Two tables that are not there are two things, each with its own steps.
    const two = oldBuild([
      tableStep("Save Order", "insert", { dataTableId: byName("Orders"), columns: mapped([["customer", "string"]], false) }),
      tableStep("Find Order", "rowExists", { dataTableId: byName("Orders"), filters: { conditions: [match("customer")] } }, 440),
      tableStep("Read Settings", "get", { dataTableId: byName("Settings"), filters: { conditions: [{ keyName: "setting", condition: "eq", keyValue: "token" }] } }, 660),
    ]);
    const split = await run(two);
    expect(split.items.map((i) => i.steps)).toEqual([["Save Order", "Find Order"], ["Read Settings"]]);
    expect(split.items[1].owner).toContain('The step "Read Settings": "dataTableId" is not chosen. Kai named "Settings", which is not in the list.');
  });
});

// ---------- making it ----------

describe("a table only the steps describe is made like a declared one, on the owner's click", () => {
  it("the real case: the table is made with exactly the eleven columns, and its ID goes into all five steps", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();

    const saved = await prepareSave(db, job.id, n8n.maker);
    expect(saved).toMatchObject({ checked: true, open: [] });
    expect(stillOpen(saved, undefined)).toBeNull();
    expect(created(n8n)).toEqual(["create Processed Emails"]);
    const made = n8n.tables.slice(TABLES.length);
    expect(made.map((t) => [t.name, t.columns])).toEqual([["Processed Emails", AS_DECLARED]]);
    // It starts empty: the office wrote no row, and the owner's own tables were only read.
    expect(n8n.rows.get(made[0].id)).toEqual([]);
    expect(n8n.tables.slice(0, TABLES.length)).toEqual(TABLES);
    expect(saved.tables.notes).toEqual([
      'The data table "Processed Emails" does not exist in your n8n yet. The office made "Processed Emails" in your n8n with 11 columns. ' +
        'Its columns were read from the steps "Skip Already Processed", "Is Repeat Issue", "Is New Issue", "Log Processed Email", "Get Last 24h Log" of this build.',
    ]);
    expect(getFlow(db, job.id).tables).toMatchObject([{ id: made[0].id, name: "Processed Emails", declared: "Processed Emails", made: true }]);

    // The check that follows fills the new table into every step that names it.
    const build = loadJobFiles(db, job.id).build!;
    for (const step of FIVE) expect(nodeOf(build, step).parameters.dataTableId, step).toEqual({ __rl: true, mode: "list", value: made[0].id, cachedResultName: "Processed Emails" });
    expect(saved.changed.filter((c) => c.endsWith('"Processed Emails" (dataTableId) was found in your n8n and its real ID was filled in.'))).toHaveLength(5);
    expect(getFlow(db, job.id).handover).toMatchObject({ owner: [], later: [] });

    // A second click makes nothing twice and changes nothing.
    const again = await prepareSave(db, job.id, n8n.maker);
    expect(again).toMatchObject({ checked: true, open: [], changed: [], tables: { made: [], notes: [], problems: [] } });
    expect(created(n8n)).toHaveLength(1);
    expect(getFlow(db, job.id).tables).toHaveLength(1);
  });

  it("still knows the table once the steps hold its ID, so the job's tests get a table of their own", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await prepareSave(db, job.id, n8n.maker);
    const real = n8n.tables.find((t) => t.name === "Processed Emails")!;

    // The steps no longer name the table, they hold its ID: the job's record says which table that is.
    const build = loadJobFiles(db, job.id).build!;
    expect(buildTables(db, job.id, build).tables).toEqual([{ name: "Processed Emails", columns: AS_DECLARED, fromSteps: FIVE }]);

    const test = await prepareTestTables(db, job.id, n8n.keeper);
    expect(test.problems).toEqual([]);
    expect(test.twins).toEqual([{ id: expect.any(String), name: "[TEST] Processed Emails", realId: real.id, names: ["Processed Emails"] }]);
    expect(n8n.tables.find((t) => t.name === "[TEST] Processed Emails")!.columns).toEqual(AS_DECLARED);
    expect(getFlow(db, job.id).testTables).toMatchObject([{ name: "[TEST] Processed Emails", of: "Processed Emails" }]);
  });

  it("never points the job at a table another workflow uses: the job gets its own, and the other table is not touched", async () => {
    const db = openDb(":memory:");
    // The stand-in n8n has "Shared Entries", which the workflow "Payroll export" uses.
    const job = jobOf(db, oldBuild([tableStep("Save Entry", "insert", { dataTableId: byName("Shared Entries"), columns: mapped([["name", "string"], ["amount", "number"]]) })]));
    const n8n = office();
    const own = `Shared Entries - job ${job.id.slice(0, 4)}`;

    const checked = await checkAgain(db, job.id);
    expect(checked.open).toEqual([]);
    expect(getFlow(db, job.id).handover!.later).toEqual([
      `The office makes the data table "${own}" for this job with the 2 columns its steps name when the workflow is saved to n8n (your table "Shared Entries" is used by "Payroll export", and a job never shares a table by itself) (the step "Save Entry" uses it).`,
    ]);

    const made = await setUpTables(db, job.id, n8n.maker);
    expect(made.made.map((t) => [t.name, t.declared])).toEqual([[own, "Shared Entries"]]);
    expect(n8n.tables.find((t) => t.id === "tblShared0000003")).toEqual(TABLES[2]);
    expect(n8n.rows.has("tblShared0000003")).toBe(false);
  });

  it("uses the owner's own table of that name when nobody else uses it and it has the columns, and never changes one that lacks a column", async () => {
    const db = openDb(":memory:");
    const settings = () => [tableStep("Save Setting", "insert", { dataTableId: byName("Roster Settings"), columns: mapped([["setting", "string"], ["value", "string"]]) })];
    const job = jobOf(db, oldBuild(settings()));
    const n8n = office();
    const used = await prepareSave(db, job.id, n8n.maker);
    expect(created(n8n)).toEqual([]);
    expect(used.tables.notes).toEqual(['Your data table "Roster Settings" is used for this job: no other workflow uses it, and it has the columns the workflow needs.']);
    expect(getFlow(db, job.id).tables).toMatchObject([{ id: "tblSettings00001", declared: "Roster Settings", made: false }]);
    expect(nodeOf(loadJobFiles(db, job.id).build!, "Save Setting").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: "tblSettings00001", cachedResultName: "Roster Settings" });

    // A table of that name that lacks a column the steps write: left exactly as it is, and the plan says which column.
    const more: DeclaredTable = { name: "Roster Settings", columns: [{ name: "setting", type: "string" }, { name: "value", type: "string" }, { name: "changedBy", type: "string" }] };
    const [plan] = await planTables({ declared: [more], record: [], tag: "ab12" }, TABLES, async () => []);
    expect(plan).toMatchObject({ do: "create", name: "Roster Settings - job ab12", why: "columns", instead: "Roster Settings", lacks: ["changedBy"] });
    expect(n8n.tables.slice(0, TABLES.length)).toEqual(TABLES);
  });

  it("a build with a table whose columns are not all known makes nothing, and says so once", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild(fiveSteps(byName("Processed Emails"), mapped(COLUMNS, false))));
    const n8n = office();
    expect(await setUpTables(db, job.id, n8n.maker)).toEqual({ made: [], notes: [], problems: [] });
    // No table to make, so n8n was not even asked.
    expect(n8n.calls).toEqual([]);
    expect((await prepareTestTables(db, job.id, n8n.keeper)).twins).toEqual([]);
  });
});
