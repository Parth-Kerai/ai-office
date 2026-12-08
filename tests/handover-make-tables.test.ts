import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { buildInput, loadJobFiles } from "@/lib/agents/team";
import { createClient, createJob, getFlow, getJob, insertRun, listEvents, openDb, setFlow, updateJob, type DB, type JobFlowState } from "@/lib/db";
import { GENERATED_SECRET_STANDIN, checkHandover, handoverSummary, itemsForKai } from "@/lib/handover/check";
import { firstRowFindings, gatherKaiFacts, ownedBy, tableJob, useHandoverTools, useTableSource } from "@/lib/handover/run";
import { prepareSave } from "@/lib/handover/save";
import { setUpTables } from "@/lib/handover/setup";
import { DATA_TABLE, namesFor, planNote, planTables, tableReader, type DeclaredTable, type TableJob, type TablePlan } from "@/lib/handover/tables";
import { createN8nClient, type N8nDataTable } from "@/lib/n8n-client";
import { gateDecision, holdJob, isRunning, runPipeline } from "@/lib/orchestrator";
import { renderBuildMd } from "@/lib/render";
import { BuildSchema, type Build } from "@/lib/schemas/team";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_DOCS, SAMPLE_PROPOSAL, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS, SAMPLE_SECURITY, SAMPLE_WORKFLOW } from "./fixtures";
import { TABLES, byName, fakeN8nWithTables, memoryTables, tableBuild, tableStep } from "./tables-fixtures";

/**
 * Autofill, step 2 (the owner's request and yes of 2026-12-08): "If a data
 * table the job needs does not exist, create it with the right columns (exact
 * names and capitals). Never reuse a table that another live workflow already
 * uses; make a new one for this job." And the owner's limits: only ever make
 * a table with its first rows; never change, rename or delete a table, a
 * column or a row that exists.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-tables-"));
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

const src = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
const nodeOf = (b: Build, name: string) => b.workflow.nodes.find((n) => n.name === name)!;
const col = (name: string, type: "string" | "number" | "boolean" | "date" = "string") => ({ name, type });

const ORDERS = { name: "Cafe Orders", columns: [col("customer"), col("total", "number"), col("paid", "boolean")], firstRows: [] as Array<Record<string, string | number | boolean | null>> };
const SETTINGS = { name: "Cafe Settings", columns: [col("setting"), col("value")], firstRows: [{ setting: "token", value: GENERATED_SECRET_STANDIN }, { setting: "maxPerDay", value: "40" }] };
/** A table of that name exists in the stand-in n8n and the workflow "Payroll export" uses it. */
const SHARED = { name: "Shared Entries", columns: [col("name"), col("amount", "number")], firstRows: [] };

const saveOrder = (table: unknown = byName("Cafe Orders"), value: Record<string, string> = { customer: "={{ $json.customer }}", total: "={{ $json.total }}" }) =>
  tableStep("Save Order", "insert", { dataTableId: table, columns: { mappingMode: "defineBelow", value } });
const readSettings = (table: unknown = byName("Cafe Settings")) =>
  tableStep("Read Settings", "get", { dataTableId: table, filters: { conditions: [{ keyName: "setting", condition: "eq", keyValue: "token" }] } }, 440);
const saveEntry = (table: unknown = byName("Shared Entries")) =>
  tableStep("Save Entry", "insert", { dataTableId: table, columns: { mappingMode: "defineBelow", value: { name: "={{ $json.name }}", amount: "={{ $json.amount }}" } } });
const cafeBuild = (over: Record<string, unknown> = {}) => tableBuild([saveOrder(), readSettings()], { dataTables: [ORDERS, SETTINGS], ...over });

const jobOf = (declared: DeclaredTable[], over: Partial<TableJob> = {}): TableJob => ({ declared, record: [], tag: "ab12", workflows: [], elsewhere: [], ...over });
const onRecord = (id: string, name: string, declared: string, made = true) => ({ id, name, declared, made, at: "2026-12-08T03:00:00.000Z" });
/** Who uses a table in the pure tests: only "Shared Entries" has another user. */
const others = async (t: N8nDataTable) => (t.id === "tblShared0000003" ? ["Payroll export"] : []);
const plan1 = async (declared: DeclaredTable, tables: N8nDataTable[] = TABLES, record: TableJob["record"] = [], using: (t: N8nDataTable) => Promise<string[] | null> = others) => (await planTables({ declared: [declared], record, tag: "ab12" }, tables, using))[0];

let n = 0;
/** A finished job whose newest build is `build`. */
function jobWithBuild(db: DB, build: unknown, flow: Partial<JobFlowState> = {}, title = "Cafe: orders") {
  const client = createClient(db, `Table Cafe ${++n}`);
  const job = createJob(db, client.id, title);
  updateJob(db, job.id, { stage: "done", status: "done" });
  setFlow(db, job.id, { ...getFlow(db, job.id), ...flow });
  insertRun(db, { job_id: job.id, agent_id: "kai", status: "done", summary: "Built.", output_json: JSON.stringify(build), finished_at: new Date().toISOString() });
  return job;
}

// ---------- what Kai hands over ----------

describe("the tables a build declares (lib/schemas/team.ts)", () => {
  const issues = (dataTables: unknown) => {
    const r = BuildSchema.safeParse({ ...SAMPLE_BUILD, dataTables });
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it("are a name, exact columns with a type, and first rows; a build written before the rule declares none", () => {
    expect(BuildSchema.parse(SAMPLE_BUILD).dataTables).toEqual([]);
    const b = BuildSchema.parse({ ...SAMPLE_BUILD, dataTables: [SETTINGS, { name: "Cafe Orders", columns: ORDERS.columns }] });
    expect(b.dataTables[0]).toEqual(SETTINGS);
    expect(b.dataTables[1].firstRows).toEqual([]);
  });

  it("refuses what n8n would refuse or the office could not keep apart", () => {
    expect(issues([ORDERS, { ...ORDERS, name: "cafe orders" }])).toEqual(['The table "cafe orders" is declared twice. Declare each table once.']);
    expect(issues([{ ...ORDERS, name: "[TEST] Orders" }])).toEqual(['A table name must not start with "[TEST]": the office uses that for its own test tables.']);
    expect(issues([{ ...ORDERS, columns: [col("customer"), col("createdAt", "date")] }])).toEqual(['Do not declare the column "createdAt": n8n makes id, createdAt and updatedAt itself.']);
    expect(issues([{ ...ORDERS, columns: [col("customer"), col("Customer")] }])).toEqual(['The column "Customer" is declared twice in the table "Cafe Orders" (names that differ only in capitals count as the same).']);
    expect(issues([{ ...ORDERS, columns: [col("pick up")] }])).toEqual(["A column name starts with a letter and has only letters, numbers and _ (no spaces)."]);
    expect(issues([{ ...ORDERS, firstRows: [{ customer: "Ana", Total: 3 }] }])[0]).toContain('A first row of the table "Cafe Orders" names "Total", which is not one of its columns');
    expect(issues([{ ...ORDERS, columns: [] }])).toHaveLength(1);
    expect(issues([{ ...ORDERS, firstRows: Array.from({ length: 51 }, () => ({ customer: "x" })) }])).toHaveLength(1);
    expect(issues(Array.from({ length: 21 }, (_, i) => ({ ...ORDERS, name: `Orders ${i}` })))).toHaveLength(1);
  });

  it("are shown in Kai's build notes", () => {
    const md = renderBuildMd(cafeBuild());
    expect(md).toContain("## Data tables");
    expect(md).toContain('- "Cafe Orders": customer (string), total (number), paid (boolean)');
    expect(md).toContain('- "Cafe Settings": setting (string), value (string). 2 first rows.');
    // A build written before the rule has no such section.
    expect(renderBuildMd(SAMPLE_BUILD as unknown as Build)).not.toContain("## Data tables");
  });
});

// ---------- what is to happen with each declared table ----------

describe("the plan for a declared table (planTables, pure)", () => {
  it("makes a table that does not exist, under its plain name", async () => {
    expect(await plan1(ORDERS)).toEqual({ declared: ORDERS, do: "create", name: "Cafe Orders", why: "missing", instead: null, users: [] });
  });

  it("uses a table of that name when nobody else uses it and it has every declared column", async () => {
    const p = await plan1({ name: "roster settings", columns: [col("setting")] });
    expect(p).toMatchObject({ do: "use", onRecord: false, missing: [] });
    expect((p as Extract<TablePlan, { do: "use" }>).table.id).toBe("tblSettings00001");
  });

  it("never takes a table another workflow uses: the job gets its own, under a name of its own", async () => {
    const p = await plan1(SHARED);
    expect(p).toEqual({ declared: SHARED, do: "create", name: "Shared Entries - job ab12", why: "taken", instead: "Shared Entries", users: ["Payroll export"] });
    expect(planNote(p as Extract<TablePlan, { do: "create" }>)).toBe(
      'Your data table "Shared Entries" is used by "Payroll export", and the office never points a job at a table another workflow uses, so this job gets its own table "Shared Entries - job ab12".',
    );
  });

  it("never changes a table: a free one that lacks a declared column is left alone, and the job gets its own", async () => {
    const p = await plan1({ name: "Roster Shifts", columns: [col("staffName"), col("shiftType")] });
    expect(p).toMatchObject({ do: "create", name: "Roster Shifts - job ab12", why: "columns", instead: "Roster Shifts", users: [] });
    // Capitals count: "staffname" is not the column "staffName".
    expect(await plan1({ name: "Roster Shifts", columns: [col("staffname")] })).toMatchObject({ do: "create", why: "columns" });
  });

  it("makes no choice between tables whose names differ only in capitals", async () => {
    const two = [{ id: "a000000000000001", name: "Orders", columns: [col("customer")] }, { id: "a000000000000002", name: "orders", columns: [col("customer")] }];
    expect(await plan1({ name: "ORDERS", columns: [col("customer")] }, two)).toMatchObject({ do: "create", name: "ORDERS - job ab12", why: "unclear", instead: "Orders" });
    // The exact name is one table.
    expect(await plan1({ name: "orders", columns: [col("customer")] }, two)).toMatchObject({ do: "use", table: { id: "a000000000000002" } });
  });

  it("decides nothing when n8n cannot say who uses a table", async () => {
    const p = await plan1({ name: "Roster Settings", columns: [col("setting")] }, TABLES, [], async () => null);
    expect(p).toEqual({ declared: { name: "Roster Settings", columns: [col("setting")] }, do: "blocked", retry: true, why: 'n8n could not say whether another workflow uses the data table "Roster Settings"' });
  });

  it("keeps the job's own table whatever else is true, and says which declared columns it lacks", async () => {
    let asked = 0;
    const p = await plan1({ ...ORDERS, columns: [col("name"), col("total", "number")] }, TABLES, [onRecord("tblShared0000003", "Shared Entries", "cafe orders", false)], async () => {
      asked++;
      return ["Payroll export"];
    });
    expect(p).toMatchObject({ do: "use", onRecord: true, missing: ["total"], table: { id: "tblShared0000003" } });
    expect(asked).toBe(0);
    // A table on the record that is no longer in n8n (the owner deleted it by hand) is planned afresh.
    expect(await plan1(ORDERS, TABLES, [onRecord("goneGoneGoneGone", "Cafe Orders", "Cafe Orders")])).toMatchObject({ do: "create", name: "Cafe Orders", why: "missing" });
  });

  it("goes on to the next name of the job's own when that one cannot be used either, and stops when none is left", async () => {
    expect(namesFor("Orders", "ab12")).toEqual(["Orders", "Orders - job ab12", "Orders - job ab12 (2)", "Orders - job ab12 (3)", "Orders - job ab12 (4)", "Orders - job ab12 (5)"]);
    const busy = async () => ["Somebody else"];
    const more = [...TABLES, { id: "b000000000000001", name: "Shared Entries - job ab12", columns: SHARED.columns }];
    expect(await plan1(SHARED, more, [], busy)).toMatchObject({ do: "create", name: "Shared Entries - job ab12 (2)", why: "taken", instead: "Shared Entries" });
    // A table of the job's own name that nobody uses and that has the columns (made earlier, the record lost): it is used, not made twice.
    expect(await plan1(SHARED, more)).toMatchObject({ do: "use", onRecord: false, table: { id: "b000000000000001" } });
    const all = namesFor("Shared Entries", "ab12").map((name, i) => ({ id: `c00000000000000${i}`, name, columns: SHARED.columns }));
    expect(await plan1(SHARED, all, [], busy)).toMatchObject({ do: "blocked", retry: false });
  });
});

// ---------- reading n8n for one job ----------

describe("n8n's tables as one job sees them (tableReader)", () => {
  const q = { nodeType: DATA_TABLE, version: 1.1, methodType: "listSearch" as const, methodName: "tableSearch" };
  const columnsOf = (lists: ReturnType<typeof tableReader>["lists"], table: unknown) =>
    lists.list({ nodeType: DATA_TABLE, version: 1.1, methodType: "loadOptions", methodName: "getDataTableColumns", currentNodeParameters: { dataTableId: table } });

  it("lets a declared name stand for what will happen: made later, the job's own, or a free table of that name", async () => {
    const n8n = memoryTables();
    const reader = tableReader(n8n.maker, jobOf([ORDERS, SHARED, { name: "Roster Settings", columns: [col("setting"), col("value")] }]));
    expect(await reader.lists.list(q)).toEqual([
      { name: "Cafe Orders", value: "", later: 'the office makes the data table "Cafe Orders" when the workflow is saved to n8n' },
      {
        name: "Shared Entries", value: "",
        later: 'the office makes the data table "Shared Entries - job ab12" for this job when the workflow is saved to n8n (your table "Shared Entries" is used by "Payroll export", and a job never shares a table by itself)',
      },
      { name: "Roster Settings", value: "tblSettings00001" },
      // Every other real table is offered as it is; the "Shared Entries" another workflow uses is not offered under that name.
      { name: "Roster Shifts", value: "tblShifts0000002" },
    ]);
    expect(reader.lists.makes).toContain('declare it under "dataTables"');
    // A table that is not made yet has exactly the declared columns (and the three n8n adds itself).
    expect((await columnsOf(reader.lists, byName("Cafe Orders")))!.map((c) => c.value)).toEqual(["customer", "total", "paid", "id", "createdAt", "updatedAt"]);
    expect((await columnsOf(reader.lists, byName("Shared Entries")))!.map((c) => c.value).slice(0, 2)).toEqual(["name", "amount"]);
    // One read of the tables served all of it, and nothing was made by reading.
    expect(n8n.calls.filter((c) => c === "list")).toHaveLength(1);
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual([]);
  });

  it("answers with the job's own table once it is made, under the name it really has", async () => {
    const mine = { id: "made000000000001", name: "Shared Entries - job ab12", columns: SHARED.columns };
    const reader = tableReader(memoryTables({ tables: [...TABLES, mine] }).maker, jobOf([SHARED], { record: [onRecord(mine.id, mine.name, "Shared Entries")] }));
    expect((await reader.lists.list(q))![0]).toEqual({ name: "Shared Entries", value: "made000000000001", called: "Shared Entries - job ab12" });
    expect((await columnsOf(reader.lists, byName("Shared Entries")))!.map((c) => c.value).slice(0, 2)).toEqual(["name", "amount"]);
  });

  it("looks itself for workflows that point at a table, also by name only, and counts the office's other jobs", async () => {
    const point = (table: unknown, type = DATA_TABLE) => [{ type, parameters: { resource: "row", operation: "get", dataTableId: table } }];
    const n8n = memoryTables({
      users: {},
      workflows: [
        { id: "wfByName", name: "Old import", nodes: point({ __rl: true, mode: "name", value: "roster shifts" }) },
        { id: "wfById", name: "Weekly report", nodes: point({ __rl: true, mode: "list", value: "tblSettings00001" }, "n8n-nodes-base.dataTableTool") },
        { id: "wfMine", name: "[TEST] Cafe: orders", nodes: point({ __rl: true, mode: "list", value: "tblSettings00001" }) },
        { id: "wfNone", name: "No tables", nodes: [{ type: "n8n-nodes-base.set", parameters: {} }] },
      ],
    });
    const job = jobOf([{ name: "Roster Settings", columns: [col("setting")] }, { name: "Shared Entries", columns: [col("name")] }], {
      workflows: ["wfMine"], elsewhere: [{ id: "tblShared0000003", job: "Other Cafe: roster" }],
    });
    const reader = tableReader(n8n.maker, job);
    const usedBy = (value: string) => reader.lists.usedBy({ nodeType: DATA_TABLE, methodName: "tableSearch", value });
    expect(await usedBy("tblShifts0000002")).toEqual([{ id: "wfByName", name: "Old import" }]);
    expect(await usedBy("tblSettings00001")).toEqual([{ id: "wfById", name: "Weekly report" }, { id: "wfMine", name: "[TEST] Cafe: orders" }]);
    expect(await usedBy("tblShared0000003")).toEqual([{ id: "", name: "Other Cafe: roster (another job in the office)" }]);
    // The job's own workflow does not count; the other workflow and the other job do.
    expect((await reader.plan()).map((p) => (p.do === "create" ? [p.why, p.users] : p.do))).toEqual([
      ["taken", ["Weekly report"]],
      ["taken", ["Other Cafe: roster (another job in the office)"]],
    ]);
    expect(n8n.calls.filter((c) => c === "workflows")).toHaveLength(1);
  });

  it("offers a new build only the job's own tables and those nobody uses, and never one of the office's test tables", async () => {
    const tables = [...TABLES, { id: "t000000000000009", name: "[TEST] Roster Shifts", columns: [col("staffName")] }];
    expect((await tableReader(memoryTables({ tables }).maker, jobOf([])).usable())!.map((t) => t.name)).toEqual(["Roster Settings", "Roster Shifts"]);
    const mine = await tableReader(memoryTables({ tables }).maker, jobOf([], { record: [onRecord("tblShared0000003", "Shared Entries", "Shared Entries", false)] })).usable();
    expect(mine!.map((t) => t.name)).toEqual(["Roster Settings", "Roster Shifts", "Shared Entries"]);
    const down = memoryTables();
    down.maker.listDataTables = async () => {
      throw new Error("n8n returned HTTP 503.");
    };
    expect(await tableReader(down.maker, jobOf([])).usable()).toBeNull();
  });
});

// ---------- Kai's check ----------

describe("Kai's check and the tables a build declares", () => {
  const check = (b: Build, o: { n8n?: ReturnType<typeof memoryTables>; job?: Partial<TableJob>; owns?: { workflows: string[]; things: string[] } } = {}) => {
    const n8n = o.n8n ?? memoryTables();
    return checkHandover(b, fakeN8nWithTables({ source: n8n.maker, job: jobOf(b.dataTables ?? [], o.job) }).tools, { secret: "s3cretS3cretS3cretS3cretS3cret12", ...(o.owns ? { owns: o.owns } : {}) });
  };

  it("leaves nothing open for a table the office will make, and checks every column against the declared ones", async () => {
    const n8n = memoryTables();
    const r = await check(cafeBuild(), { n8n });
    expect(r.items).toEqual([]);
    expect(r.later).toEqual([
      'The office makes the data table "Cafe Orders" when the workflow is saved to n8n (the step "Save Order" uses it).',
      'The office makes the data table "Cafe Settings" when the workflow is saved to n8n (the step "Read Settings" uses it).',
    ]);
    // The steps keep the name: there is no ID yet, and nothing is invented.
    expect(nodeOf(r.build, "Save Order").parameters.dataTableId).toEqual(byName("Cafe Orders"));
    expect(nodeOf(r.build, "Read Settings").parameters.dataTableId).toEqual(byName("Cafe Settings"));
    expect(r.confirmed).toContain('"Save Order": the 2 mapped columns exist there (read from your n8n).');
    expect(r.confirmed).toContain('"Read Settings": filters.conditions[0].keyName "setting" exists (read from your n8n).');
    expect(handoverSummary(r, true)).toContain("Nothing is left for you. The office makes 2 things itself when you save the workflow to n8n.");
    // The check only reads: no table was made.
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual([]);
  });

  it("sends a column that is not declared back to Kai, who can add it to the table he declared", async () => {
    const b = tableBuild([saveOrder(byName("Cafe Orders"), { customer: "={{ $json.customer }}", pickupTime: "={{ $json.pickup }}" })], { dataTables: [ORDERS] });
    const [item] = itemsForKai(await check(b));
    expect(item.problem).toBe('The step "Save Order" maps the column "pickupTime", which does not exist there.');
    expect(item.kai).toContain('"customer", "total", "paid"');
    expect(item.kai).toContain('for a table declared under "dataTables" that the office still has to make, add the column there');
  });

  it("gives a job its own table when the declared name is one another workflow uses, with nothing left to do", async () => {
    const b = tableBuild([saveEntry()], { dataTables: [SHARED] });
    const r = await check(b);
    expect(r.items).toEqual([]);
    expect(r.later).toEqual([
      'The office makes the data table "Shared Entries - job ab12" for this job when the workflow is saved to n8n (your table "Shared Entries" is used by "Payroll export", and a job never shares a table by itself) (the step "Save Entry" uses it).',
    ]);
    // The step is compared with the table the job will get ("amount" is declared), not with the other workflow's table (which has no such column).
    expect(r.confirmed).toContain('"Save Entry": the 2 mapped columns exist there (read from your n8n).');
    expect(nodeOf(r.build, "Save Entry").parameters.dataTableId).toEqual(byName("Shared Entries"));
  });

  it("never keeps the ID of a table another workflow uses, even when the build holds it outright", async () => {
    const copied = { __rl: true, mode: "list", value: "tblShared0000003", cachedResultName: "Shared Entries" };
    const r = await check(tableBuild([saveEntry(copied)], { dataTables: [SHARED] }));
    expect(r.items).toEqual([]);
    expect(nodeOf(r.build, "Save Entry").parameters.dataTableId).toEqual(byName("Shared Entries"));
    expect(r.changed).toEqual(['"Save Entry": dataTableId held an ID that is not this job\'s "Shared Entries"; the step now names it, and the real ID is filled in when the workflow is saved to n8n.']);
    expect(JSON.stringify(r.build.workflow)).not.toContain("tblShared0000003");
    // The same for an ID that came from an example and is in no n8n at all.
    const example = await check(tableBuild([saveOrder({ __rl: true, mode: "list", value: "exampleId0000001", cachedResultName: "Cafe Orders" })], { dataTables: [ORDERS] }));
    expect(example.items).toEqual([]);
    expect(nodeOf(example.build, "Save Order").parameters.dataTableId).toEqual(byName("Cafe Orders"));
  });

  it("tells Kai he can declare a table when the one he named is another workflow's, and keeps that as a lesson", async () => {
    const r = await check(tableBuild([tableStep("Save Entry", "insert", { dataTableId: byName("Shared Entries"), columns: { mappingMode: "defineBelow", value: { name: "={{ $json.name }}" } } })]));
    const [item] = itemsForKai(r);
    expect(item.kind).toBe("taken");
    expect(item.kai).toContain('names "Shared Entries", which the owner\'s workflow "Payroll export" already uses. A job never shares such a thing by itself.');
    expect(item.kai).toContain('declare it under "dataTables"');
    expect(item.lesson).toMatchObject({ errorType: "shared_resource", nodeType: DATA_TABLE });
    // The lesson is written for any workflow: no step, table or workflow name in it.
    expect(JSON.stringify(item.lesson)).not.toMatch(/Save Entry|Shared Entries|Payroll export/);
    expect(nodeOf(r.build, "Save Entry").parameters.dataTableId).toEqual(byName("Shared Entries"));
    // A table that exists nowhere: Kai is told the same way out.
    const missing = itemsForKai(await check(tableBuild([readSettings(byName("Staff Roster"))])));
    expect(missing[0].kind).toBe("not_found");
    expect(missing[0].kai).toContain('declare it under "dataTables"');
  });

  it("fills in the real ID and the real name once the job's table is made, and a second check changes nothing", async () => {
    const mine = { id: "made000000000001", name: "Shared Entries - job ab12", columns: SHARED.columns };
    const o = { n8n: memoryTables({ tables: [...TABLES, mine] }), job: { record: [onRecord(mine.id, mine.name, "Shared Entries")] }, owns: { workflows: [], things: [mine.id] } };
    const r = await check(tableBuild([saveEntry()], { dataTables: [SHARED] }), o);
    expect(nodeOf(r.build, "Save Entry").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: "made000000000001", cachedResultName: "Shared Entries - job ab12" });
    expect(r.changed).toEqual(['"Save Entry": "Shared Entries - job ab12" (dataTableId) was found in your n8n and its real ID was filled in.']);
    expect(r.later).toEqual([]);
    expect(r.items).toEqual([]);
    const again = await check(r.build, { ...o, n8n: memoryTables({ tables: [...TABLES, mine] }) });
    expect(again.changed).toEqual([]);
    expect(again.items).toEqual([]);
    expect(again.confirmed).toContain('"Save Entry": dataTableId "Shared Entries - job ab12" exists (read from your n8n).');
    expect(again.build.workflow).toEqual(r.build.workflow);
  });

  it("puts a value nobody told the office, left in a first row, on the owner's list; the office's own secret is not one", () => {
    expect(firstRowFindings([ORDERS, SETTINGS], "s3cret")).toEqual([]);
    const items = firstRowFindings([{ ...SETTINGS, firstRows: [{ setting: "token", value: GENERATED_SECRET_STANDIN }, { setting: "managerEmail", value: "REPLACE_WITH_MANAGER_EMAIL" }] }], "s3cret");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "unfilled", kai: null });
    expect(items[0].owner).toContain('The data table "Cafe Settings": row 2 holds the stand-in "REPLACE_WITH_MANAGER_EMAIL" in the column "value".');
    expect(items[0].owner).toContain('In n8n: open the "Data tables" tab of your project');
  });
});

// ---------- making the tables ----------

describe("making a job's tables on the owner's click (setUpTables)", () => {
  it("makes each missing table with exactly the declared columns and first rows, and keeps them on the job's record", async () => {
    const db = openDb(":memory:");
    const job = jobWithBuild(db, cafeBuild());
    const n8n = memoryTables();
    const r = await setUpTables(db, job.id, n8n.maker, new Date("2026-12-08T03:00:00.000Z"));
    expect(r.problems).toEqual([]);
    expect(r.made.map((t) => [t.name, t.declared, t.made])).toEqual([["Cafe Orders", "Cafe Orders", true], ["Cafe Settings", "Cafe Settings", true]]);
    const made = n8n.tables.slice(TABLES.length);
    expect(made.map((t) => [t.name, t.columns])).toEqual([["Cafe Orders", ORDERS.columns], ["Cafe Settings", SETTINGS.columns]]);
    expect(getFlow(db, job.id).tables).toEqual([
      { id: made[0].id, name: "Cafe Orders", declared: "Cafe Orders", made: true, at: "2026-12-08T03:00:00.000Z" },
      { id: made[1].id, name: "Cafe Settings", declared: "Cafe Settings", made: true, at: "2026-12-08T03:00:00.000Z" },
    ]);
    expect(r.notes).toEqual([
      'The data table "Cafe Orders" does not exist in your n8n yet. The office made "Cafe Orders" in your n8n with 3 columns.',
      'The data table "Cafe Settings" does not exist in your n8n yet. The office made "Cafe Settings" in your n8n with 2 columns and 2 first rows.',
    ]);
    // The job's secret (letters and numbers only) is in the row that reached n8n, and nowhere in what the office keeps or says.
    const secret = getFlow(db, job.id).webhookSecret!;
    expect(secret).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(n8n.rows.get(made[1].id)).toEqual([{ setting: "token", value: secret }, { setting: "maxPerDay", value: "40" }]);
    expect(n8n.rows.get(made[0].id)).toEqual([]);
    expect(JSON.stringify([r, getFlow(db, job.id).tables, listEvents(db, job.id)])).not.toContain(secret);
    expect(JSON.stringify(loadJobFiles(db, job.id).build)).not.toContain(secret);
    // The owner's own tables were only read.
    expect(n8n.tables.slice(0, TABLES.length)).toEqual(TABLES);
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual(["create Cafe Orders", "create Cafe Settings"]);

    // A second click makes nothing twice.
    const again = await setUpTables(db, job.id, n8n.maker);
    expect(again).toEqual({ made: [], notes: [], problems: [] });
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(getFlow(db, job.id).tables).toHaveLength(2);
  });

  it("never points a job at a table another workflow uses: it makes one for the job and says why", async () => {
    const db = openDb(":memory:");
    const job = jobWithBuild(db, tableBuild([saveEntry()], { dataTables: [SHARED] }));
    const n8n = memoryTables();
    const own = `Shared Entries - job ${job.id.slice(0, 4)}`;
    const r = await setUpTables(db, job.id, n8n.maker);
    expect(r.made.map((t) => [t.name, t.declared])).toEqual([[own, "Shared Entries"]]);
    expect(r.notes).toEqual([
      `Your data table "Shared Entries" is used by "Payroll export", and the office never points a job at a table another workflow uses, so this job gets its own table "${own}". The office made "${own}" in your n8n with 2 columns.`,
    ]);
    // The other workflow's table is exactly as it was, and nothing was written into it.
    expect(n8n.tables.find((t) => t.id === "tblShared0000003")).toEqual(TABLES[2]);
    expect(n8n.rows.has("tblShared0000003")).toBe(false);
  });

  it("uses the owner's own table of that name when nobody uses it and it has the columns, without writing into it", async () => {
    const db = openDb(":memory:");
    const declared = { name: "Roster Settings", columns: [col("setting"), col("value")], firstRows: [{ setting: "token", value: GENERATED_SECRET_STANDIN }] };
    const job = jobWithBuild(db, tableBuild([readSettings(byName("Roster Settings"))], { dataTables: [declared] }));
    const n8n = memoryTables();
    const r = await setUpTables(db, job.id, n8n.maker);
    expect(r.made).toEqual([]);
    expect(r.problems).toEqual([]);
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual([]);
    expect(getFlow(db, job.id).tables).toMatchObject([{ id: "tblSettings00001", name: "Roster Settings", declared: "Roster Settings", made: false }]);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toContain('Your data table "Roster Settings" is used for this job: no other workflow uses it, and it has the columns the workflow needs.');
    // The office never reads a row, so it says what the workflow expects in the table instead of writing it.
    expect(r.notes[0]).toContain('The office did not write into it, because it only writes into a table it has just made. The workflow expects this row in it: setting = "token", value = "REPLACE_WITH_GENERATED_SECRET".');
    expect(r.notes[0]).not.toContain(getFlow(db, job.id).webhookSecret!);
  });

  it("never changes a table: one that lacks a column is left alone", async () => {
    const db = openDb(":memory:");
    // The owner's free table lacks a declared column: the job gets its own.
    const job = jobWithBuild(db, tableBuild([], { dataTables: [{ name: "Roster Shifts", columns: [col("staffName"), col("shiftType")], firstRows: [] }] }));
    const n8n = memoryTables();
    const r = await setUpTables(db, job.id, n8n.maker);
    expect(r.made.map((t) => t.name)).toEqual([`Roster Shifts - job ${job.id.slice(0, 4)}`]);
    expect(r.notes[0]).toContain('Your data table "Roster Shifts" does not have the columns this workflow needs, and the office never changes a table');
    expect(n8n.tables.find((t) => t.id === "tblShifts0000002")).toEqual(TABLES[1]);

    // The job's own table lacks a column a later build declares: the owner is told the clicks, and nothing is made or changed.
    const later = jobWithBuild(db, tableBuild([], { dataTables: [{ ...ORDERS, columns: [...ORDERS.columns, col("pickupTime", "date")] }] }), { tables: [onRecord("tblOrders0000009", "Cafe Orders", "Cafe Orders")] });
    const has = memoryTables({ tables: [...TABLES, { id: "tblOrders0000009", name: "Cafe Orders", columns: ORDERS.columns }] });
    const r2 = await setUpTables(db, later.id, has.maker);
    expect(r2.made).toEqual([]);
    expect(r2.notes).toEqual([]);
    expect(r2.problems).toEqual([
      'The data table "Cafe Orders" has no column "pickupTime", and the office never changes a table. In n8n: open the "Data tables" tab of your project, open "Cafe Orders", and add that column with exactly that name (capitals included).',
    ]);
    expect(has.calls.filter((c) => c.startsWith("create"))).toEqual([]);
    expect(has.tables.at(-1)!.columns).toEqual(ORDERS.columns);
  });

  it("says what to type by hand when the first rows could not be written, without showing the secret", async () => {
    const db = openDb(":memory:");
    const job = jobWithBuild(db, cafeBuild());
    const n8n = memoryTables({ failRows: "n8n rejected the request (HTTP 400): invalid data." });
    const r = await setUpTables(db, job.id, n8n.maker);
    // The table is made and on the record all the same.
    expect(getFlow(db, job.id).tables!.map((t) => t.name)).toEqual(["Cafe Orders", "Cafe Settings"]);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toContain('The data table "Cafe Settings" was made, but its first rows could not be written (n8n rejected the request (HTTP 400): invalid data).');
    expect(r.problems[0]).toContain('add these rows by hand: setting = "token", value = "REPLACE_WITH_GENERATED_SECRET"; setting = "maxPerDay", value = "40".');
    expect(r.problems[0]).toContain("Where it says REPLACE_WITH_GENERATED_SECRET, type this job's secret");
    expect(JSON.stringify(r)).not.toContain(getFlow(db, job.id).webhookSecret!);
  });

  it("goes on when one table cannot be made, and loses nothing that was made", async () => {
    const db = openDb(":memory:");
    const job = jobWithBuild(db, cafeBuild());
    const n8n = memoryTables({ failCreate: (name) => (name === "Cafe Orders" ? "n8n returned HTTP 500." : null) });
    const r = await setUpTables(db, job.id, n8n.maker);
    expect(r.made.map((t) => t.name)).toEqual(["Cafe Settings"]);
    expect(getFlow(db, job.id).tables!.map((t) => t.name)).toEqual(["Cafe Settings"]);
    expect(r.problems).toEqual([
      'The data table "Cafe Orders" could not be made (n8n returned HTTP 500). In n8n: open the "Data tables" tab of your project and make it by hand with the columns "customer", "total", "paid", then press "Check again".',
    ]);
    // The next click makes only the one that is still missing.
    const next = await setUpTables(db, job.id, memoryTables({ tables: n8n.tables }).maker);
    expect(next.made.map((t) => t.name)).toEqual(["Cafe Orders"]);
    expect(getFlow(db, job.id).tables!.map((t) => t.name)).toEqual(["Cafe Settings", "Cafe Orders"]);
  });

  it("makes nothing when it cannot read n8n's tables, or n8n cannot say who uses one", async () => {
    const db = openDb(":memory:");
    const down = memoryTables();
    down.maker.listDataTables = async () => {
      throw new Error("n8n returned HTTP 503.");
    };
    expect(await setUpTables(db, jobWithBuild(db, cafeBuild()).id, down.maker)).toEqual({
      made: [], notes: [], problems: ["The data tables in your n8n could not be read (n8n returned HTTP 503), so no table was made. Try again in a minute."],
    });
    const unsure = memoryTables();
    unsure.maker.dataTableUsers = async () => {
      throw new Error("n8n returned HTTP 500.");
    };
    const job = jobWithBuild(db, tableBuild([], { dataTables: [{ name: "Roster Settings", columns: [col("setting")], firstRows: [] }] }));
    expect((await setUpTables(db, job.id, unsure.maker)).problems).toEqual([
      'The data table "Roster Settings" was not made: n8n could not say whether another workflow uses the data table "Roster Settings". Try again in a minute.',
    ]);
    expect(getFlow(db, job.id).tables).toBeUndefined();
    for (const n8n of [down, unsure]) expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual([]);
  });

  it("does not contact n8n at all for a build that declares no table", async () => {
    const db = openDb(":memory:");
    const n8n = memoryTables();
    expect(await setUpTables(db, jobWithBuild(db, tableBuild([])).id, n8n.maker)).toEqual({ made: [], notes: [], problems: [] });
    // A build written before the rule has no "dataTables" at all.
    expect(await setUpTables(db, jobWithBuild(db, SAMPLE_BUILD).id, n8n.maker)).toEqual({ made: [], notes: [], problems: [] });
    expect(n8n.calls).toEqual([]);
  });

  it("never uses a table that is on another job's record, or that a workflow names by its name only", async () => {
    const db = openDb(":memory:");
    const first = jobWithBuild(db, tableBuild([]), { tables: [onRecord("tblShifts0000002", "Roster Shifts", "Roster Shifts", false)] }, "Other Cafe: roster");
    const second = jobWithBuild(db, tableBuild([], { dataTables: [{ name: "Roster Shifts", columns: [col("staffName")], firstRows: [] }, { name: "Roster Settings", columns: [col("setting")], firstRows: [] }] }));
    expect(tableJob(db, second.id, null).elsewhere).toEqual([{ id: "tblShifts0000002", job: "Other Cafe: roster" }]);
    expect(ownedBy(getFlow(db, first.id)).things).toEqual(["tblShifts0000002"]);
    const n8n = memoryTables({
      users: {},
      workflows: [{ id: "wfByName", name: "Old import", nodes: [{ type: DATA_TABLE, parameters: { dataTableId: { __rl: true, mode: "name", value: "Roster Settings" } } }] }],
    });
    const r = await setUpTables(db, second.id, n8n.maker);
    const tag = second.id.slice(0, 4);
    expect(r.made.map((t) => t.name)).toEqual([`Roster Shifts - job ${tag}`, `Roster Settings - job ${tag}`]);
    expect(r.notes[0]).toContain('is used by "Other Cafe: roster (another job in the office)"');
    expect(r.notes[1]).toContain('is used by "Old import"');
  });
});

// ---------- the pass before every save ----------

describe("before a workflow is saved to n8n (prepareSave)", () => {
  it("makes the tables, then fills their real IDs into the job's build; a second time changes nothing", async () => {
    const db = openDb(":memory:");
    const job = jobWithBuild(db, cafeBuild());
    const n8n = memoryTables();
    useTableSource(n8n.maker);
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);
    const said: string[] = [];
    const r = await prepareSave(db, job.id, n8n.maker, (e) => said.push(e.type === "agent" ? e.message : e.type));
    expect(r.checked).toBe(true);
    expect(r.tables.made.map((t) => t.name)).toEqual(["Cafe Orders", "Cafe Settings"]);
    expect(r.open).toEqual([]);
    const [orders, settings] = getFlow(db, job.id).tables!;
    const build = loadJobFiles(db, job.id).build!;
    expect(nodeOf(build, "Save Order").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: orders.id, cachedResultName: "Cafe Orders" });
    expect(nodeOf(build, "Read Settings").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: settings.id, cachedResultName: "Cafe Settings" });
    expect(r.changed).toContain('"Save Order": "Cafe Orders" (dataTableId) was found in your n8n and its real ID was filled in.');
    expect(getFlow(db, job.id).handover).toMatchObject({ pending: false, owner: [], later: [] });
    expect(said.some((m) => m.startsWith("Kai: Checked all"))).toBe(true);
    // The stored build keeps Kai's stand-in for the secret; the file that leaves the office does not.
    expect(JSON.stringify(build)).not.toContain(getFlow(db, job.id).webhookSecret!);

    const again = await prepareSave(db, job.id, n8n.maker);
    expect(again.tables).toEqual({ made: [], notes: [], problems: [] });
    expect(again.changed.filter((c) => c.includes("dataTableId"))).toEqual([]);
    expect(loadJobFiles(db, job.id).build!.workflow).toEqual(build.workflow);
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(isRunning(job.id)).toBe(false);
  });

  it("puts what could not be made on the owner's list", async () => {
    const db = openDb(":memory:");
    const job = jobWithBuild(db, tableBuild([saveOrder()], { dataTables: [ORDERS] }));
    const n8n = memoryTables({ failCreate: () => "n8n returned HTTP 500." });
    useTableSource(n8n.maker);
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);
    const r = await prepareSave(db, job.id, n8n.maker);
    expect(r.open).toEqual([expect.stringContaining('The data table "Cafe Orders" could not be made (n8n returned HTTP 500).')]);
    expect(getFlow(db, job.id).handover!.owner).toEqual(r.open);
    // The step still names the table: nothing was invented.
    expect(nodeOf(loadJobFiles(db, job.id).build!, "Save Order").parameters.dataTableId).toEqual(byName("Cafe Orders"));
  });

  it("does nothing when n8n cannot be asked, while the team is still at the build, or while the job is being worked on", async () => {
    const db = openDb(":memory:");
    const n8n = memoryTables();
    useTableSource(n8n.maker);
    const job = jobWithBuild(db, cafeBuild());
    const runs = () => (db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE job_id = ?").get(job.id) as { n: number }).n;

    useHandoverTools(null);
    const noLine = await prepareSave(db, job.id, n8n.maker);
    expect(noLine).toMatchObject({ checked: false, tables: { made: [] } });
    expect(noLine.why).toContain("N8N_MCP_TOKEN is not set");

    useHandoverTools(fakeN8nWithTables({ source: null }).tools);
    updateJob(db, job.id, { stage: "build_qa", status: "waiting" });
    expect((await prepareSave(db, job.id, n8n.maker)).why).toBe("Kai and Rosa have not finished this build yet, so the check was not repeated.");

    updateJob(db, job.id, { stage: "done", status: "done" });
    const release = holdJob(job.id)!;
    expect((await prepareSave(db, job.id, n8n.maker)).why).toContain("The team is still working on this job");
    release();

    expect(n8n.calls).toEqual([]);
    expect(runs()).toBe(1);
    expect(getFlow(db, job.id).tables).toBeUndefined();
  });
});

// ---------- what Kai and Rosa are told ----------

describe("what Kai and Rosa are told about tables", () => {
  const TABLE_ARCHITECTURE = {
    ...SAMPLE_ARCHITECTURE,
    steps: SAMPLE_ARCHITECTURE.steps.map((s) => (s.name === "Append Order" ? { ...s, nodeType: DATA_TABLE, operation: "row / insert" } : s)),
  };
  function staffedJob(db: DB, build: unknown) {
    const job = jobWithBuild(db, build);
    for (const [agent, out] of [["maya", SAMPLE_BRIEF], ["arjun", SAMPLE_REQUIREMENTS], ["lena", TABLE_ARCHITECTURE], ["rosa", SAMPLE_QA_PASS]] as const) {
      insertRun(db, { job_id: job.id, agent_id: agent, status: "done", output_json: JSON.stringify(out), finished_at: new Date().toISOString() });
    }
    return job;
  }

  it("Kai is told which tables he may use only when the plan keeps something in a table, and never a table another workflow uses", async () => {
    const db = openDb(":memory:");
    const job = staffedJob(db, cafeBuild());
    const n8n = memoryTables({ tables: [...TABLES, { id: "t000000000000009", name: "[TEST] Roster Shifts", columns: [col("staffName")] }] });
    useTableSource(n8n.maker);
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);
    const facts = await gatherKaiFacts(TABLE_ARCHITECTURE as never, undefined, { db, jobId: job.id });
    expect(facts.tables).toEqual([{ name: "Roster Settings", columns: TABLES[0].columns }, { name: "Roster Shifts", columns: TABLES[1].columns }]);
    // A plan with no Data Table step: n8n's tables are not read at all.
    const calls = n8n.calls.length;
    expect((await gatherKaiFacts(SAMPLE_ARCHITECTURE as never, undefined, { db, jobId: job.id })).tables).toBeUndefined();
    expect((await gatherKaiFacts(TABLE_ARCHITECTURE as never)).tables).toBeUndefined();
    expect(n8n.calls.length).toBe(calls);

    const input = buildInput(db, "kai", loadJobFiles(db, job.id), { facts });
    expect(input).toContain("## n8n's own data tables this workflow may use");
    expect(input).toContain('- "Roster Settings": setting (string), value (string)');
    expect(input).not.toContain("Shared Entries");
    expect(input).not.toContain("[TEST] Roster Shifts");
    // A first build has nothing of his own to keep.
    expect(input).not.toContain("your previous dataTables");
    // Without the facts (no line to n8n) the block is left out, not shown empty.
    expect(buildInput(db, "kai", loadJobFiles(db, job.id), { facts: { logins: null } })).not.toContain("n8n's own data tables");
  });

  it("in a pass that changes his build, Kai gets the tables he declared; Rosa sees them with the workflow", async () => {
    const db = openDb(":memory:");
    const b = tableBuild([saveOrder(byName("Cafe Orders"), { customer: "={{ $json.customer }}", pickupTime: "={{ $json.pickup }}" })], { dataTables: [ORDERS] });
    const job = staffedJob(db, b);
    const report = await checkHandover(b, fakeN8nWithTables({ source: memoryTables().maker, job: jobOf(b.dataTables) }).tools);
    expect(itemsForKai(report)).toHaveLength(1);
    const pass = buildInput(db, "kai", loadJobFiles(db, job.id), { handover: report, facts: { logins: [] } });
    expect(pass).toContain("## File: your previous dataTables (keep them unless the change is about a table)");
    expect(pass).toContain('"name": "Cafe Orders"');
    for (const extra of [{ change: { note: "Also save the pickup time." } }, { qaRound: 2 }]) {
      expect(buildInput(db, "kai", loadJobFiles(db, job.id), extra)).toContain("## File: your previous dataTables");
    }
    const rosa = buildInput(db, "rosa", loadJobFiles(db, job.id), { qaRound: 1 });
    expect(rosa).toContain("## File: data tables Kai declared");
    // A build without tables adds nothing to either input.
    const plain = staffedJob(db, SAMPLE_BUILD);
    expect(buildInput(db, "rosa", loadJobFiles(db, plain.id), { qaRound: 1 })).not.toContain("data tables Kai declared");
    expect(buildInput(db, "kai", loadJobFiles(db, plain.id), { qaRound: 2 })).not.toContain("your previous dataTables");
  });

  it("Kai's rules say how to declare a table, and that the office makes it", () => {
    const rules = src("agents/kai.md");
    for (const text of ["`dataTables`", "leave the value empty", "Do not declare `id`, `createdAt` or `updatedAt`", "The office never points a job at a table another workflow uses", "`REPLACE_WITH_GENERATED_SECRET` in that first row"]) {
      expect(rules, `Kai's rules should say: ${text}`).toContain(text);
    }
  });
});

// ---------- the pipeline ----------

describe("the pipeline and a build that declares a table", () => {
  type Reply = { tool: string; input: unknown };
  function fakeModel(queues: Record<string, Reply[]>) {
    const requests: Array<StreamRequest & { tool: string }> = [];
    let m = 0;
    const streamer: ModelStreamer = {
      async stream(req) {
        const tool = req.tools[0]?.name ?? "chat";
        requests.push({ ...structuredClone({ ...req, signal: undefined }), tool });
        const r = queues[tool]?.shift();
        if (!r) throw new Error(`fake model: nothing queued for ${tool}`);
        return {
          id: `msg_t${++m}`, type: "message", role: "assistant", model: req.model,
          content: [{ type: "tool_use", id: `toolu_t${++m}`, name: r.tool, input: r.input }],
          stop_reason: "tool_use", stop_sequence: null,
          usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        } as unknown as FinalMessage;
      },
    };
    return { streamer, requests };
  }
  const out = (tool: string, input: unknown): Reply => ({ tool, input });
  const text = (req: StreamRequest) => JSON.stringify(req.messages);

  it("builds and checks against the declared table, makes nothing while the team works, and makes it when the owner saves", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, `Table Cafe ${++n}`);
    const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
    insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
    updateJob(db, job.id, { stage: "requirements", status: "active" });
    const dir = path.join(tmp, client.slug, job.id);

    // The sample workflow, with one more step that saves the order in one of n8n's own tables.
    const architecture = {
      ...SAMPLE_ARCHITECTURE,
      steps: [...SAMPLE_ARCHITECTURE.steps, { order: 5, name: "Save Order", nodeType: DATA_TABLE, operation: "row / insert", purpose: "Keep the order", dataIn: "parsed fields", dataOut: "row", onError: "continue and notify" }],
    };
    const build = {
      ...SAMPLE_BUILD,
      workflow: {
        ...SAMPLE_WORKFLOW,
        nodes: [...SAMPLE_WORKFLOW.nodes, { ...saveOrder(), position: [880, 0], onError: "continueRegularOutput", retryOnFail: true, maxTries: 3 }],
        connections: { ...SAMPLE_WORKFLOW.connections, "Kitchen Alert": { main: [[{ node: "Save Order", type: "main", index: 0 }]] } },
      },
      dataTables: [ORDERS],
    };
    const n8n = memoryTables();
    useTableSource(n8n.maker);
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);
    const model = fakeModel({
      submit_requirements: [out("submit_requirements", SAMPLE_REQUIREMENTS)],
      submit_architecture: [out("submit_architecture", architecture)],
      submit_workflow: [out("submit_workflow", build)],
      submit_qa: [out("submit_qa", SAMPLE_QA_PASS)],
      submit_security: [out("submit_security", SAMPLE_SECURITY)],
      submit_docs: [out("submit_docs", SAMPLE_DOCS)],
      submit_proposal: [out("submit_proposal", SAMPLE_PROPOSAL)],
    });
    await runPipeline(db, job.id, model.streamer);
    gateDecision(db, job.id, model.streamer, { action: "approve" });
    for (let i = 0; i < 600 && isRunning(job.id); i++) await new Promise((r) => setTimeout(r, 5));
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });

    // Kai was told which of n8n's tables he may use, and built once: the check found nothing to send back.
    const kai = model.requests.filter((r) => r.tool === "submit_workflow");
    expect(kai).toHaveLength(1);
    expect(text(kai[0])).toContain("n8n's own data tables this workflow may use");
    // Nothing was made in n8n while the team worked.
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual([]);
    expect(getFlow(db, job.id).tables).toBeUndefined();
    const stored = loadJobFiles(db, job.id).build!;
    expect(stored.dataTables).toEqual([ORDERS]);
    expect(nodeOf(stored, "Save Order").parameters.dataTableId).toEqual(byName("Cafe Orders"));
    // The owner is told what happens at saving time, and it is not on the "You must do this" list.
    const later = 'The office makes the data table "Cafe Orders" when the workflow is saved to n8n (the step "Save Order" uses it).';
    expect(getFlow(db, job.id).handover!.later).toEqual([later]);
    expect(JSON.stringify(getFlow(db, job.id).handover!.owner ?? [])).not.toContain("Cafe Orders");
    expect(fs.readFileSync(path.join(dir, "you-must-do-this.md"), "utf8")).toContain(`## The office does this when you save the workflow to n8n\n- ${later}`);
    expect(fs.readFileSync(path.join(dir, "build-notes.md"), "utf8")).toContain('- "Cafe Orders": customer (string), total (number), paid (boolean)');
    // Rosa saw the declared table; the agents after her were given nothing new.
    expect(text(model.requests.find((r) => r.tool === "submit_qa")!)).toContain("data tables Kai declared");
    for (const tool of ["submit_security", "submit_docs", "submit_proposal"]) expect(text(model.requests.find((r) => r.tool === tool)!)).not.toMatch(/data tables Kai declared|dataTables|firstRows/);

    // The owner saves the workflow: now the table is made and its ID filled in.
    const saved = await prepareSave(db, job.id, n8n.maker);
    expect(saved.tables.made.map((t) => t.name)).toEqual(["Cafe Orders"]);
    expect(nodeOf(loadJobFiles(db, job.id).build!, "Save Order").parameters.dataTableId).toMatchObject({ value: getFlow(db, job.id).tables![0].id, cachedResultName: "Cafe Orders" });
    expect(getFlow(db, job.id).handover!.later).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "workflow.json"), "utf8")).nodes.find((x: { name: string }) => x.name === "Save Order").parameters.dataTableId.value).toBe(getFlow(db, job.id).tables![0].id);
  });
});

// ---------- the n8n client and the guards ----------

describe("making a table in n8n (lib/n8n-client.ts)", () => {
  type Call = { method: string; path: string; body?: unknown };
  const client = (replies: Array<{ status?: number; json: unknown }>) => {
    const calls: Call[] = [];
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", path: new URL(String(input)).pathname, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      const r = replies.shift() ?? { json: {} };
      return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
    }) as typeof fetch;
    return { c: createN8nClient({ baseUrl: "https://n8n.example.test", apiKey: "k", fetchImpl: impl, sleep: async () => {} }), calls };
  };
  const columns = [col("setting"), col("value")];
  const rows = [{ setting: "token", value: "abc" }, { setting: "maxPerDay", value: "40" }];
  const reply = { id: "abcDEF1234567890", name: "Cafe Settings", projectId: "p", columns: [{ id: "c2", name: "value", type: "string", index: 1 }, { id: "c1", name: "setting", type: "string", index: 0 }] };

  it("sends one request that makes the table and one that writes its first rows, and nothing else", async () => {
    const { c, calls } = client([{ status: 201, json: reply }, { json: { success: true, insertedRows: 2 } }]);
    expect(await c.createDataTable({ name: "Cafe Settings", columns, rows })).toEqual({ table: { id: "abcDEF1234567890", name: "Cafe Settings", columns }, rowsAdded: 2, rowsProblem: null });
    expect(calls).toEqual([
      { method: "POST", path: "/api/v1/data-tables", body: { name: "Cafe Settings", columns } },
      { method: "POST", path: "/api/v1/data-tables/abcDEF1234567890/rows", body: { data: rows, returnType: "count" } },
    ]);
    // Without first rows: the one request.
    const bare = client([{ status: 201, json: reply }]);
    expect(await bare.c.createDataTable({ name: "Cafe Settings", columns })).toMatchObject({ rowsAdded: 0, rowsProblem: null });
    expect(bare.calls).toHaveLength(1);
  });

  it("never sends a request twice: a table or a row made twice could not be taken back", async () => {
    const refused = client([{ status: 500, json: { message: "boom" } }]);
    await expect(refused.c.createDataTable({ name: "Cafe Settings", columns, rows })).rejects.toThrow("HTTP 500");
    expect(refused.calls).toHaveLength(1);
    // The table was made but its rows were refused: the table is reported, with the reason, and the rows are not sent again.
    const half = client([{ status: 201, json: reply }, { status: 500, json: { message: "boom" } }]);
    const r = await half.c.createDataTable({ name: "Cafe Settings", columns, rows });
    expect(r).toMatchObject({ table: { id: "abcDEF1234567890" }, rowsAdded: 0 });
    expect(r.rowsProblem).toContain("HTTP 500");
    expect(half.calls).toHaveLength(2);
    // n8n answered without an id: nothing to write rows into.
    const noId = client([{ status: 201, json: { name: "Cafe Settings" } }]);
    await expect(noId.c.createDataTable({ name: "Cafe Settings", columns, rows })).rejects.toThrow("did not return an id");
    expect(noId.calls).toHaveLength(1);
  });
});

describe("who may make a table, and when (guards)", () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(rel);
      return /\.(ts|tsx|mts)$/.test(e.name) ? [rel] : [];
    });
  const files = ["lib", "app", "components", "scripts"].flatMap(walk);
  const using = (pattern: RegExp) => files.filter((f) => pattern.test(src(f))).sort();

  it("one file makes a table, and only where the owner saves a workflow to n8n", () => {
    expect(using(/\.createDataTable\(/)).toEqual(["lib/handover/setup.ts"]);
    expect(using(/\bsetUpTables\(/)).toEqual(["lib/handover/save.ts", "lib/handover/setup.ts", "lib/self-fix/loop.ts"]);
    // The two buttons, and the proof command (`npm run proof:autofill`): it does the save of "Upload [TEST] copy" for a
    // made-up job on a scratch copy of the database, and needs the owner's yes each time.
    expect(using(/\bprepareSave\(/)).toEqual(["app/api/jobs/[id]/push/route.ts", "app/api/jobs/[id]/test-run/route.ts", "lib/handover/save.ts", "scripts/proof-autofill.ts"]);
    // Only the n8n client knows n8n's address for tables.
    expect(using(/\/data-tables/)).toEqual(["lib/n8n-client.ts"]);
    // The team at work, a rebuild, a change and the finish line never make a table by themselves.
    for (const f of ["lib/orchestrator.ts", "lib/rebuild.ts", "lib/self-fix/change.ts", "lib/self-fix/finish.ts", "lib/handover/check.ts", "lib/handover/run.ts", "lib/handover/tables.ts", "lib/n8n-jobs.ts"]) {
      expect(src(f), `${f} must not make a table`).not.toMatch(/setUpTables|prepareSave|createDataTable/);
    }
    // Making tables never touches a workflow and never starts a run.
    for (const f of ["lib/handover/setup.ts", "lib/handover/save.ts"]) {
      expect(src(f)).not.toMatch(/execute_workflow|startTestRun|updateWorkflow|createWorkflow|deleteTestWorkflow|archiveWorkflow|callTool|"POST"|"PUT"|"DELETE"|"PATCH"/);
    }
  });

  it("tells the owner where data tables are in n8n as n8n's own documentation does", () => {
    // n8n's documentation, read on 2026-12-08: "In your n8n project, select the Data tables tab." The office's
    // first words said "left menu", which nobody had looked up (found right after the proof).
    expect(using(/left menu\s*["“]Data tables/i)).toEqual([]);
    expect(src("README.md")).not.toMatch(/left menu\s*["“]Data tables/i);
    expect(using(/["“]Data tables["”] tab of your project/)).toEqual([
      "lib/handover/run.ts", "lib/handover/setup.ts", "lib/handover/tables.ts", "lib/job-tools.ts", "lib/save-words.ts", "lib/self-fix/finish.ts", "scripts/proof-autofill.ts",
    ]);
    // The documentation names no clicks for deleting a table, so the office names none either.
    expect(src("lib/job-tools.ts")).toContain("open the “Data tables” tab of your project and delete the table there.");
  });

  it("the tables are made and the check repeated before the workflow leaves the office", () => {
    const push = src("app/api/jobs/[id]/push/route.ts");
    expect(push.indexOf("await prepareSave(db")).toBeGreaterThan(-1);
    expect(push.indexOf("await prepareSave(db")).toBeLessThan(push.indexOf("await pushJobToN8n(db"));
    // What the check changed just now is not the build the tests passed on: the owner is asked, as for any untested build.
    expect(push.slice(push.indexOf("await prepareSave(db"), push.indexOf("await pushJobToN8n(db"))).toContain('buildTested(db, id) === "not_passed" && body?.untested !== true');
    const copy = src("app/api/jobs/[id]/test-run/route.ts");
    expect(copy.indexOf("await prepareSave(db")).toBeGreaterThan(-1);
    expect(copy.indexOf("await prepareSave(db")).toBeLessThan(copy.indexOf("await createTestCopy(db"));
    // "Test and fix": the tables are made before its own check of every step, and again after a fix of Kai's.
    const loop = src("lib/self-fix/loop.ts");
    expect(loop.split("await tablesReady()").length - 1).toBe(2);
    for (const part of loop.split("await tablesReady()").slice(1)) expect(part.indexOf("checkEveryStep(db, jobId, pub, tools)")).toBeGreaterThan(-1);
    expect(loop.indexOf("await tablesReady()")).toBeLessThan(loop.indexOf("checkEveryStep(db, jobId, pub, tools)"));
  });
});
