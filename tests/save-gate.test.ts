import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadJobFiles } from "@/lib/agents/team";
import { KNOWN, listCantDo } from "@/lib/cant-do";
import { createClient, createJob, getFlow, insertRun, openDb, setFlow, updateJob, type DB, type JobFlowState } from "@/lib/db";
import { useHandoverTools, useTableSource } from "@/lib/handover/run";
import { checkAgain, prepareSave, stillOpen, type SavePrep } from "@/lib/handover/save";
import { holdJob, isRunning } from "@/lib/orchestrator";
import {
  OPEN_HINT, checkedLine, didLines, openHeading, openQuestion, openWarning, preparedLines, preparedOf, saveFlags, tablesLine, type PreparedView,
} from "@/lib/save-words";
import { byName, fakeN8nWithTables, memoryTables, tableBuild, tableStep } from "./tables-fixtures";

/**
 * Autofill, step 3 (the owner's request of 2026-12-08): "After building,
 * check every step: no empty required setting, no placeholder, no
 * REPLACE_WITH text. If anything is blank, fix it before showing me the
 * workflow." So "Push to my n8n" and "Upload [TEST] copy" stop while
 * something is still open, the workflow is saved as it is only from the
 * owner's yes, and "Check again" looks in n8n for free.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-save-"));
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
const col = (name: string, type: "string" | "number" | "boolean" | "date" = "string") => ({ name, type });
const ORDERS = { name: "Cafe Orders", columns: [col("customer"), col("total", "number")], firstRows: [] };
const saveOrder = () =>
  tableStep("Save Order", "insert", { dataTableId: byName("Cafe Orders"), columns: { mappingMode: "defineBelow", value: { customer: "={{ $json.customer }}", total: "={{ $json.total }}" } } });

let n = 0;
/** A finished job. `build` null: Kai has not built anything for it. */
function jobOf(db: DB, build: unknown, flow: Partial<JobFlowState> = {}) {
  const client = createClient(db, `Save Cafe ${++n}`);
  const job = createJob(db, client.id, "Cafe: orders");
  updateJob(db, job.id, { stage: "done", status: "done" });
  setFlow(db, job.id, { ...getFlow(db, job.id), ...flow });
  if (build) insertRun(db, { job_id: job.id, agent_id: "kai", status: "done", summary: "Built.", output_json: JSON.stringify(build), finished_at: new Date().toISOString() });
  return job;
}
const runs = (db: DB, jobId: string) => (db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE job_id = ?").get(jobId) as { n: number }).n;
const prep = (open: string[], over: Partial<SavePrep> = {}): SavePrep => ({ checked: true, why: null, tables: { made: [], notes: [], problems: [] }, changed: [], open, ...over });

// What the server answers is what the cards read: the typecheck fails if the two shapes drift apart.
const fits = (p: SavePrep): PreparedView => p;
void fits;

// ---------- the stop ----------

describe("the stop before a save (stillOpen)", () => {
  it("lets a workflow with nothing open through, whatever the request says", () => {
    for (const said of [undefined, null, 0, 3, true, "yes"]) expect(stillOpen(prep([]), said)).toBeNull();
  });

  it("stops a workflow with something open, and says where the list is and what to press", () => {
    expect(stillOpen(prep(["Pick a login."]), undefined)).toBe(
      'Not saved to n8n: 1 thing in this workflow is still open. It is listed on Kai\'s card under "Still open". Do it and press "Check again", or press the button once more to save the workflow as it is.',
    );
    expect(stillOpen(prep(["a", "b", "c"]), undefined)).toContain("3 things in this workflow are still open. They are listed");
  });

  it("goes on only from the owner's yes: the number of open things they were shown", () => {
    const two = prep(["a", "b"]);
    expect(stillOpen(two, 2)).toBeNull();
    expect(stillOpen(two, 5)).toBeNull();
    // Anything that is not that number is not a yes.
    for (const said of [true, "2", 2.5, Number.NaN, -1, 0, [2], { unfilled: 2 }]) expect(stillOpen(two, said), String(said)).not.toBeNull();
  });

  it("a yes never covers something that turned up since: more open than the owner was shown is a stop", () => {
    expect(stillOpen(prep(["a", "b", "c"]), 2)).toContain("3 things in this workflow are still open");
    expect(stillOpen(prep(["a"]), 2)).toBeNull();
  });

  it("holds also when the check could not be repeated: the list of the last check counts", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, tableBuild([saveOrder()]), { handover: { pending: false, passes: 0, owner: ["Pick a login for the step \"Send\"."] } } as Partial<JobFlowState>);
    const n8n = memoryTables();
    useHandoverTools(null);
    const r = await prepareSave(db, job.id, n8n.maker);
    expect(r).toMatchObject({ checked: false, open: ['Pick a login for the step "Send".'] });
    expect(stillOpen(r, undefined)).toContain("1 thing in this workflow is still open");
    expect(stillOpen(r, 1)).toBeNull();
    expect(n8n.calls).toEqual([]);
  });
});

// ---------- a save with something open, and "Check again" ----------

describe("a workflow with something still open", () => {
  it("is stopped before it is saved; once the thing exists, 'Check again' fills it in and nothing is left", async () => {
    const db = openDb(":memory:");
    // The step names a table that is not in n8n, and the build does not declare it: only the owner (or Kai) can settle that.
    const job = jobOf(db, tableBuild([saveOrder()]));
    const n8n = memoryTables();
    useTableSource(n8n.maker);
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);

    const first = await prepareSave(db, job.id, n8n.maker);
    expect(first.checked).toBe(true);
    expect(first.open).toHaveLength(1);
    expect(first.open[0]).toContain("Cafe Orders");
    expect(stillOpen(first, undefined)).toContain("Not saved to n8n: 1 thing in this workflow is still open");
    // The list is the job's, so both offices show it.
    expect(getFlow(db, job.id).handover!.owner).toEqual(first.open);
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual([]);
    // Something the office does not make is a known limit: counted on its "Can't do yet" list, by kind of step only.
    const met = () => listCantDo(db).find((r) => r.kind === "missing_not_made")!;
    expect(met()).toMatchObject({ title: KNOWN.missing_not_made.title, seen_count: 1, seen_with: "dataTable" });

    // The owner makes the table by hand in n8n, then presses "Check again".
    n8n.tables.push({ id: "tblCafeOrders0001", name: "Cafe Orders", columns: [col("customer"), col("total", "number")] });
    const again = await checkAgain(db, job.id);
    expect(again).toMatchObject({ checked: true, why: null, open: [], tables: { made: [], notes: [], problems: [] } });
    expect(again.changed).toContain('"Save Order": "Cafe Orders" (dataTableId) was found in your n8n and its real ID was filled in.');
    expect(loadJobFiles(db, job.id).build!.workflow.nodes[0].parameters.dataTableId).toEqual({ __rl: true, mode: "list", value: "tblCafeOrders0001", cachedResultName: "Cafe Orders" });
    expect(getFlow(db, job.id).handover!.owner).toEqual([]);
    expect(stillOpen(again, undefined)).toBeNull();
    expect(isRunning(job.id)).toBe(false);
    // Nothing is missing any more, so nothing more was counted.
    expect(met().seen_count).toBe(1);
  });

  it("'Check again' makes nothing in n8n: a table the build declares is only made when the workflow is saved", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, tableBuild([saveOrder()], { dataTables: [ORDERS] }));
    const n8n = memoryTables();
    useTableSource(n8n.maker);
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);

    const checked = await checkAgain(db, job.id);
    expect(checked).toMatchObject({ checked: true, open: [], tables: { made: [] } });
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual([]);
    expect(getFlow(db, job.id).tables).toBeUndefined();
    // What the office will do at saving time is said, and is nothing for the owner to do.
    expect(getFlow(db, job.id).handover!.later).toEqual(['The office makes the data table "Cafe Orders" when the workflow is saved to n8n (the step "Save Order" uses it).']);

    const saved = await prepareSave(db, job.id, n8n.maker);
    expect(saved.tables.made.map((t) => t.name)).toEqual(["Cafe Orders"]);
    expect(n8n.calls.filter((c) => c.startsWith("create"))).toEqual(["create Cafe Orders"]);
    expect(stillOpen(saved, undefined)).toBeNull();
  });

  it("a table that could not be made is on the list until the next try: 'Check again' takes it off, the next save tries again", async () => {
    const db = openDb(":memory:");
    const job = jobOf(db, tableBuild([saveOrder()], { dataTables: [ORDERS] }));
    let down = true;
    const n8n = memoryTables({ failCreate: () => (down ? "n8n returned HTTP 500." : null) });
    useTableSource(n8n.maker);
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);

    const failed = await prepareSave(db, job.id, n8n.maker);
    expect(failed.open).toEqual([expect.stringContaining('The data table "Cafe Orders" could not be made')]);
    expect(stillOpen(failed, undefined)).not.toBeNull();

    expect((await checkAgain(db, job.id)).open).toEqual([]);
    expect(getFlow(db, job.id).handover).toMatchObject({ owner: [], later: [expect.stringContaining("Cafe Orders")] });

    down = false;
    const saved = await prepareSave(db, job.id, n8n.maker);
    expect(saved.tables.made.map((t) => t.name)).toEqual(["Cafe Orders"]);
    expect(saved.open).toEqual([]);
  });

  it("'Check again' does nothing without a build, without a line to n8n, while the team is at the build, or while the job is worked on", async () => {
    const db = openDb(":memory:");
    const n8n = memoryTables();
    useTableSource(n8n.maker);
    useHandoverTools(fakeN8nWithTables({ source: null }).tools);

    const empty = jobOf(db, null);
    expect(await checkAgain(db, empty.id)).toMatchObject({ checked: false, why: "Kai has not built a workflow for this job yet.", open: [] });
    expect(await prepareSave(db, empty.id, n8n.maker)).toMatchObject({ checked: false, why: "Kai has not built a workflow for this job yet." });
    expect(runs(db, empty.id)).toBe(0);

    const job = jobOf(db, tableBuild([saveOrder()], { dataTables: [ORDERS] }));
    useHandoverTools(null);
    expect((await checkAgain(db, job.id)).why).toContain("N8N_MCP_TOKEN is not set");

    useHandoverTools(fakeN8nWithTables({ source: null }).tools);
    updateJob(db, job.id, { stage: "build_qa", status: "waiting" });
    expect((await checkAgain(db, job.id)).why).toBe("Kai and Rosa have not finished this build yet, so the check was not repeated.");

    updateJob(db, job.id, { stage: "done", status: "done" });
    const release = holdJob(job.id)!;
    expect((await checkAgain(db, job.id)).why).toContain("The team is still working on this job");
    release();

    expect(n8n.calls).toEqual([]);
    expect(runs(db, job.id)).toBe(1);
    expect(getFlow(db, job.id).handover).toBeUndefined();
  });
});

// ---------- the words both offices share ----------

describe("the words both offices share (lib/save-words.ts)", () => {
  it("a save request carries the owner's two possible 'anyway's, and nothing when there is none", () => {
    expect(saveFlags(false, 0)).toBeUndefined();
    expect(saveFlags(true, 0)).toEqual({ untested: true });
    expect(saveFlags(false, 3)).toEqual({ unfilled: 3 });
    expect(saveFlags(true, 3)).toEqual({ untested: true, unfilled: 3 });
  });

  it("the question says how many things were open, where they are listed, and what happens on a yes", () => {
    const one = openQuestion("push", 1);
    expect(one).toMatchObject({ title: "Save a workflow that is not finished?", yes: "Save anyway" });
    expect(one.body).toContain("At the last check 1 thing was still open in this workflow. It is listed on Kai's card under “Still open”.");
    expect(one.body).toContain("The office checks every step once more just before it saves, and fills in what it can.");
    expect(one.body).toContain("It is created switched off");
    const many = openQuestion("copy", 4);
    expect(many).toMatchObject({ title: "Upload a [TEST] copy of a workflow that is not finished?", yes: "Upload anyway" });
    expect(many.body).toContain("At the last check 4 things were still open in this workflow. They are listed");
    expect(many.body).toContain("A step that is not filled in will fail in the test.");
  });

  it("the list has a heading, a hint and a short warning for the card that does not show it", () => {
    expect(openHeading(1)).toBe("Still open: 1 thing only you can do");
    expect(openHeading(5)).toBe("Still open: 5 things only you can do");
    expect(OPEN_HINT).toContain("“Check again”");
    expect(openWarning(1)).toBe("⚠️ 1 thing in this workflow is still open: see “Still open” on Kai's card.");
    expect(openWarning(2)).toContain("2 things in this workflow are still open");
  });

  it("says when the last check ran and what it left", () => {
    const when = (iso: string) => `on ${iso.slice(0, 10)}`;
    expect(checkedLine(null, when)).toBeNull();
    expect(checkedLine({ owner: ["a"] }, when)).toBeNull();
    expect(checkedLine({ checkedAt: "2026-12-08T04:00:00.000Z", live: true, owner: [] }, when)).toBe("Checked against your n8n on 2026-12-08: every value, login and name is filled in.");
    expect(checkedLine({ checkedAt: "2026-12-08T04:00:00.000Z", live: true, owner: ["a", "b"] }, when)).toBe("Checked against your n8n on 2026-12-08: 2 things still open.");
    expect(checkedLine({ checkedAt: "2026-12-08T04:00:00.000Z", live: false, owner: ["a"] }, when)).toBe("Checked without your n8n (it could not be asked) on 2026-12-08: 1 thing still open.");
  });

  it("names the job's data tables, and says which one is the owner's own", () => {
    expect(tablesLine([])).toBeNull();
    expect(tablesLine(undefined)).toBeNull();
    expect(tablesLine([{ name: "Cafe Orders", made: true }])).toBe("This job's data table in your n8n: “Cafe Orders”.");
    expect(tablesLine([{ name: "Cafe Orders", made: true }, { name: "Money inbox", made: false }])).toBe("This job's data tables in your n8n: “Cafe Orders”, “Money inbox” (your own table).");
  });

  it("says what the office did at a click: the tables it made and the values it filled in", () => {
    const done = prep([], { tables: { made: [], notes: ['The office made "Cafe Orders" in your n8n with 2 columns.'], problems: [] }, changed: ['"Save Order": its real ID was filled in.'] });
    expect(preparedLines(done)).toEqual(['The office made "Cafe Orders" in your n8n with 2 columns.', '"Save Order": its real ID was filled in.']);
    expect(preparedLines(prep([]))).toEqual(["Every step was checked against your n8n just now. There was nothing new to fill in."]);
    expect(preparedLines(prep(["a"], { checked: false, why: "Your n8n was not asked." }))).toEqual(["Your n8n was not asked."]);
    expect(preparedLines(null)).toEqual([]);
    // What is still open is never repeated here: the card lists it.
    expect(preparedLines(prep(["Pick a login."])).join(" ")).not.toContain("Pick a login.");
  });

  it("reads what was done off the server's answer, and off the error of a refused save", () => {
    const done = prep([], { changed: ["Filled in."] });
    expect(didLines({ workflowId: "w1", prepared: done })).toEqual(["Filled in."]);
    expect(didLines(Object.assign(new Error("Not saved to n8n."), { prepared: done }), "Not saved to n8n.")).toEqual(["Filled in."]);
    // A check that could not run says why once, not twice.
    const not = prep([], { checked: false, why: "The team is still working on this job." });
    expect(didLines(Object.assign(new Error("The team is still working on this job."), { prepared: not }), "The team is still working on this job.")).toEqual([]);
    // An answer without it (a test result, a plain error) says nothing.
    for (const from of [null, undefined, {}, { prepared: null }, { prepared: "x" }, { prepared: { changed: [] } }, new Error("n8n returned HTTP 502.")]) expect(preparedOf(from)).toBeNull();
    expect(preparedOf({ prepared: { checked: true } })).toEqual({ checked: true, why: null, tables: { made: [], notes: [], problems: [] }, changed: [], open: [] });
  });

  it("imports nothing: it decides what is said, never what is done", () => {
    expect(src("lib/save-words.ts")).not.toMatch(/^\s*import\s|require\(|fetch\(/m);
  });
});

// ---------- the addresses ----------

describe("the addresses that save a workflow, and 'Check again'", () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(rel);
      return /\.(ts|tsx|mts)$/.test(e.name) ? [rel] : [];
    });
  const files = ["lib", "app", "components", "scripts"].flatMap(walk);
  const using = (pattern: RegExp) => files.filter((f) => pattern.test(src(f))).sort();

  it("'Push to my n8n' stops after the check and before anything is pushed, unless the owner said so", () => {
    const push = src("app/api/jobs/[id]/push/route.ts");
    const between = push.slice(push.indexOf("await prepareSave(db"), push.indexOf("await pushJobToN8n(db"));
    expect(between).toContain("const stop = stillOpen(prepared, body?.unfilled);");
    expect(between).toContain("if (stop) return Response.json({ error: stop, unfilled: true, prepared }, { status: 409 });");
  });

  it("'Upload [TEST] copy' stops the same way, and its yes is a whole number", () => {
    const copy = src("app/api/jobs/[id]/test-run/route.ts");
    const between = copy.slice(copy.indexOf("await prepareSave(db"), copy.indexOf("await createTestCopy(db"));
    expect(between).toContain("const stop = stillOpen(prepared, body.data.unfilled);");
    expect(between).toContain("if (stop) return Response.json({ error: stop, unfilled: true, prepared }, { status: 409 });");
    expect(copy).toContain('z.object({ action: z.literal("create"), unfilled: z.number().int().min(1).max(10_000).optional() })');
  });

  it("'Check again' is a request of this computer only, checks, and can neither make a table nor save a workflow", () => {
    const check = src("app/api/jobs/[id]/check/route.ts");
    expect(check).toContain("if (!isSameOrigin(req)) return forbidden();");
    expect(check.indexOf("isSameOrigin(req)")).toBeLessThan(check.indexOf("getDb()"));
    expect(check).toContain("await checkAgain(db, id,");
    expect(check).not.toMatch(/prepareSave|setUpTables|createDataTable|n8n-client|n8nFromEnv|n8n-jobs|pushJobToN8n|createTestCopy|export async function GET/);
    // `checkAgain` is the pass with no client to make anything with.
    const save = src("lib/handover/save.ts");
    expect(save).toContain("return pass(db, jobId, null, publish, tools);");
    // (The gate is the owner's yes to an exact list, for "Create missing tables": with no client there is nothing it could let through.)
    expect(save).toContain("const tables = client ? await setUpTables(db, jobId, client, new Date(), gate) : NOTHING;");
    expect(save.split("setUpTables(").length - 1).toBe(1);
    expect(using(/\bcheckAgain\(/)).toEqual(["app/api/jobs/[id]/check/route.ts", "lib/handover/save.ts"]);
    // The proof command stops at the same gate as the buttons, and has no way to say "save anyway".
    expect(using(/\bstillOpen\(/)).toEqual(["app/api/jobs/[id]/push/route.ts", "app/api/jobs/[id]/test-run/route.ts", "lib/handover/save.ts", "scripts/proof-autofill.ts"]);
    expect(src("scripts/proof-autofill.ts")).toContain("const stop = stillOpen(prepared, undefined);");
  });

  it("the job's state names its data tables, and nothing else about them", () => {
    expect(src("app/api/jobs/[id]/state/route.ts")).toContain("tables: (flow.tables ?? []).map((t) => ({ name: t.name, made: t.made })),");
  });
});

// ---------- the two offices ----------

describe("the cards of both offices are twins", () => {
  const twoD = src("components/N8nPanels.tsx");
  const threeD = src("components/studio/Work.tsx");

  it("send the same requests with the same data", () => {
    for (const [file, card] of [["components/N8nPanels.tsx", twoD], ["components/studio/Work.tsx", threeD]] as const) {
      expect(card, file).toContain("post(`/api/jobs/${jobId}/push`, saveFlags(untested, unfilled))");
      expect(card, file).toContain("post(`/api/jobs/${jobId}/check`)");
      expect(card, file).toContain('act("create", unfilled > 0 ? { action: "create", unfilled } : { action: "create" })');
      // What the owner is shown is what the request names: the list of the last check.
      expect(card, file).toContain("const open = live.handover?.owner ?? [];");
      expect(card, file).toContain("const unfilled = open.length;");
      expect(card, file).toContain("const unfilled = (live.handover?.owner ?? []).length;");
    }
  });

  it("show the same things with the same words", () => {
    for (const [file, card] of [["components/N8nPanels.tsx", twoD], ["components/studio/Work.tsx", threeD]] as const) {
      for (const text of [
        '"Check again"', "Checking…", "{openHeading(open.length)}", "{OPEN_HINT}", "{openWarning(unfilled)}", "checkedLine(live.handover,", "tablesLine(live.tables)",
        "The office does this when you save the workflow to n8n", "What the office did just now", "didLines(err, said)", "<Did lines={did} />",
        'title="Free. Looks in your n8n and fills in what is there now. It saves nothing to n8n."',
      ]) {
        expect(card, `${file} should have ${text}`).toContain(text);
      }
      // The whole list is shown, numbered, never cut short.
      expect(card, file).toContain("{open.map((o, i) => (");
    }
  });

  it("a workflow with something open is only sent after the owner's yes", () => {
    // 2D: the browser's own question, before anything is sent.
    expect(twoD).toContain('const ask = openQuestion("push", unfilled);');
    expect(twoD).toContain('const ask = openQuestion("copy", unfilled);');
    expect(twoD.split("if (unfilled > 0 && !window.confirm(`${ask.title}\\n\\n${ask.body}`)) return;").length - 1).toBe(2);
    expect(twoD.indexOf('const ask = openQuestion("push", unfilled);')).toBeLessThan(twoD.indexOf("saveFlags(untested, unfilled)"));
    // 3D: the office's own dialog; the request is only sent from its yes.
    expect(threeD).toContain('const push = () => (unfilled > 0 ? onConfirm({ ...openQuestion("push", unfilled), danger: true, onYes: send }) : send());');
    expect(threeD).toContain('if (unfilled > 0) onConfirm({ ...openQuestion("copy", unfilled), danger: true, onYes: go });');
    expect(threeD.split("saveFlags(untested, unfilled)").length - 1).toBe(1);
  });

  it("'Check again' asks nothing and is free: it is one request with no data", () => {
    for (const card of [twoD, threeD]) {
      expect(card).toContain('const check = () => void run("check", () => post(`/api/jobs/${jobId}/check`));');
      expect(card).toContain("onClick={check}");
    }
  });
});
