import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadJobFiles } from "@/lib/agents/team";
import { createClient, createJob, getFlow, insertRun, listEvents, openDb, setFlow, updateJob, type DB, type JobFlowState } from "@/lib/db";
import { GENERATED_SECRET_STANDIN } from "@/lib/handover/check";
import { useHandoverTools, useTableSource } from "@/lib/handover/run";
import { NO_TABLE_LEFT, TABLES_CHANGED, checkAgain, makeMissingTables, prepareSave, type SavePrep } from "@/lib/handover/save";
import { setUpTables } from "@/lib/handover/setup";
import { offersKey, tableOffers, type ShownTable, type TableOffer, type TablePlan } from "@/lib/handover/tables";
import { holdJob } from "@/lib/orchestrator";
import { MAKE_TABLES, MAKING_TABLES, didLines, kindWord, makeTablesHint, makeTablesQuestion, shownTables, type PreparedView, type TableOfferView } from "@/lib/save-words";
import type { Build } from "@/lib/schemas/team";
import { TABLES, byName, fakeN8nWithTables, memoryTables, tableBuild, tableStep } from "./tables-fixtures";

/**
 * "Create missing tables" (the owner's request of 2026-12-08): "when a data
 * table is missing and its columns are known (from Kai's build or his
 * notes), "Check again" shows a "Create missing tables" button. It only
 * creates tables, never changes, renames or deletes one. After creating, it
 * runs "Check again" by itself and fills the new table into every step that
 * uses it. Missing Google Sheets, Docs or folders stay on "You must do
 * this", as now."
 *
 * What the owner was promised with the plan: the button asks first, showing
 * each table's exact name and every column with its kind; n8n is read again
 * before anything is made, and when anything differs from what the owner
 * was shown, nothing is made; a table is never shared and never changed.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-make-"));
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

/** The eleven columns of the real case, with the kind the writing step gave each. */
const COLUMNS: Array<[string, string]> = [
  ["messageId", "string"], ["threadId", "string"], ["loggedAt", "date"], ["receivedAt", "date"], ["fromAddress", "string"], ["subject", "string"],
  ["category", "string"], ["dedupeKey", "string"], ["actionTaken", "string"], ["aiFallback", "boolean"], ["isAutomated", "boolean"],
];
const AS_DECLARED = COLUMNS.map(([name, type]) => ({ name, type }));
const field = (id: string, type: string) => ({ id, displayName: id, required: false, defaultMatch: false, display: true, type, readOnly: false, removed: false });
const match = (keyName: string) => ({ keyName, keyValue: `={{ $json.${keyName} }}` });
const mapped = (columns: Array<[string, string]>, schema = true) => ({
  mappingMode: "defineBelow",
  value: Object.fromEntries(columns.map(([c]) => [c, `={{ $json.${c} }}`])),
  ...(schema ? { schema: columns.map(([c, t]) => field(c, t)) } : {}),
});
const FIVE = ["Skip Already Processed", "Is Repeat Issue", "Is New Issue", "Log Processed Email", "Get Last 24h Log"];
/** The five steps of the real case: they name one table, and one of them lists its columns. */
const fiveSteps = (columns: unknown = mapped(COLUMNS)) => [
  tableStep(FIVE[0], "rowNotExists", { dataTableId: byName("Processed Emails"), filters: { conditions: [match("messageId")] } }),
  tableStep(FIVE[1], "rowExists", { dataTableId: byName("Processed Emails"), filters: { conditions: [match("dedupeKey")] } }, 440),
  tableStep(FIVE[2], "rowNotExists", { dataTableId: byName("Processed Emails"), filters: { conditions: [match("dedupeKey")] } }, 660),
  tableStep(FIVE[3], "insert", { dataTableId: byName("Processed Emails"), columns }, 880),
  tableStep(FIVE[4], "get", { dataTableId: byName("Processed Emails"), filters: { conditions: [{ keyName: "loggedAt", condition: "gte", keyValue: "={{ $now.minus({ hours: 24 }).toISO() }}" }] } }, 1100),
];
/** A build made before Kai declared tables: it has no "dataTables" at all. */
const oldBuild = (nodes: Array<Record<string, unknown>> = fiveSteps()): Build => {
  const b = tableBuild(nodes) as unknown as Record<string, unknown>;
  delete b.dataTables;
  return b as unknown as Build;
};
const nodeOf = (b: Build, name: string) => b.workflow.nodes.find((n) => n.name === name)!;

/** What "Check again" leaves on offer for the real case. */
const OFFER: TableOffer = { name: "Processed Emails", declared: "Processed Emails", columns: AS_DECLARED, rows: 0, why: "missing", instead: null, users: [], lacks: [], fromSteps: FIVE };
const SHOWN: ShownTable[] = [{ name: "Processed Emails", columns: AS_DECLARED, rows: 0 }];

let n = 0;
/** A finished job whose newest build is `build`. */
function jobOf(db: DB, build: unknown, flow: Partial<JobFlowState> = {}) {
  const client = createClient(db, `Button Cafe ${++n}`);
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
const runs = (db: DB, jobId: string) => (db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE job_id = ?").get(jobId) as { n: number }).n;
const offered = (db: DB, jobId: string) => getFlow(db, jobId).handover?.make;

// What the server keeps and answers is what the cards read: the typecheck fails if the shapes drift apart.
const fitsCard = (o: TableOffer): TableOfferView => o;
const fitsJob = (o: TableOffer): NonNullable<NonNullable<JobFlowState["handover"]>["make"]>[number] => o;
const fitsAnswer = (p: SavePrep): PreparedView => p;
void [fitsCard, fitsJob, fitsAnswer];

// ---------- what a check leaves on offer ----------

describe("what the office could make, left by every check (flow.handover.make)", () => {
  it("'Check again' leaves the offer and makes nothing: the exact name, every column with its kind, and where they came from", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    expect((await checkAgain(db, job.id)).open).toEqual([]);
    expect(offered(db, job.id)).toEqual([OFFER]);
    // Reading only: no table was made, and nothing is on the job's record.
    expect(created(n8n)).toEqual([]);
    expect(getFlow(db, job.id).tables).toBeUndefined();
    expect(n8n.tables).toEqual(TABLES);
  });

  it("offers a table Kai declared too, with the number of first rows and never a row itself", async () => {
    const db = openDb(":memory:");
    const settings = { name: "Cafe Settings", columns: [{ name: "setting", type: "string" }, { name: "value", type: "string" }], firstRows: [{ setting: "token", value: GENERATED_SECRET_STANDIN }, { setting: "maxPerDay", value: "40" }] };
    const read = tableStep("Read Settings", "get", { dataTableId: byName("Cafe Settings"), filters: { conditions: [{ keyName: "setting", condition: "eq", keyValue: "token" }] } });
    const job = jobOf(db, tableBuild([read], { dataTables: [settings] }));
    office();
    await checkAgain(db, job.id);
    expect(offered(db, job.id)).toEqual([{ name: "Cafe Settings", declared: "Cafe Settings", columns: settings.columns, rows: 2, why: "missing", instead: null, users: [], lacks: [], fromSteps: [] }]);
    // The job has a secret now (the row needs one); it is nowhere in what the card is given.
    const secret = getFlow(db, job.id).webhookSecret!;
    expect(secret).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(JSON.stringify(offered(db, job.id))).not.toContain(secret);
    expect(JSON.stringify(offered(db, job.id))).not.toContain("maxPerDay");
  });

  it("offers the job a table of its own when the plain name is another workflow's, and says who uses that one", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild([tableStep("Save Entry", "insert", { dataTableId: byName("Shared Entries"), columns: mapped([["name", "string"], ["amount", "number"]]) })]));
    office();
    await checkAgain(db, job.id);
    expect(offered(db, job.id)).toEqual([{
      name: `Shared Entries - job ${job.id.slice(0, 4)}`, declared: "Shared Entries", columns: [{ name: "name", type: "string" }, { name: "amount", type: "number" }], rows: 0,
      why: "taken", instead: "Shared Entries", users: ["Payroll export"], lacks: [], fromSteps: ["Save Entry"],
    }]);
  });

  it("says which columns an existing table lacks, and offers a new table, never a change to that one", async () => {
    const db = openDb(":memory:");
    // "Roster Settings" exists, nobody uses it, and it has no column "changedBy".
    const job = jobOf(db, oldBuild([tableStep("Save Setting", "insert", { dataTableId: byName("Roster Settings"), columns: mapped([["setting", "string"], ["value", "string"], ["changedBy", "string"]]) })]));
    const n8n = office();
    await checkAgain(db, job.id);
    expect(offered(db, job.id)).toMatchObject([{ name: `Roster Settings - job ${job.id.slice(0, 4)}`, declared: "Roster Settings", why: "columns", instead: "Roster Settings", users: [], lacks: ["changedBy"] }]);
    expect(n8n.tables).toEqual(TABLES);
  });

  it("offers nothing where there is nothing the office can make", async () => {
    const db = openDb(":memory:");
    // A table the steps do not fully describe: it is the owner's, as one line.
    const vague = jobOf(db, oldBuild(fiveSteps(mapped(COLUMNS, false))));
    office();
    expect((await checkAgain(db, vague.id)).open).toHaveLength(1);
    expect(offered(db, vague.id)).toBeUndefined();

    // A table of that name that nobody uses and that has the columns: it is used as it is.
    const fits = jobOf(db, oldBuild([tableStep("Save Setting", "insert", { dataTableId: byName("Roster Settings"), columns: mapped([["setting", "string"], ["value", "string"]]) })]));
    expect((await checkAgain(db, fits.id)).open).toEqual([]);
    expect(offered(db, fits.id)).toBeUndefined();

    // A build with no data table at all.
    const none = jobOf(db, oldBuild([{ id: "set", name: "Set", type: "n8n-nodes-base.set", typeVersion: 3.4, position: [0, 0], parameters: {} }]));
    await checkAgain(db, none.id);
    expect(offered(db, none.id)).toBeUndefined();
  });

  it("offers nothing when n8n's tables cannot be read, and the check itself still ends", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    n8n.maker.listDataTables = async () => {
      throw new Error("n8n returned HTTP 503.");
    };
    expect((await checkAgain(db, job.id)).checked).toBe(true);
    expect(offered(db, job.id)).toBeUndefined();
  });

  it("an offer never outlives the check it came from", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await checkAgain(db, job.id);
    expect(offered(db, job.id)).toEqual([OFFER]);
    // The owner makes the table by hand; the next check finds it, fills it in, and offers nothing.
    n8n.tables.push({ id: "tblByHand0000001", name: "Processed Emails", columns: AS_DECLARED });
    const again = await checkAgain(db, job.id);
    expect(again.changed).toHaveLength(5);
    expect(offered(db, job.id)).toBeUndefined();
    expect(getFlow(db, job.id).handover!.later).toEqual([]);
  });

  it("the pure part: only a table that is made is an offer", () => {
    const declared = { name: "Orders", columns: [{ name: "customer", type: "string" }], firstRows: [{ customer: "x" }], fromSteps: ["Save"] };
    const table = { id: "t1", name: "Orders", columns: declared.columns };
    const plans: TablePlan[] = [
      { declared, do: "create", name: "Orders - job ab12", why: "columns", instead: "Orders", users: [], lacks: ["total"] },
      { declared, do: "use", table, onRecord: false, missing: [] },
      { declared, do: "blocked", why: "n8n could not say", retry: true },
    ];
    expect(tableOffers(plans)).toEqual([{ name: "Orders - job ab12", declared: "Orders", columns: declared.columns, rows: 1, why: "columns", instead: "Orders", users: [], lacks: ["total"], fromSteps: ["Save"] }]);
    expect(tableOffers([])).toEqual([]);
  });
});

// ---------- the owner's yes is for an exact list ----------

describe("the same list or nothing (offersKey)", () => {
  const a: ShownTable = { name: "Orders", columns: [{ name: "customer", type: "string" }, { name: "total", type: "number" }], rows: 0 };
  const b: ShownTable = { name: "Settings", columns: [{ name: "setting", type: "string" }], rows: 2 };

  it("is the same for the same tables, in any order, and whatever else an entry carries", () => {
    expect(offersKey([a, b])).toBe(offersKey([b, a]));
    expect(offersKey([a])).toBe(offersKey([{ ...a, why: "missing", users: ["x"] } as ShownTable]));
    expect(offersKey(shownTables([OFFER]).tables)).toBe(offersKey([OFFER]));
  });

  it("differs for another name, another column, another kind, another order of columns, another number of rows, one table more or less", () => {
    const same = offersKey([a, b]);
    const others: ShownTable[][] = [
      [{ ...a, name: "orders" }, b],
      [{ ...a, name: "Orders " }, b],
      [{ ...a, columns: [a.columns[0]] }, b],
      [{ ...a, columns: [...a.columns, { name: "paid", type: "boolean" }] }, b],
      [{ ...a, columns: [a.columns[0], { name: "total", type: "string" }] }, b],
      [{ ...a, columns: [a.columns[0], { name: "Total", type: "number" }] }, b],
      [{ ...a, columns: [a.columns[1], a.columns[0]] }, b],
      [a, { ...b, rows: 1 }],
      [a],
      [a, b, { ...b, name: "More" }],
      [],
    ];
    for (const list of others) expect(offersKey(list), JSON.stringify(list)).not.toBe(same);
  });
});

// ---------- the button ----------

describe("'Create missing tables' (makeMissingTables)", () => {
  it("the real case: makes exactly the table the owner said yes to, checks again by itself, and fills it into all five steps", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await checkAgain(db, job.id);
    const shown = shownTables(offered(db, job.id)!).tables;
    expect(shown).toEqual(SHOWN);

    const done = await makeMissingTables(db, job.id, n8n.maker, shown);
    expect(done).toMatchObject({ checked: true, why: null, open: [] });
    // One table, with exactly the eleven columns, names and capitals as the steps write them, 2 dates and 2 yes/no.
    expect(created(n8n)).toEqual(["create Processed Emails"]);
    const made = n8n.tables.slice(TABLES.length);
    expect(made.map((t) => [t.name, t.columns])).toEqual([["Processed Emails", AS_DECLARED]]);
    // It starts empty, and the tables that were there are exactly as they were.
    expect(n8n.rows.get(made[0].id)).toEqual([]);
    expect(n8n.tables.slice(0, TABLES.length)).toEqual(TABLES);

    // "Check again" ran by itself: the new table is in every step that names it, and nothing is left open or on offer.
    const build = loadJobFiles(db, job.id).build!;
    for (const step of FIVE) expect(nodeOf(build, step).parameters.dataTableId, step).toEqual({ __rl: true, mode: "list", value: made[0].id, cachedResultName: "Processed Emails" });
    expect(getFlow(db, job.id).handover).toMatchObject({ owner: [], later: [] });
    expect(offered(db, job.id)).toBeUndefined();
    expect(getFlow(db, job.id).tables).toMatchObject([{ id: made[0].id, name: "Processed Emails", declared: "Processed Emails", made: true }]);

    // The card says what was done: the table that was made, then each step that was filled in.
    const lines = didLines({ prepared: done });
    expect(lines[0]).toBe(
      'The data table "Processed Emails" does not exist in your n8n yet. The office made "Processed Emails" in your n8n with 11 columns. ' +
        'Its columns were read from the steps "Skip Already Processed", "Is Repeat Issue", "Is New Issue", "Log Processed Email", "Get Last 24h Log" of this build.',
    );
    expect(lines.slice(1)).toHaveLength(5);
    for (const [i, step] of FIVE.entries()) expect(lines[i + 1]).toBe(`"${step}": "Processed Emails" (dataTableId) was found in your n8n and its real ID was filled in.`);
    expect(listEvents(db, job.id).map((e) => e.message)).toContain('Made the data table "Processed Emails" in n8n (11 columns).');
  });

  it("makes nothing twice: a second press finds nothing left to make, and says so", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await checkAgain(db, job.id);
    await makeMissingTables(db, job.id, n8n.maker, SHOWN);
    const before = runs(db, job.id);

    const again = await makeMissingTables(db, job.id, n8n.maker, SHOWN);
    expect(again).toEqual({ checked: false, why: NO_TABLE_LEFT, tables: { made: [], notes: [], problems: [] }, changed: [], open: [] });
    expect(created(n8n)).toHaveLength(1);
    expect(getFlow(db, job.id).tables).toHaveLength(1);
    // Nothing was made, so nothing was checked either.
    expect(runs(db, job.id)).toBe(before);
  });

  it("makes nothing when the request is not exactly what the office would make now", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await checkAgain(db, job.id);
    const before = { runs: runs(db, job.id), flow: JSON.stringify(getFlow(db, job.id)), build: JSON.stringify(loadJobFiles(db, job.id).build), calls: n8n.calls.length };

    const [t] = SHOWN;
    const wrong: ShownTable[][] = [
      [{ ...t, name: "processed emails" }],
      [{ ...t, name: "Processed Emails - job ab12" }],
      [{ ...t, columns: t.columns.slice(0, 10) }],
      [{ ...t, columns: [...t.columns, { name: "extra", type: "string" }] }],
      [{ ...t, columns: t.columns.map((c) => (c.name === "loggedAt" ? { ...c, type: "string" } : c)) }],
      [{ ...t, columns: t.columns.map((c) => (c.name === "messageId" ? { ...c, name: "MessageId" } : c)) }],
      [{ ...t, columns: [...t.columns].reverse() }],
      [{ ...t, rows: 1 }],
      [t, { name: "Another Table", columns: [{ name: "x", type: "string" }], rows: 0 }],
      [],
    ];
    for (const said of wrong) {
      expect(await makeMissingTables(db, job.id, n8n.maker, said), JSON.stringify(said).slice(0, 80)).toEqual({ checked: false, why: TABLES_CHANGED, tables: { made: [], notes: [], problems: [] }, changed: [], open: [] });
    }
    // Nothing was made, nothing was put on the job's record, the build is as it was, and no check ran.
    expect(created(n8n)).toEqual([]);
    expect(n8n.tables).toEqual(TABLES);
    expect(runs(db, job.id)).toBe(before.runs);
    expect(JSON.stringify(getFlow(db, job.id))).toBe(before.flow);
    expect(JSON.stringify(loadJobFiles(db, job.id).build)).toBe(before.build);
    // n8n was read again each time (that is how the office knows), and only read.
    expect(n8n.calls.length).toBeGreaterThan(before.calls);
    expect(n8n.calls.filter((c) => !/^(list|users |workflows)/.test(c))).toEqual([]);
    expect(TABLES_CHANGED).toContain("Nothing was made");
    expect(TABLES_CHANGED).toContain("Press “Check again”");
  });

  it("makes nothing when n8n changed since the owner was shown the list, and the next check offers what is right now", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await checkAgain(db, job.id);
    expect(offered(db, job.id)).toEqual([OFFER]);
    // Meanwhile a table of that name appeared, and another workflow uses it.
    n8n.tables.push({ id: "tblTheirs0000001", name: "Processed Emails", columns: AS_DECLARED });
    n8n.users.tblTheirs0000001 = { users: [{ id: "wfTheirs", name: "Mail archive", type: "parentWorkflow" }], hidden: 0 };

    expect(await makeMissingTables(db, job.id, n8n.maker, SHOWN)).toMatchObject({ checked: false, why: TABLES_CHANGED });
    expect(created(n8n)).toEqual([]);

    // "Check again" shows what the office would make now: the job's own table, and why.
    await checkAgain(db, job.id);
    const own = `Processed Emails - job ${job.id.slice(0, 4)}`;
    expect(offered(db, job.id)).toMatchObject([{ name: own, declared: "Processed Emails", why: "taken", instead: "Processed Emails", users: ["Mail archive"] }]);
    const done = await makeMissingTables(db, job.id, n8n.maker, shownTables(offered(db, job.id)!).tables);
    expect(done.checked).toBe(true);
    expect(created(n8n)).toEqual([`create ${own}`]);
    // The other workflow's table is exactly as it was: not used, not written to.
    expect(n8n.tables.find((x) => x.id === "tblTheirs0000001")).toEqual({ id: "tblTheirs0000001", name: "Processed Emails", columns: AS_DECLARED });
    expect(n8n.rows.has("tblTheirs0000001")).toBe(false);
    const mine = n8n.tables.find((x) => x.name === own)!;
    for (const step of FIVE) expect(nodeOf(loadJobFiles(db, job.id).build!, step).parameters.dataTableId, step).toEqual({ __rl: true, mode: "list", value: mine.id, cachedResultName: own });
  });

  it("a step that holds the ID of another workflow's table never keeps it: the job is offered its own table, and that one is left alone", async () => {
    const db = openDb(":memory:");
    // The build was filled in by hand with the ID of "Shared Entries", which the workflow "Payroll export" uses.
    const held = { __rl: true, mode: "list", value: "tblShared0000003", cachedResultName: "Shared Entries" };
    const job = jobOf(db, oldBuild([tableStep("Save Entry", "insert", { dataTableId: held, columns: mapped([["name", "string"], ["amount", "number"]]) })]));
    const n8n = office();
    const own = `Shared Entries - job ${job.id.slice(0, 4)}`;

    const checked = await checkAgain(db, job.id);
    expect(checked.open).toEqual([]);
    expect(checked.changed).toEqual(['"Save Entry": dataTableId held an ID that is not this job\'s "Shared Entries"; the step now names it, and the real ID is filled in when the workflow is saved to n8n.']);
    expect(JSON.stringify(loadJobFiles(db, job.id).build!.workflow)).not.toContain("tblShared0000003");
    expect(offered(db, job.id)).toMatchObject([{ name: own, declared: "Shared Entries", why: "taken", users: ["Payroll export"] }]);

    const done = await makeMissingTables(db, job.id, n8n.maker, shownTables(offered(db, job.id)!).tables);
    expect(done.checked).toBe(true);
    expect(created(n8n)).toEqual([`create ${own}`]);
    const mine = n8n.tables.find((t) => t.name === own)!;
    expect(nodeOf(loadJobFiles(db, job.id).build!, "Save Entry").parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: mine.id, cachedResultName: own });
    // The other workflow's table: same name, same columns, no row read or written.
    expect(n8n.tables.find((t) => t.id === "tblShared0000003")).toEqual(TABLES[2]);
    expect(n8n.rows.has("tblShared0000003")).toBe(false);
  });

  it("a table that appeared by hand in the meantime is not made twice: nothing is left to make", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await checkAgain(db, job.id);
    n8n.tables.push({ id: "tblByHand0000001", name: "Processed Emails", columns: AS_DECLARED });
    expect(await makeMissingTables(db, job.id, n8n.maker, SHOWN)).toMatchObject({ checked: false, why: NO_TABLE_LEFT });
    expect(created(n8n)).toEqual([]);
    // Not even put on the job's record: the owner presses "Check again", as the answer says.
    expect(getFlow(db, job.id).tables).toBeUndefined();
  });

  it("never changes a table that exists: one that lacks a column is left as it is, and the job gets its own only from a yes to exactly that", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild([tableStep("Save Setting", "insert", { dataTableId: byName("Roster Settings"), columns: mapped([["setting", "string"], ["value", "string"], ["changedBy", "string"]]) })]));
    const n8n = office();
    await checkAgain(db, job.id);
    const own = `Roster Settings - job ${job.id.slice(0, 4)}`;
    // A yes to "Roster Settings" itself is not a yes to the job's own table.
    expect(await makeMissingTables(db, job.id, n8n.maker, [{ name: "Roster Settings", columns: offered(db, job.id)![0].columns, rows: 0 }])).toMatchObject({ checked: false, why: TABLES_CHANGED });
    expect(created(n8n)).toEqual([]);

    const done = await makeMissingTables(db, job.id, n8n.maker, shownTables(offered(db, job.id)!).tables);
    expect(done.checked).toBe(true);
    expect(created(n8n)).toEqual([`create ${own}`]);
    expect(done.tables.notes[0]).toContain(`Your data table "Roster Settings" does not have the columns this workflow needs, and the office never changes a table, so this job gets its own table "${own}".`);
    // The table that was there has exactly the columns it had.
    expect(n8n.tables.slice(0, TABLES.length)).toEqual(TABLES);
  });

  it("writes the first rows of a table Kai declared, with the job's secret only on the way to n8n", async () => {
    const db = openDb(":memory:");
    const settings = { name: "Cafe Settings", columns: [{ name: "setting", type: "string" }, { name: "value", type: "string" }], firstRows: [{ setting: "token", value: GENERATED_SECRET_STANDIN }, { setting: "maxPerDay", value: "40" }] };
    const read = tableStep("Read Settings", "get", { dataTableId: byName("Cafe Settings"), filters: { conditions: [{ keyName: "setting", condition: "eq", keyValue: "token" }] } });
    const job = jobOf(db, tableBuild([read], { dataTables: [settings] }));
    const n8n = office();
    await checkAgain(db, job.id);
    const done = await makeMissingTables(db, job.id, n8n.maker, shownTables(offered(db, job.id)!).tables);
    expect(done.checked).toBe(true);
    const made = n8n.tables.find((t) => t.name === "Cafe Settings")!;
    const secret = getFlow(db, job.id).webhookSecret!;
    expect(n8n.rows.get(made.id)).toEqual([{ setting: "token", value: secret }, { setting: "maxPerDay", value: "40" }]);
    expect(done.tables.notes).toEqual(['The data table "Cafe Settings" does not exist in your n8n yet. The office made "Cafe Settings" in your n8n with 2 columns and 2 first rows.']);
    // The secret is in the row that reached n8n, and nowhere in the answer, the offers, the log or the build the office keeps.
    expect(JSON.stringify([done, getFlow(db, job.id).handover, listEvents(db, job.id), loadJobFiles(db, job.id).build])).not.toContain(secret);
  });

  it("does nothing without a build's line to n8n, while Kai and Rosa build, or while the team works on the job", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await checkAgain(db, job.id);
    const calls = n8n.calls.length;

    useHandoverTools(null);
    expect((await makeMissingTables(db, job.id, n8n.maker, SHOWN)).why).toContain("N8N_MCP_TOKEN is not set");
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);

    updateJob(db, job.id, { stage: "build_qa", status: "waiting" });
    expect((await makeMissingTables(db, job.id, n8n.maker, SHOWN)).why).toBe("Kai and Rosa have not finished this build yet, so the check was not repeated.");
    updateJob(db, job.id, { stage: "done", status: "done" });

    const release = holdJob(job.id)!;
    expect((await makeMissingTables(db, job.id, n8n.maker, SHOWN)).why).toContain("The team is still working on this job");
    release();

    // n8n was not even asked, and nothing was made.
    expect(n8n.calls.length).toBe(calls);
    expect(created(n8n)).toEqual([]);
    // Afterwards the button works as before.
    expect((await makeMissingTables(db, job.id, n8n.maker, SHOWN)).checked).toBe(true);
    expect(created(n8n)).toEqual(["create Processed Emails"]);
  });

  it("when n8n's tables cannot be read, nothing is made and the answer says to try again", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    await checkAgain(db, job.id);
    const before = runs(db, job.id);
    n8n.maker.listDataTables = async () => {
      throw new Error("n8n returned HTTP 503.");
    };
    expect(await makeMissingTables(db, job.id, n8n.maker, SHOWN)).toMatchObject({
      checked: false, why: "The data tables in your n8n could not be read (n8n returned HTTP 503), so no table was made. Try again in a minute.",
    });
    expect(created(n8n)).toEqual([]);
    expect(runs(db, job.id)).toBe(before);
  });

  it("a table n8n refused to make stays open and stays on offer, and nothing else is lost", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    let down = true;
    const n8n = office({ failCreate: () => (down ? "n8n returned HTTP 500." : null) });
    await checkAgain(db, job.id);

    const failed = await makeMissingTables(db, job.id, n8n.maker, SHOWN);
    expect(failed.checked).toBe(true);
    expect(failed.open).toEqual([expect.stringContaining('The data table "Processed Emails" could not be made (n8n returned HTTP 500).')]);
    expect(getFlow(db, job.id).handover!.owner).toEqual(failed.open);
    expect(getFlow(db, job.id).tables).toBeUndefined();
    // The check that followed found the same table still to make: the button is still there.
    expect(offered(db, job.id)).toEqual([OFFER]);

    down = false;
    const done = await makeMissingTables(db, job.id, n8n.maker, SHOWN);
    expect(done).toMatchObject({ checked: true, open: [] });
    expect(n8n.tables.filter((t) => t.name === "Processed Emails")).toHaveLength(1);
  });

  it("only ever asks n8n for its lists and makes the table: it saves no workflow and starts no run", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office({ workflows: [{ id: "wfOther", name: "Payroll export", nodes: [] }] });
    await checkAgain(db, job.id);
    await makeMissingTables(db, job.id, n8n.maker, SHOWN);
    expect([...new Set(n8n.calls.map((c) => c.split(" ")[0]))].sort()).toEqual(["create", "list"]);
    // The job has no workflow in n8n because of it, and is still a finished job.
    const flow = getFlow(db, job.id);
    expect(flow.n8n).toBeUndefined();
    expect(flow.testRun).toBeUndefined();
    expect(flow.testTables).toBeUndefined();
  });

  it("is the pass before a save without the save: the same tables 'Push to my n8n' would make, and a later push makes none again", async () => {
    const db = openDb(":memory:");
    const pressed = jobOf(db, oldBuild());
    const pushed = jobOf(db, oldBuild());
    const a = office();
    await checkAgain(db, pressed.id);
    await makeMissingTables(db, pressed.id, a.maker, SHOWN);
    const b = office();
    await prepareSave(db, pushed.id, b.maker);
    expect(a.tables).toEqual(b.tables);
    expect(JSON.stringify(loadJobFiles(db, pressed.id).build!.workflow)).toBe(JSON.stringify(loadJobFiles(db, pushed.id).build!.workflow));

    // The owner pushes afterwards: the table is the job's own now, so nothing is made a second time.
    useTableSource(a.maker);
    const later = await prepareSave(db, pressed.id, a.maker);
    expect(later).toMatchObject({ checked: true, open: [], changed: [], tables: { made: [], notes: [] } });
    expect(created(a)).toHaveLength(1);
  });

  it("the gate sees exactly the plan that is carried out: one read of n8n's tables, one decision", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, oldBuild());
    const n8n = office();
    const seen: TablePlan[][] = [];
    const made = await setUpTables(db, job.id, n8n.maker, new Date("2026-12-08T03:00:00.000Z"), (plans) => {
      seen.push(plans);
      return null;
    });
    expect(seen).toHaveLength(1);
    expect(tableOffers(seen[0])).toEqual([OFFER]);
    expect(made.made.map((t) => t.name)).toEqual(["Processed Emails"]);
    expect(n8n.calls).toEqual(["list", "create Processed Emails"]);

    // A gate that says no: nothing is made, nothing is recorded, and its words come back.
    const other = jobOf(db, oldBuild());
    const m = office();
    expect(await setUpTables(db, other.id, m.maker, new Date(), () => "Not this list.")).toEqual({ made: [], notes: [], problems: [], refused: "Not this list." });
    expect(m.calls).toEqual(["list"]);
    expect(getFlow(db, other.id).tables).toBeUndefined();
    // A build without a table: the gate is still asked, with nothing.
    const none = jobOf(db, oldBuild([{ id: "set", name: "Set", type: "n8n-nodes-base.set", typeVersion: 3.4, position: [0, 0], parameters: {} }]));
    expect(await setUpTables(db, none.id, m.maker, new Date(), (plans) => (plans.length === 0 ? "Nothing to make." : null))).toMatchObject({ refused: "Nothing to make." });
  });
});

// ---------- the words ----------

describe("the words of the button (lib/save-words.ts)", () => {
  it("the question names the table exactly, every column with its kind, where the columns came from, and what the office never does", () => {
    const q = makeTablesQuestion([OFFER]);
    expect(q.title).toBe("Create 1 data table in your n8n?");
    expect(q.yes).toBe("Create the table");
    expect(q.body).toBe(
      "The office will make this data table in your n8n:\n\n" +
        "“Processed Emails”, with 11 columns:\n" +
        "messageId (text), threadId (text), loggedAt (date), receivedAt (date), fromAddress (text), subject (text), category (text), dedupeKey (text), actionTaken (text), aiFallback (yes/no), isAutomated (yes/no)\n" +
        "The columns were read from this workflow's own steps “Skip Already Processed”, “Is Repeat Issue”, “Is New Issue”, “Log Processed Email”, “Get Last 24h Log”.\n\n" +
        "It only makes new tables. It never changes, renames or deletes a table or a column, and it reads no row. " +
        "Then it checks every step again by itself and fills the new table into every step that uses it.\n\n" +
        "No workflow in n8n is changed. To get the filled-in workflow there, push it afterwards.",
    );
  });

  it("says why a job gets a table of its own, and what to do instead when an existing table lacks columns", () => {
    const taken: TableOfferView = { name: "Shared Entries - job ab12", declared: "Shared Entries", columns: [{ name: "name", type: "string" }], rows: 0, why: "taken", instead: "Shared Entries", users: ["Payroll export", "Old import"], lacks: [], fromSteps: [] };
    const lacking: TableOfferView = { name: "Roster Settings - job ab12", declared: "Roster Settings", columns: [{ name: "changedBy", type: "string" }], rows: 3, why: "columns", instead: "Roster Settings", users: [], lacks: ["changedBy"], fromSteps: ["Save Setting"] };
    const unclear: TableOfferView = { ...taken, name: "Orders - job ab12", declared: "Orders", why: "unclear", instead: "orders", users: [] };
    const q = makeTablesQuestion([taken, lacking, unclear]);
    expect(q.title).toBe("Create 3 data tables in your n8n?");
    expect(q.yes).toBe("Create the tables");
    expect(q.body).toContain("The office will make these 3 data tables in your n8n:");
    expect(q.body).toContain("“Shared Entries - job ab12” (this job's own table; the workflow calls it “Shared Entries”), with 1 column:\nname (text)");
    expect(q.body).toContain("Why not “Shared Entries”: that table is used by “Payroll export”, “Old import”, and a job never shares a table by itself.");
    expect(q.body).toContain("The office also writes the 3 first rows the workflow needs in it.");
    expect(q.body).toContain("The columns were read from this workflow's own step “Save Setting”.");
    expect(q.body).toContain(
      "Why not “Roster Settings”: that table has no column “changedBy”, and the office never changes a table. " +
        "If it is the table you mean, say no, add that column to it in n8n by hand (exact name, capitals included), and press “Check again”.",
    );
    expect(q.body).toContain("Why not “orders”: your n8n has more than one table named like that.");
    expect(q.body).toContain("fills each new table into every step that uses it");
    // A table Kai listed himself says nothing about steps; one first row is "the first row".
    expect(makeTablesQuestion([taken]).body).not.toContain("were read from");
    expect(makeTablesQuestion([{ ...taken, rows: 1 }]).body).toContain("The office also writes the first row the workflow needs in it.");
  });

  it("never shows a row, and never words that say a table is changed or deleted by the office", () => {
    const q = makeTablesQuestion([{ ...OFFER, rows: 2 }]);
    expect(q.body).not.toMatch(/REPLACE_WITH|token|secret/i);
    expect(q.body).toContain("It never changes, renames or deletes a table or a column, and it reads no row.");
  });

  it("the request names exactly what the question showed: name, columns with kinds, number of first rows", () => {
    expect(shownTables([OFFER])).toEqual({ tables: SHOWN });
    const two = shownTables([OFFER, { ...OFFER, name: "B", rows: 4, columns: [{ name: "x", type: "number" }] }]);
    expect(two.tables[1]).toEqual({ name: "B", columns: [{ name: "x", type: "number" }], rows: 4 });
    // Nothing else of the offer travels: the server works out the rest itself.
    expect(Object.keys(two.tables[0]).sort()).toEqual(["columns", "name", "rows"]);
  });

  it("names the button and the kinds in plain words", () => {
    expect(MAKE_TABLES).toBe("Create missing tables");
    expect(MAKING_TABLES).toBe("Creating…");
    expect(["string", "number", "boolean", "date"].map(kindWord)).toEqual(["text", "number", "yes/no", "date"]);
    expect(kindWord("somethingNew")).toBe("somethingNew");
    expect(makeTablesHint([OFFER])).toBe("Makes “Processed Emails” in your n8n now, then checks every step again by itself. It asks first, and it saves no workflow.");
    expect(makeTablesHint([OFFER, OFFER])).toContain("Makes these 2 data tables in your n8n now");
  });
});

// ---------- the address and the two cards ----------

describe("the address of the button, and the two cards", () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(rel);
      return /\.(ts|tsx|mts)$/.test(e.name) ? [rel] : [];
    });
  const files = ["lib", "app", "components", "scripts"].flatMap(walk);
  const using = (pattern: RegExp) => files.filter((f) => pattern.test(src(f))).sort();
  const route = src("app/api/jobs/[id]/tables/route.ts");
  const twoD = src("components/N8nPanels.tsx");
  const threeD = src("components/studio/Work.tsx");

  it("is a request of this computer only, takes an exact list, and has no other way in", () => {
    expect(route).toContain("if (!isSameOrigin(req)) return forbidden();");
    expect(route.indexOf("isSameOrigin(req)")).toBeLessThan(route.indexOf("getDb()"));
    expect(route.indexOf("Body.safeParse(")).toBeLessThan(route.indexOf("makeMissingTables("));
    expect(route).toContain("await makeMissingTables(db, id, n8nFromEnv(), body.data.tables, (e) => publish(id, e));");
    expect(route).toContain("if (!prepared.checked) return Response.json({ error: prepared.why, prepared }, { status: 409 });");
    // No reading address, and nothing here that saves a workflow, starts a run or names n8n's own address for tables.
    expect(route).not.toMatch(/export async function (GET|PUT|PATCH|DELETE)|prepareSave|setUpTables|createDataTable|pushJobToN8n|createTestCopy|createWorkflow|updateWorkflow|n8n-jobs|\/data-tables/);
    // The list is required and bounded: at least one table, each with at least one column.
    expect(route).toMatch(/tables: z\s*\.array\(/);
    expect(route).toContain(".min(1)\n    .max(20),");
    expect(route).toContain("columns: z.array(z.object({ name: z.string().min(1).max(63), type: z.string().min(1).max(20) })).min(1).max(500),");
  });

  it("only that address makes tables without a save, and still one file makes a table", () => {
    expect(using(/\bmakeMissingTables\(/)).toEqual(["app/api/jobs/[id]/tables/route.ts", "lib/handover/save.ts"]);
    expect(using(/\.createDataTable\(/)).toEqual(["lib/handover/setup.ts"]);
    expect(using(/\bsetUpTables\(/)).toEqual(["lib/handover/save.ts", "lib/handover/setup.ts", "lib/self-fix/loop.ts"]);
    // The n8n line gained nothing for this: the one call that makes a table is the one the owner approved on 2026-12-08.
    const client = src("lib/n8n-client.ts");
    expect(client.split('"POST", "/data-tables"').length - 1).toBe(1);
    expect(client).not.toMatch(/"(PUT|PATCH)", [`"]\/data-tables|"DELETE", [`"]\/data-tables\/\$\{[^}]+\}[`"]/);
    // "Check again" still makes nothing: the pass without a client has no gate and no table maker.
    const save = src("lib/handover/save.ts");
    expect(save).toContain("return pass(db, jobId, null, publish, tools);");
    expect(save).toContain("return pass(db, jobId, client, publish, tools, gate);");
    expect(save).toContain("if (tables.refused) return not(tables.refused);");
    expect(save.indexOf("if (tables.refused) return not(tables.refused);")).toBeLessThan(save.indexOf("await checkEveryStep(db, jobId, publish, tools)"));
  });

  it("the cards are twins: the same address with the same data, shown only when the check left something to make", () => {
    for (const [file, card] of [["components/N8nPanels.tsx", twoD], ["components/studio/Work.tsx", threeD]] as const) {
      for (const text of [
        "const make = live.handover?.make ?? [];",
        "post(`/api/jobs/${jobId}/tables`, shownTables(make))",
        "{make.length > 0 && (",
        "{busy === \"tables\" ? MAKING_TABLES : MAKE_TABLES}",
        "{makeTablesHint(make)}",
        "onClick={makeTables}",
        "disabled={busy !== null}",
      ]) {
        expect(card, `${file} should have ${text}`).toContain(text);
      }
      // One place sends the request, and what it sends is what the question showed.
      expect(card.split("/tables`").length - 1, file).toBe(1);
      expect(card.split("makeTablesQuestion(make)").length - 1, file).toBe(1);
    }
  });

  it("a table is only made from the owner's yes to the question", () => {
    // 2D: the browser's own question, before anything is sent.
    expect(twoD).toContain("const ask = makeTablesQuestion(make);\n    if (!window.confirm(`${ask.title}\\n\\n${ask.body}`)) return;\n    void run(\"tables\", () => post(`/api/jobs/${jobId}/tables`, shownTables(make)));");
    // 3D: the office's own dialog; the request is only sent from its yes.
    expect(threeD).toContain("const makeTables = () => onConfirm({ ...makeTablesQuestion(make), onYes: () => void run(\"tables\", () => post(`/api/jobs/${jobId}/tables`, shownTables(make))) });");
  });

  it("the job's state carries what the last check left on offer, as it is", () => {
    expect(src("app/api/jobs/[id]/state/route.ts")).toContain("handover: flow.handover ?? null,");
    for (const file of ["components/TeamBar.tsx", "lib/studio/work.ts"]) expect(src(file), file).toContain("make?: TableOfferView[];");
  });

  it("the team at work never makes a table and never leaves an offer: the pipeline's files name none of it", () => {
    for (const f of ["lib/orchestrator.ts", "lib/rebuild.ts", "lib/self-fix/change.ts", "lib/self-fix/finish.ts", "lib/handover/check.ts", "lib/handover/run.ts", "lib/n8n-jobs.ts"]) {
      expect(src(f), f).not.toMatch(/makeMissingTables|tableOffers|handover\.make\b/);
    }
  });
});
