import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KNOWN, kindsOfNotChecked } from "@/lib/cant-do";
import { checkHandover, itemsForKai, withSecret, GENERATED_SECRET_STANDIN } from "@/lib/handover/check";
import { parseDefinition } from "@/lib/handover/definition";
import { jobSecret, newSecret, ownedBy } from "@/lib/handover/run";
import { DATA_TABLE, tableChoice, tableLists, tableNamed } from "@/lib/handover/tables";
import { createClient, createJob, getFlow, openDb, setFlow, type JobFlowState } from "@/lib/db";
import { officeRecord } from "@/lib/job-delete";
import { createN8nClient } from "@/lib/n8n-client";
import type { Build } from "@/lib/schemas/team";
import { TABLE_GET_DEF, TABLE_INSERT_DEF, TABLE_UPSERT_DEF, TABLES, byName, fakeN8nWithTables, fakeTables, tableBuild, tableStep } from "./tables-fixtures";

/**
 * Autofill, step 1 (the owner's request of 2026-12-08): a step that takes no
 * login (n8n's own data tables) is looked up by name like any other, a table
 * another workflow uses is never taken, n8n's false "subnodes" alarm is
 * dropped, and a secret is letters and numbers only.
 */

const src = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
const nodeOf = (b: Build, name: string) => b.workflow.nodes.find((n) => n.name === name)!;
const kinds = (r: Awaited<ReturnType<typeof checkHandover>>) => r.items.map((i) => i.kind);

describe("n8n's definition of a Data Table step", () => {
  it("has no login, a table chooser, and lists of the table's columns", () => {
    const get = parseDefinition(TABLE_GET_DEF);
    expect(get.credentialTypes).toEqual([]);
    expect(get.pinned).toEqual({ resource: "row", operation: "get" });
    expect(get.lookups.map((l) => `${l.path}:${l.method}`)).toEqual([
      "dataTableId:tableSearch", "filters.conditions.keyName:getDataTableColumns", "filters.conditions.condition:getConditionsForColumn", "orderByColumn:getDataTableColumns",
    ]);
    expect(get.lookups[0].modes).toEqual(["list", "name", "id"]);
    expect(parseDefinition(TABLE_INSERT_DEF).mappers).toEqual(["columns"]);
    // The definition writes a list's first entry and "the rest" separately: the same field twice.
    expect(parseDefinition(TABLE_UPSERT_DEF).lookups.filter((l) => l.path === "filters.conditions.keyName")).toHaveLength(2);
  });
});

describe("reading n8n's data tables (lib/n8n-client.ts)", () => {
  type Call = { method: string; url: string };
  const client = (replies: unknown[]) => {
    const calls: Call[] = [];
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url: String(input) });
      return new Response(JSON.stringify(replies.shift() ?? {}), { status: 200 });
    }) as typeof fetch;
    return { c: createN8nClient({ baseUrl: "https://n8n.example.test", apiKey: "k", fetchImpl: impl, sleep: async () => {} }), calls };
  };

  it("lists every table with its columns in order, page by page, and keeps nothing else", async () => {
    const { c, calls } = client([
      { data: [{ id: "t1", name: "Orders", projectId: "p", sizeBytes: 5, columns: [{ id: "c2", name: "total", type: "number", index: 1 }, { id: "c1", name: "customer", type: "string", index: 0 }] }], nextCursor: "next" },
      { data: [{ id: "t2", name: "Empty", columns: [] }], nextCursor: null },
    ]);
    expect(await c.listDataTables()).toEqual([
      { id: "t1", name: "Orders", columns: [{ name: "customer", type: "string" }, { name: "total", type: "number" }] },
      { id: "t2", name: "Empty", columns: [] },
    ]);
    expect(calls.map((x) => `${x.method} ${new URL(x.url).pathname}${new URL(x.url).search}`)).toEqual(["GET /api/v1/data-tables?limit=100", "GET /api/v1/data-tables?limit=100&cursor=next"]);
  });

  it("says who uses a table, and how many users the key may not see", async () => {
    const { c, calls } = client([{ data: [{ type: "parentWorkflow", id: "w1", name: "Payroll export" }], nextCursor: null, inaccessibleCount: 2 }]);
    expect(await c.dataTableUsers("t1")).toEqual({ users: [{ id: "w1", name: "Payroll export", type: "parentWorkflow" }], hidden: 2 });
    expect(new URL(calls[0].url).pathname).toBe("/api/v1/data-tables/t1/dependencies");
    expect(calls[0].method).toBe("GET");
  });

  it("has no way to read a row, and nothing but the client talks to n8n about tables", () => {
    const client = src("lib/n8n-client.ts");
    expect(client).not.toMatch(/"GET", `\/data-tables\/[^`]*rows/);
    for (const file of ["lib/handover/tables.ts", "lib/handover/check.ts", "lib/handover/run.ts"]) {
      expect(src(file), `${file} must not call n8n's table address itself`).not.toMatch(/\/data-tables/);
      // Reading only: none of them can create, change, run or delete anything.
      expect(src(file)).not.toMatch(/execute_workflow|startTestRun|updateWorkflow|createWorkflow|deleteTestWorkflow|callTool|"POST"|"PUT"|"DELETE"|"PATCH"/);
    }
  });
});

describe("the lists of a Data Table step (lib/handover/tables.ts)", () => {
  it("answers the step's two lists from one read of n8n, and nothing for another kind of step", async () => {
    const n8n = fakeTables();
    const lists = tableLists(n8n.source);
    const q = { nodeType: DATA_TABLE, version: 1.1, methodType: "listSearch" as const };
    expect(await lists.list({ ...q, methodName: "tableSearch" })).toEqual(TABLES.map((t) => ({ name: t.name, value: t.id })));
    const columns = await lists.list({ ...q, methodType: "loadOptions", methodName: "getDataTableColumns", currentNodeParameters: { dataTableId: { __rl: true, mode: "list", value: "tblShifts0000002" } } });
    expect(columns!.map((c) => c.value)).toEqual(["staffName", "weekStart", "hours", "id", "createdAt", "updatedAt"]);
    expect(columns!.find((c) => c.value === "id")!.name).toContain("never write it");
    // By name too (n8n's own example writes a table by its name).
    const named = await lists.list({ ...q, methodType: "loadOptions", methodName: "getDataTableColumns", currentNodeParameters: { dataTableId: { __rl: true, mode: "name", value: "roster settings" } } });
    expect(named!.map((c) => c.value).slice(0, 2)).toEqual(["setting", "value"]);
    expect(n8n.asked.lists).toBe(1);

    // A list n8n shows only in its editor, and any other kind of step: not answered here.
    expect(await lists.list({ ...q, methodType: "loadOptions", methodName: "getConditionsForColumn" })).toBeNull();
    expect(await lists.list({ ...q, nodeType: "n8n-nodes-base.slack", methodName: "getChannels" })).toBeNull();
    expect(await lists.usedBy({ nodeType: "n8n-nodes-base.slack", methodName: "getChannels", value: "C1" })).toBeNull();
    await expect(lists.list({ ...q, methodType: "loadOptions", methodName: "getDataTableColumns", currentNodeParameters: {} })).rejects.toThrow("not chosen yet");
  });

  it("says who uses a table, asked once per table", async () => {
    const n8n = fakeTables({ users: { t9: { users: [{ id: "w1", name: "", type: "parentWorkflow" }], hidden: 1 } } });
    const lists = tableLists(n8n.source);
    const q = { nodeType: DATA_TABLE, methodName: "tableSearch" };
    expect(await lists.usedBy({ ...q, value: "t9" })).toEqual([{ id: "w1", name: "w1" }, { id: "", name: "1 more that this API key may not see" }]);
    expect(await lists.usedBy({ ...q, value: "t9" })).toHaveLength(2);
    expect(await lists.usedBy({ ...q, value: "free" })).toEqual([]);
    expect(n8n.asked.users).toEqual(["t9", "free"]);
  });

  it("reads what a table chooser says, and finds a table by its name", () => {
    expect(tableChoice({ dataTableId: { __rl: true, mode: "list", value: "abc", cachedResultName: "Orders" } })).toEqual({ id: "abc", name: "Orders" });
    expect(tableChoice({ dataTableId: { __rl: true, mode: "name", value: "Orders" } })).toEqual({ id: "", name: "Orders" });
    expect(tableChoice({ dataTableId: { __rl: true, mode: "id", value: "={{ $json.table }}" } })).toEqual({ id: "", name: "" });
    expect(tableChoice({})).toEqual({ id: "", name: "" });
    const two = [{ name: "Orders" }, { name: "orders" }];
    expect(tableNamed(two, "Orders")).toBe(two[0]);
    expect(tableNamed(two, "ORDERS")).toBeNull(); // two tables differ only in capitals: no choice is made
    expect(tableNamed([{ name: "Orders" }], "orders")).toEqual({ name: "Orders" });
  });
});

describe("Kai's check and a step that takes no login", () => {
  it("fills in a table's real ID from its name, with no login to read it through", async () => {
    const b = tableBuild([tableStep("Read Settings", "get", { dataTableId: byName("roster settings"), filters: { conditions: [{ keyName: "setting", condition: "eq", keyValue: "pin" }] } })]);
    const n8n = fakeN8nWithTables();
    const r = await checkHandover(b, n8n.tools);
    expect(nodeOf(r.build, "Read Settings").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: "tblSettings00001", cachedResultName: "Roster Settings" });
    expect(r.changed).toEqual(['"Read Settings": "Roster Settings" (dataTableId) was found in your n8n and its real ID was filled in.']);
    expect(r.items).toEqual([]);
    // The column the step filters on exists in that table; n8n's lookup tool (which needs a login) was never asked.
    expect(r.confirmed).toContain('"Read Settings": filters.conditions[0].keyName "setting" exists (read from your n8n).');
    expect(n8n.asked.lookups).toEqual([]);
    // The one drop-down n8n shows only in its editor is said once, not guessed and not blamed on a missing login.
    expect(r.notChecked).toEqual(['1 value of the step "Read Settings" could not be looked up (for example filters.conditions[0].condition): it takes no login, and n8n shows this list only inside its editor.']);
    expect(JSON.stringify(r)).not.toContain("no saved login yet");
    // It is a limit of the office, so it is on the "Can't do yet" list and counted where it is met (seen in the proof of 2026-12-08).
    expect(kindsOfNotChecked(r.notChecked)).toEqual(["list_only_in_editor"]);
    expect(KNOWN.list_only_in_editor.now).toContain('"Could not be checked"');
  });

  it("turns a table named by its name only into its real ID as well", async () => {
    const b = tableBuild([tableStep("Read Settings", "get", { dataTableId: { __rl: true, mode: "name", value: "Roster Settings" } })]);
    const r = await checkHandover(b, fakeN8nWithTables().tools);
    expect(nodeOf(r.build, "Read Settings").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: "tblSettings00001", cachedResultName: "Roster Settings" });
    expect(r.items).toEqual([]);
  });

  it("never takes a table another workflow uses, by name or by ID, and says which workflow", async () => {
    const named = await checkHandover(tableBuild([tableStep("Save Entry", "insert", { dataTableId: byName("Shared Entries"), columns: { mappingMode: "defineBelow", value: { name: "={{ $json.name }}" } } })]), fakeN8nWithTables().tools);
    expect(nodeOf(named.build, "Save Entry").parameters.dataTableId).toEqual(byName("Shared Entries"));
    expect(kinds(named)).toEqual(["taken"]);
    expect(named.items[0].problem).toBe('The step "Save Entry" names "Shared Entries" (dataTableId), which the workflow "Payroll export" already uses.');
    expect(named.items[0].owner).toContain("the office never points a job at something another workflow uses");
    expect(named.changed).toEqual([]);

    // An ID can come from an example workflow: it is a finding all the same, and never quietly confirmed.
    for (const chooser of [{ __rl: true, mode: "list", value: "tblShared0000003", cachedResultName: "Shared Entries" }, { __rl: true, mode: "name", value: "Shared Entries" }]) {
      const r = await checkHandover(tableBuild([tableStep("Save Entry", "insert", { dataTableId: chooser, columns: { mappingMode: "autoMapInputData", value: {} } })]), fakeN8nWithTables().tools);
      expect(kinds(r)).toEqual(["taken"]);
      expect(r.confirmed).toEqual([]);
      expect(nodeOf(r.build, "Save Entry").parameters.dataTableId).toEqual(chooser);
    }
  });

  it("takes a table that only this job's own workflows use", async () => {
    const b = tableBuild([tableStep("Save Entry", "insert", { dataTableId: byName("Shared Entries"), columns: { mappingMode: "defineBelow", value: { name: "={{ $json.name }}" } } })]);
    const r = await checkHandover(b, fakeN8nWithTables().tools, { owns: { workflows: ["wfOther"], things: [] } });
    expect(nodeOf(r.build, "Save Entry").parameters.dataTableId).toMatchObject({ value: "tblShared0000003" });
    expect(r.items).toEqual([]);
    // A thing that is this job's own is never asked about at all.
    const n8n = fakeTables();
    const mine = await checkHandover(b, fakeN8nWithTables({ source: n8n.source }).tools, { owns: { workflows: [], things: ["tblShared0000003"] } });
    expect(mine.items).toEqual([]);
    expect(n8n.asked.users).toEqual([]);
  });

  it("does not choose a table when n8n cannot say who uses it", async () => {
    const n8n = fakeTables({ users: { tblSettings00001: new Error("n8n returned HTTP 500.") } });
    const r = await checkHandover(tableBuild([tableStep("Read Settings", "get", { dataTableId: byName("Roster Settings") })]), fakeN8nWithTables({ source: n8n.source }).tools);
    expect(kinds(r)).toEqual(["taken"]);
    expect(r.items[0].problem).toContain("n8n could not say whether another workflow already uses it");
    expect(nodeOf(r.build, "Read Settings").parameters.dataTableId).toEqual(byName("Roster Settings"));
  });

  it("only looks, without judging who uses what, when it investigates a step of a workflow that is already in n8n", async () => {
    const n8n = fakeTables();
    const b = tableBuild([tableStep("Save Entry", "insert", { dataTableId: { __rl: true, mode: "list", value: "tblShared0000003", cachedResultName: "Shared Entries" }, columns: { mappingMode: "autoMapInputData", value: {} } })]);
    const r = await checkHandover(b, fakeN8nWithTables({ source: n8n.source }).tools, { owns: "not judged" });
    expect(r.items).toEqual([]);
    expect(r.confirmed).toEqual(['"Save Entry": dataTableId "Shared Entries" exists (read from your n8n).']);
    expect(n8n.asked.users).toEqual([]);
  });

  it("gives Kai the real tables when the one he named does not exist, and blames no account", async () => {
    const r = await checkHandover(tableBuild([tableStep("Read Settings", "get", { dataTableId: byName("Staff Roster") })]), fakeN8nWithTables().tools);
    expect(kinds(r)).toEqual(["not_found"]);
    const [item] = itemsForKai(r);
    expect(item.problem).toBe('In the step "Read Settings", dataTableId is not filled in. Kai named "Staff Roster", which is not in the list.');
    expect(item.kai).toContain("What really exists there (read from the owner's n8n):");
    expect(item.kai).toContain('- "Roster Shifts" (value "tblShifts0000002")');
    expect(item.owner).toContain("Your n8n has: Roster Settings, Roster Shifts, Shared Entries.");
    expect(item.owner).not.toMatch(/login|account|workspace/);
    expect(item.missing).toBeUndefined();
    expect(item.lesson!.fix).toContain("Never copy an ID from an example");

    // An n8n with no table at all is an answer, not a failure.
    const none = await checkHandover(tableBuild([tableStep("Read Settings", "get", { dataTableId: byName("Staff Roster") })]), fakeN8nWithTables({ source: fakeTables({ tables: [] }).source }).tools);
    expect(itemsForKai(none)[0].kai).toContain("- (nothing yet)");
    expect(none.items[0].owner).toContain("Your n8n has: nothing of that kind yet.");
  });

  it("says a missing table once, not again for every column that depends on it", async () => {
    const step = tableStep("Read Settings", "get", { dataTableId: byName("Staff Roster"), filters: { conditions: [{ keyName: "setting", condition: "eq", keyValue: "pin" }] } });
    const r = await checkHandover(tableBuild([step]), fakeN8nWithTables().tools);
    expect(kinds(r)).toEqual(["not_found"]);
    expect(r.notChecked).toHaveLength(1);
    expect(r.notChecked[0]).toContain("n8n shows this list only inside its editor");
  });

  it("compares mapped and filtered columns with the table's real columns, capitals included", async () => {
    const save = tableStep("Save Shift", "upsert", {
      dataTableId: byName("Roster Shifts"),
      filters: { conditions: [{ keyName: "staffname", condition: "eq", keyValue: "={{ $json.name }}" }, { keyName: "id", condition: "eq", keyValue: "={{ $json.id }}" }, { keyName: "shift", condition: "eq", keyValue: "late" }] },
      columns: { mappingMode: "defineBelow", value: { StaffName: "={{ $json.name }}", weekStart: "={{ $json.week }}", notes: "={{ $json.notes }}" }, matchingColumns: ["weekstart"] },
    });
    const r = await checkHandover(tableBuild([save]), fakeN8nWithTables().tools);
    const columns = nodeOf(r.build, "Save Shift").parameters.columns as { value: Record<string, unknown>; matchingColumns: string[] };
    // A name that differs only in capitals is corrected; a column that does not exist goes to Kai with the real ones.
    expect(Object.keys(columns.value).sort()).toEqual(["notes", "staffName", "weekStart"]);
    expect(columns.matchingColumns).toEqual(["weekStart"]);
    expect(r.changed).toContain('"Save Shift": the mapped column "StaffName" is really called "staffName" there, and was corrected.');
    const mapping = r.items.find((i) => i.problem.includes('maps the column "notes"'))!;
    expect(mapping.kai).toContain("The real columns there (read from the owner's n8n): \"staffName\", \"weekStart\", \"hours\"");
    // The filter: a column written with other capitals is corrected too; n8n's own "id" column is a real column.
    const filters = (nodeOf(r.build, "Save Shift").parameters.filters as { conditions: Array<{ keyName: string }> }).conditions;
    expect(filters.map((c) => c.keyName)).toEqual(["staffName", "id", "shift"]);
    expect(r.changed).toContain('"Save Shift": filters.conditions[0].keyName "staffname" is really written "staffName" there, and was corrected.');
    expect(r.confirmed).toContain('"Save Shift": filters.conditions[1].keyName "id (n8n fills this in itself: never write it)" exists (read from your n8n).');
    // A column that is not in the table at all is a finding, once (the definition describes that field twice).
    const filter = r.items.filter((i) => i.problem.includes("filters.conditions[2].keyName"));
    expect(filter).toHaveLength(1);
    expect(filter[0].kind).toBe("not_found");
    expect(filter[0].problem).toBe('The step "Save Shift" points at "shift" (filters.conditions[2].keyName), which your n8n does not have.');
    expect(filter[0].missing).toBeUndefined();
  });

  it("reads the columns of a step that only writes from another kind of the same step", async () => {
    const n8n = fakeN8nWithTables();
    const r = await checkHandover(tableBuild([tableStep("Add Shift", "insert", { dataTableId: byName("Roster Shifts"), columns: { mappingMode: "defineBelow", value: { staffName: "={{ $json.name }}", hours: "={{ $json.hours }}" } } })]), n8n.tools);
    expect(r.items).toEqual([]);
    expect(r.confirmed).toContain('"Add Shift": the 2 mapped columns exist there (read from your n8n).');
    expect(n8n.asked.definitions.some((q) => q.operation === "get")).toBe(true);
  });

  it("says plainly what to do when the office has no way to read n8n's tables", async () => {
    const r = await checkHandover(tableBuild([tableStep("Read Settings", "get", { dataTableId: byName("Roster Settings"), filters: { conditions: [{ keyName: "setting", condition: "eq", keyValue: "x" }] } })]), fakeN8nWithTables({ source: null }).tools);
    expect(kinds(r)).toEqual(["unfilled"]);
    expect(r.items[0].owner).toBe('The step "Read Settings": "dataTableId" is not chosen, and n8n could not list the choices (n8n shows this list only inside its editor). In n8n: open the workflow, double-click the step, and choose the value in that field from its list.');
    expect(JSON.stringify(r)).not.toContain("no saved login yet");
  });

  it("still says 'no saved login yet' for a step that does take a login and has none", async () => {
    const SLACK = "## n8n-nodes-base.slack (v27)\n\n```typescript\n/**\n * Slack Node - Version 2.7\n */\n\ninterface Credentials {\n  slackOAuth2Api: CredentialReference;\n}\n\nexport type SlackV27Params = {\n/**\n * Channel\n * @searchListMethod getChannels\n */\n    channelId?: { __rl: true; mode: 'list' | 'id'; value: string };\n};\n```";
    const b = tableBuild([{ id: "s", name: "Post", type: "n8n-nodes-base.slack", typeVersion: 2.7, position: [0, 0], parameters: { channelId: { __rl: true, mode: "list", value: "" } }, credentials: { slackOAuth2Api: { id: "REPLACE_ME", name: "Slack (client)" } } }]);
    const r = await checkHandover(b, fakeN8nWithTables({ defs: { "n8n-nodes-base.slack": SLACK } }).tools);
    expect(r.items.some((i) => i.owner.includes("the step has no saved login yet"))).toBe(true);
  });
});

describe("n8n's false alarm about the parts of an AI step", () => {
  const AGENT = "@n8n/n8n-nodes-langchain.agent";
  function withConnections(connections: Record<string, unknown>): Build {
    const b = tableBuild([
      { id: "a", name: "Read Photo", type: AGENT, typeVersion: 3.1, position: [0, 0], parameters: { promptType: "define", text: "={{ $json.text }}" } },
      { id: "m", name: "Chat Model", type: "@n8n/n8n-nodes-langchain.lmChatAnthropic", typeVersion: 1.3, position: [0, 200], parameters: {} },
    ]);
    (b.workflow as { connections: Record<string, unknown> }).connections = connections;
    return b;
  }
  const SAYS = { "Read Photo": ['Required field "subnodes" is missing. Expected object.'] };

  it("is dropped when a part is connected to the step", async () => {
    const b = withConnections({ "Chat Model": { ai_languageModel: [[{ node: "Read Photo", type: "ai_languageModel", index: 0 }]] } });
    const r = await checkHandover(b, fakeN8nWithTables({ invalid: SAYS }).tools);
    expect(r.items.filter((i) => i.kind === "n8n_check")).toEqual([]);
    // Any other complaint about the same step is still passed on.
    const both = await checkHandover(b, fakeN8nWithTables({ invalid: { "Read Photo": [...SAYS["Read Photo"], 'Field "parameters.text" has wrong type.'] } }).tools);
    expect(both.items.filter((i) => i.kind === "n8n_check").map((i) => i.problem)).toEqual(['n8n\'s own check of the step "Read Photo" says: Field "parameters.text" has wrong type.']);
  });

  it("becomes the real fault when no part is connected: a connection is missing, not a setting", async () => {
    const r = await checkHandover(withConnections({ "Chat Model": { main: [[{ node: "Read Photo", type: "main", index: 0 }]] } }), fakeN8nWithTables({ invalid: SAYS }).tools);
    const [item] = r.items.filter((i) => i.kind === "n8n_check");
    expect(item.kai).toContain("No chat model (or other part) is connected to this step");
    expect(item.kai).toContain('there is no "subnodes" setting');
    expect(item.kai).not.toContain("Required field");
  });
});

describe("a secret the office makes", () => {
  it("is letters and numbers only, so it works inside a web address as it is", () => {
    const made = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const s = newSecret();
      expect(s).toMatch(/^[A-Za-z0-9]{32}$/);
      expect(encodeURIComponent(s)).toBe(s);
      made.add(s);
    }
    expect(made.size).toBe(200);
  });

  it("is made once per job, and a job that already has one keeps it exactly", () => {
    const db = openDb(":memory:");
    const job = createJob(db, createClient(db, "Secret Cafe").id, "Bookings");
    const build = { workflow: { nodes: [{ parameters: { value: GENERATED_SECRET_STANDIN } }] } };
    expect(jobSecret(db, job.id, { workflow: { nodes: [] } })).toBeNull();
    const first = jobSecret(db, job.id, build)!;
    expect(first).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(jobSecret(db, job.id, build)).toBe(first);
    expect(withSecret({ a: `x-${GENERATED_SECRET_STANDIN}` }, first)).toEqual({ a: `x-${first}` });

    // An older job's secret (made before this rule) is never replaced: an address the owner pasted keeps working.
    const old = createJob(db, createClient(db, "Old Cafe").id, "Orders");
    const flow = getFlow(db, old.id);
    flow.webhookSecret = "old_secret-with-dashes_123";
    setFlow(db, old.id, flow);
    expect(jobSecret(db, old.id, build)).toBe("old_secret-with-dashes_123");
  });
});

describe("what is a job's own in n8n", () => {
  it("is every workflow on the job's record: the same list the job's Delete reads", () => {
    const flow = {
      n8n: { workflowId: "w1", url: "", errorWorkflowId: "e1", errorUrl: null, verified: true, pushedAt: "" },
      finish: { status: "applied", at: "", workflowId: "w2", url: null, created: true, reasons: [], changes: [], backups: [], wasLive: false, list: [] },
      testRun: { workflowId: "t1", url: "", trigger: "webhook", webhookPath: null, httpMethod: "POST", changes: [], createdAt: "", results: {} },
      earlierPushes: [{ workflowId: "w0", errorWorkflowId: "e0", pushedAt: "" }, { workflowId: "w1", errorWorkflowId: null, pushedAt: "" }],
    } as unknown as JobFlowState;
    expect(ownedBy(flow).workflows.sort()).toEqual(officeRecord(flow).map((r) => r.id).sort());
    expect(ownedBy(flow).workflows.sort()).toEqual(["e0", "e1", "t1", "w0", "w1", "w2"]);
    expect(ownedBy({ ...flow, finish: { ...flow.finish!, created: false } }).workflows).not.toContain("w2");
    expect(ownedBy({} as JobFlowState)).toEqual({ workflows: [], things: [] });
  });
});
