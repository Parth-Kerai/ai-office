import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addEvent, addMessage, createClient, createJob, getClient, getFlow, getJob, insertRun, listEvents, openDb, setFlow, updateJob, type DB, type JobFlowState } from "@/lib/db";
import { DeleteError, deleteJob, deletePreview, officeRecord } from "@/lib/job-delete";
import { acting, deletedMessage, itemLine, n8nQuestion, officeOnlyQuestion, switchedOn, switchedOnWarning } from "@/lib/job-tools";
import { createN8nClient, type N8nWorkflow } from "@/lib/n8n-client";
import { holdJob } from "@/lib/orchestrator";

/**
 * Deleting a finished job (the owner's request of 2026-11-15): from the
 * office only, or from the office and n8n. The owner's rules are the tests:
 * a backup first, the exact list, "are you sure?", a second warning for a
 * switched-on workflow, and never a workflow the office did not make.
 */

let projects: string;
let backups: string;
beforeAll(() => {
  projects = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-del-p-"));
  backups = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-del-b-"));
  process.env.PROJECTS_DIR = projects;
  process.env.BACKUPS_DIR = backups;
});
afterAll(() => {
  fs.rmSync(projects, { recursive: true, force: true });
  fs.rmSync(backups, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
  delete process.env.BACKUPS_DIR;
});

type Wf = Partial<N8nWorkflow> & { name: string };
const wf = (name: string, over: Partial<N8nWorkflow> = {}): Wf => ({ name, nodes: [], connections: {}, active: false, activeVersionId: null, versionId: "v1", isArchived: false, updatedAt: "2026-11-15T04:15:00.000Z", ...over });

/** A stand-in for n8n with workflows in memory, behind the office's real client (so the client's own guards run). */
function fakeN8n(workflows: Record<string, Wf>) {
  const calls: string[] = [];
  const failArchive = new Set<string>();
  const down = { on: false };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname.replace("/api/v1", "")}`);
    if (down.on) return json({ message: "n8n is restarting" }, 503);
    const m = /\/workflows\/([^/]+)(\/archive)?$/.exec(url.pathname);
    const id = m ? decodeURIComponent(m[1]) : "";
    const found = workflows[id];
    if (!m || !found) return json({ message: "Not Found" }, 404);
    if (method === "GET") return json({ id, ...found });
    if (method === "DELETE") {
      delete workflows[id];
      return json({});
    }
    if (method === "POST" && m[2]) {
      if (failArchive.has(id)) return json({ message: "boom" }, 500);
      Object.assign(found, { isArchived: true, active: false, activeVersionId: null }); // n8n switches a workflow off when it archives it
      return json({ id, ...found });
    }
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;
  const client = createN8nClient({ baseUrl: "https://n8n.example.test", apiKey: "k", fetchImpl: impl, retries: 0, sleep: async () => {} });
  return { client, calls, workflows, failArchive, down, changes: () => calls.filter((c) => !c.startsWith("GET ")) };
}

/** A finished job with a chat, a run, a cost line, a log line and a folder. */
function doneJob(db: DB, clientName: string, flow: Partial<JobFlowState> = {}, clientId?: string) {
  const client = clientId ? getClient(db, clientId)! : createClient(db, clientName);
  const job = createJob(db, client.id, `${clientName}: enquiries`);
  updateJob(db, job.id, { stage: "done", status: "done", cost_usd: 1.17 });
  setFlow(db, job.id, { ...getFlow(db, job.id), ...flow });
  addMessage(db, { job_id: job.id, agent_id: "maya", role: "user", content: "Hello" });
  const runId = insertRun(db, { job_id: job.id, agent_id: "kai", status: "done", summary: "Built." });
  db.prepare("INSERT INTO token_usage (job_id, agent_id, run_id, model, cost_usd) VALUES (?, 'kai', ?, 'm', 0.1)").run(job.id, runId);
  addEvent(db, job.id, "sam", "done", "Package ready.");
  const dir = path.join(projects, client.slug, job.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "workflow.json"), "{}");
  return { job, client, dir };
}
const n8nState = (workflowId: string, errorWorkflowId: string | null = null, over: Record<string, unknown> = {}) =>
  ({ n8n: { workflowId, url: "u", errorWorkflowId, errorUrl: null, verified: true, pushedAt: "2026-11-15T03:00:00.000Z", versionId: "v1", errorVersionId: "v1", ...over } }) as Partial<JobFlowState>;
const testCopy = (workflowId: string) => ({ testRun: { workflowId, url: "u", trigger: "webhook", webhookPath: "p", httpMethod: "POST", changes: [], createdAt: "x", results: {} } }) as Partial<JobFlowState>;
const rows = (db: DB, table: string, jobId: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE job_id = ?`).get(jobId) as { n: number }).n;
const backupDirs = () => (fs.existsSync(path.join(backups, "deleted-jobs")) ? fs.readdirSync(path.join(backups, "deleted-jobs")) : []);

describe("Delete: which workflows the office made for a job", () => {
  it("is exactly what is on the job's record: the pushed workflow, its error workflow, the [TEST] copy, a workflow the finish line created, and earlier pushes", () => {
    const flow = {
      ...n8nState("w1", "e1"), ...testCopy("t1"),
      finish: { status: "applied", at: "x", workflowId: "w1", url: "u", created: true, reasons: [], changes: [], backups: [], wasLive: false, list: [] },
      earlierPushes: [{ workflowId: "w0", errorWorkflowId: "e1", pushedAt: "x" }, { workflowId: "w00", errorWorkflowId: "e0", pushedAt: "x" }],
    } as unknown as JobFlowState;
    expect(officeRecord(flow)).toEqual([
      { id: "w1", kind: "workflow" }, { id: "e1", kind: "error_workflow" }, { id: "t1", kind: "test_copy" },
      { id: "w0", kind: "earlier" }, { id: "w00", kind: "earlier" }, { id: "e0", kind: "earlier_error" }, // e1 is listed once
    ]);
    expect(officeRecord({} as JobFlowState)).toEqual([]);
    // A finish that only updated a workflow adds nothing: the workflow is the pushed one.
    expect(officeRecord({ finish: { created: false, workflowId: "x" } } as unknown as JobFlowState)).toEqual([]);
  });
});

describe("Delete: what the owner is shown first", () => {
  it("lists each workflow with its name, on or off, last change and whether the owner changed it, and what would happen to it", async () => {
    const db = openDb(":memory:");
    const { job } = doneJob(db, "Sunrise Cafe", { ...n8nState("w1", "e1"), ...testCopy("t1"), earlierPushes: [{ workflowId: "gone1", errorWorkflowId: "arch1", pushedAt: "x" }] });
    const n8n = fakeN8n({
      w1: wf("Sunrise Cafe: enquiries", { activeVersionId: "v7", versionId: "v7" }), // switched on, and changed by hand since the office saved v1
      e1: wf("Sunrise Cafe: errors"),
      t1: wf("[TEST] Sunrise Cafe: enquiries"),
      arch1: wf("Old errors", { isArchived: true }),
      other: wf("Not the office's"),
    });
    const p = await deletePreview(db, job.id, n8n.client);
    expect(p).toMatchObject({ title: "Sunrise Cafe: enquiries", client: "Sunrise Cafe", lastJobOfClient: true, n8nProblem: null });
    expect(p.backups).toBe(path.join(backups, "deleted-jobs"));
    expect(p.workflows.map((w) => [w.id, w.state, w.action, w.changedByYou])).toEqual([
      ["w1", "on", "archive", true], ["e1", "off", "archive", false], ["t1", "off", "delete", null], ["gone1", "gone", "none", null], ["arch1", "archived", "none", null],
    ]);
    expect(p.workflows.some((w) => w.id === "other")).toBe(false); // never found by looking around in n8n
    expect(n8n.changes()).toEqual([]); // reading only

    expect(itemLine(p.workflows[0])).toContain("SWITCHED ON");
    expect(itemLine(p.workflows[0])).toContain("changed by you since the office made it");
    expect(itemLine(p.workflows[0])).toContain("Will be ARCHIVED");
    expect(itemLine(p.workflows[2])).toContain("Will be DELETED for good (a test copy)");
    expect(itemLine(p.workflows[3])).toContain("Left alone: it is no longer in your n8n.");
    // The questions name the exact list; the second warning names only what is switched on.
    const q = n8nQuestion(p);
    for (const name of ["Sunrise Cafe: enquiries", "Sunrise Cafe: errors", "[TEST] Sunrise Cafe: enquiries"]) expect(q).toContain(name);
    expect(q).toContain("Are you sure?");
    expect(q).toContain("remove these 3 workflows in n8n");
    expect(q).toContain("No other workflow in your n8n is touched.");
    expect(q).toContain("A backup is saved first");
    expect(switchedOn(p.workflows).map((w) => w.id)).toEqual(["w1"]);
    expect(switchedOnWarning(p)).toContain("SWITCHED ON");
    expect(switchedOnWarning(p)).toContain("“Sunrise Cafe: enquiries”");
    expect(switchedOnWarning(p)).not.toContain("errors");
    expect(officeOnlyQuestion(p)).toContain("Nothing is touched in n8n");
    expect(officeOnlyQuestion(p)).toContain("the client leaves the list too");
  });

  it("a [TEST] copy that someone switched on, or renamed, is archived instead of deleted; a workflow another job uses is left alone", async () => {
    const db = openDb(":memory:");
    const a = doneJob(db, "Calm Yoga", { ...n8nState("shared"), ...testCopy("t1"), earlierPushes: [{ workflowId: "t2", errorWorkflowId: null, pushedAt: "x" }] });
    doneJob(db, "Calm Yoga", n8nState("shared"), a.client.id);
    const n8n = fakeN8n({ shared: wf("Bookings"), t1: wf("[TEST] Bookings", { active: true }), t2: wf("[TEST] Old bookings") });
    const p = await deletePreview(db, a.job.id, n8n.client);
    expect(p.lastJobOfClient).toBe(false);
    expect(p.workflows.map((w) => [w.id, w.state, w.action])).toEqual([["shared", "off", "none"], ["t1", "on", "archive"], ["t2", "off", "archive"]]); // t2 is not on record as a test copy
    expect(p.workflows[0].note).toBe("another job in the office uses it too.");
  });

  it("offers only the office when there is nothing to remove in n8n, no key, or n8n does not answer", async () => {
    const db = openDb(":memory:");
    const none = doneJob(db, "No Push Co");
    expect((await deletePreview(db, none.job.id, fakeN8n({}).client)).n8nProblem).toContain("no record of making a workflow in n8n");
    const pushed = doneJob(db, "Pushed Co", n8nState("w1"));
    expect((await deletePreview(db, pushed.job.id, null, "N8N_API_KEY is not set.")).n8nProblem).toBe("N8N_API_KEY is not set.");
    const n8n = fakeN8n({ w1: wf("Pushed") });
    n8n.down.on = true;
    const p = await deletePreview(db, pushed.job.id, n8n.client);
    expect(p.n8nProblem).toContain("n8n could not be read just now");
    expect(p.workflows[0].state).toBe("unreadable");
    const gone = await deletePreview(db, pushed.job.id, fakeN8n({}).client);
    expect(gone.n8nProblem).toContain("already gone from n8n or archived");
  });
});

describe("Delete from the office only", () => {
  it("removes the job with its chat, runs, costs and log, keeps a backup, moves the folder, and never contacts n8n", async () => {
    const db = openDb(":memory:");
    const keep = doneJob(db, "Bright Path", n8nState("live1"));
    const { job, client, dir } = doneJob(db, "Morning Bakery", { ...n8nState("w1", "e1"), ...testCopy("t1") });
    // Hana's own records are not the job's: they stay.
    db.prepare("INSERT INTO hana_lessons (id, signature, problem, cause, fix, how_fixed, workflow_name, created_at) VALUES ('l1', 's', 'p', 'c', 'f', 'taught', 'w', 'x')").run();
    db.prepare("INSERT INTO hana_backups (id, issue_id, workflow_id, workflow_json, created_at) VALUES ('b1', ?, 'w1', '{}', 'x')").run(`job:${job.id}`);

    // No line to n8n is given at all.
    const r = await deleteJob(db, job.id, { mode: "office" }, null, new Date("2026-11-15T08:00:00.000Z"));
    expect(r).toMatchObject({ deleted: true, mode: "office", n8n: [], notes: [] });
    expect(getJob(db, job.id)).toBeUndefined();
    for (const table of ["messages", "agent_runs", "token_usage", "job_events"]) expect(rows(db, table, job.id), table).toBe(0);
    expect(getClient(db, client.id)).toBeUndefined(); // its only job
    // The other client's job is untouched.
    expect(getJob(db, keep.job.id)).toMatchObject({ status: "done" });
    for (const table of ["messages", "agent_runs", "token_usage", "job_events"]) expect(rows(db, table, keep.job.id), table).toBe(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM hana_lessons").get() as { n: number }).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM hana_backups").get() as { n: number }).n).toBe(1);

    // The backup: the database as it was, the folder moved (not erased), and a note on how to bring it back.
    expect(r.backupDir).toBe(path.join(backups, "deleted-jobs", `2026-11-15T08-00-00-morning-bakery-${job.id.slice(0, 8)}`));
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.existsSync(path.join(projects, client.slug))).toBe(false); // the empty client folder went with it
    expect(fs.readFileSync(path.join(r.backupDir, "folder", "workflow.json"), "utf8")).toBe("{}");
    expect(fs.existsSync(path.join(r.backupDir, "n8n"))).toBe(false);
    expect(fs.readFileSync(path.join(r.backupDir, "HOW-TO-BRING-IT-BACK.txt"), "utf8")).toContain("To bring the job back in the office");
    expect(JSON.parse(fs.readFileSync(path.join(r.backupDir, "deleted.json"), "utf8"))).toMatchObject({ mode: "office", job: { id: job.id }, client: { name: "Morning Bakery", removedWithJob: true }, n8n: [] });
    const copy = new Database(path.join(r.backupDir, "ai-office.db"), { readonly: true });
    expect((copy.prepare("SELECT title FROM jobs WHERE id = ?").get(job.id) as { title: string }).title).toBe("Morning Bakery: enquiries");
    expect((copy.prepare("SELECT COUNT(*) AS n FROM messages WHERE job_id = ?").get(job.id) as { n: number }).n).toBe(1);
    copy.close();
    expect(deletedMessage(r)).toContain("Nothing was touched in n8n");
  });

  it("keeps the client when it has another job, and refuses a job that is not finished or is being worked on", async () => {
    const db = openDb(":memory:");
    const a = doneJob(db, "Calm Yoga");
    const b = doneJob(db, "Calm Yoga", {}, a.client.id);
    await deleteJob(db, a.job.id, { mode: "office" }, null);
    expect(getClient(db, a.client.id)).toBeDefined();
    expect(getJob(db, b.job.id)).toBeDefined();
    expect(fs.existsSync(b.dir)).toBe(true);

    updateJob(db, b.job.id, { stage: "build_qa", status: "active" });
    await expect(deleteJob(db, b.job.id, { mode: "office" }, null)).rejects.toThrow(/Only a finished job/);
    updateJob(db, b.job.id, { stage: "done", status: "done" });
    const release = holdJob(b.job.id)!;
    await expect(deleteJob(db, b.job.id, { mode: "office" }, null)).rejects.toThrow(/still working on this job/);
    release();
    await expect(deleteJob(db, "nope", { mode: "office" }, null)).rejects.toThrow(DeleteError);
    expect(getJob(db, b.job.id)).toBeDefined();
  });
});

describe("Delete from the office AND n8n", () => {
  const setup = () => {
    const db = openDb(":memory:");
    const j = doneJob(db, "Sunrise Cafe", { ...n8nState("w1", "e1"), ...testCopy("t1") });
    const n8n = fakeN8n({ w1: wf("Sunrise Cafe: enquiries"), e1: wf("Sunrise Cafe: errors"), t1: wf("[TEST] Sunrise Cafe: enquiries"), mine: wf("My own workflow"), "t-other": wf("[TEST] Something else") });
    return { db, ...j, n8n };
  };

  it("backs up each workflow, archives the real ones, deletes the [TEST] copy, checks each, and only then removes the job", async () => {
    const { db, job, n8n } = setup();
    const p = await deletePreview(db, job.id, n8n.client);
    const r = await deleteJob(db, job.id, { mode: "office_and_n8n", workflows: acting(p.workflows).map((w) => w.id), switchedOn: [] }, n8n.client);

    expect(r.n8n).toEqual([
      { id: "t1", name: "[TEST] Sunrise Cafe: enquiries", did: "deleted" },
      { id: "w1", name: "Sunrise Cafe: enquiries", did: "archived" },
      { id: "e1", name: "Sunrise Cafe: errors", did: "archived" },
    ]);
    // Real workflows are archived, never deleted for good: they are still in n8n.
    expect(n8n.changes()).toEqual(["DELETE /workflows/t1", "POST /workflows/w1/archive", "POST /workflows/e1/archive"]);
    expect(n8n.workflows.w1).toMatchObject({ isArchived: true });
    expect(n8n.workflows.e1).toMatchObject({ isArchived: true });
    expect(n8n.workflows.t1).toBeUndefined();
    // Workflows the office did not make for this job are never touched, whatever their name.
    expect(n8n.workflows.mine).toMatchObject({ isArchived: false });
    expect(n8n.workflows["t-other"]).toMatchObject({ isArchived: false });
    expect(n8n.calls.some((c) => c.includes("mine") || c.includes("t-other"))).toBe(false);

    for (const id of ["w1", "e1", "t1"]) expect(JSON.parse(fs.readFileSync(path.join(r.backupDir, "n8n", `${id}.json`), "utf8")).id).toBe(id);
    expect(fs.readFileSync(path.join(r.backupDir, "HOW-TO-BRING-IT-BACK.txt"), "utf8")).toContain("Unarchive");
    expect(getJob(db, job.id)).toBeUndefined();
    expect(deletedMessage(r)).toContain("“Sunrise Cafe: enquiries” archived");
  });

  it("refuses unless the request names exactly the list that n8n holds now, and exactly the workflows that are switched on", async () => {
    const { db, job, n8n } = setup();
    const all = ["w1", "e1", "t1"];
    const before = backupDirs().length;
    const refused = async (ask: { workflows: string[]; switchedOn: string[] }) => {
      await expect(deleteJob(db, job.id, { mode: "office_and_n8n", ...ask }, n8n.client)).rejects.toThrow(/Something changed in n8n after the list was shown/);
    };
    await refused({ workflows: ["w1", "e1"], switchedOn: [] }); // one the owner was not shown
    await refused({ workflows: [...all, "mine"], switchedOn: [] }); // one that is not on the job's record can never be added
    await refused({ workflows: all, switchedOn: ["w1"] }); // shown as switched on, but it is off now
    Object.assign(n8n.workflows.w1, { activeVersionId: "v2" }); // switched on after the list was shown
    await refused({ workflows: all, switchedOn: [] });
    await expect(deleteJob(db, job.id, { mode: "office_and_n8n", workflows: all, switchedOn: [] }, null)).rejects.toThrow(/N8N_API_KEY/);
    // Nothing was removed anywhere, and no backup folder was even started.
    expect(n8n.changes()).toEqual([]);
    expect(getJob(db, job.id)).toBeDefined();
    expect(backupDirs().length).toBe(before);

    // With the second warning acknowledged, the switched-on workflow is archived (n8n switches it off).
    const r = await deleteJob(db, job.id, { mode: "office_and_n8n", workflows: all, switchedOn: ["w1"] }, n8n.client);
    expect(r.n8n.map((d) => d.did)).toEqual(["deleted", "archived", "archived"]);
    expect(n8n.workflows.w1).toMatchObject({ isArchived: true, activeVersionId: null });
  });

  it("stops when n8n refuses one: the job stays, and the answer says what was and was not removed", async () => {
    const { db, job, dir, n8n } = setup();
    n8n.failArchive.add("w1");
    const err = await deleteJob(db, job.id, { mode: "office_and_n8n", workflows: ["w1", "e1", "t1"], switchedOn: [] }, n8n.client).catch((e: Error) => e);
    expect(err).toBeInstanceOf(DeleteError);
    expect((err as Error).message).toContain("“Sunrise Cafe: enquiries” could not be removed in n8n");
    expect((err as Error).message).toContain("Already removed in n8n: “[TEST] Sunrise Cafe: enquiries” (deleted)");
    expect((err as Error).message).toContain("The job is still in the office");
    expect(n8n.workflows.e1).toMatchObject({ isArchived: false }); // it stopped there
    expect(getJob(db, job.id)).toMatchObject({ status: "done" });
    expect(fs.existsSync(dir)).toBe(true);
    expect(listEvents(db, job.id).at(-1)!.message).toContain("Delete stopped");
    // The job is free again for another try.
    expect(holdJob(job.id)).not.toBeNull();
  });

  it("refuses when n8n cannot be read, and when there is nothing to remove there", async () => {
    const { db, job, n8n } = setup();
    n8n.down.on = true;
    await expect(deleteJob(db, job.id, { mode: "office_and_n8n", workflows: ["w1", "e1", "t1"], switchedOn: [] }, n8n.client)).rejects.toThrow(/n8n could not be read just now/);
    await expect(deleteJob(db, job.id, { mode: "office_and_n8n", workflows: [], switchedOn: [] }, fakeN8n({}).client)).rejects.toThrow(/nothing to remove in n8n/);
    expect(getJob(db, job.id)).toBeDefined();
  });
});

describe("Delete: the job's data tables stay in n8n (the owner's rule of 2026-12-08: never delete a table)", () => {
  const withTables = {
    tables: [
      { id: "tblMade000000001", name: "Sunrise Orders", declared: "Sunrise Orders", made: true, at: "2026-12-08T03:00:00.000Z" },
      { id: "tblYours00000002", name: "Sunrise Settings", declared: "Sunrise Settings", made: false, at: "2026-12-08T03:00:00.000Z" },
    ],
    testTables: [{ id: "tblTest000000003", name: "[TEST] Sunrise Orders", of: "tblMade000000001", at: "2026-12-08T03:10:00.000Z" }],
  } as Partial<JobFlowState>;
  const stay = "These 3 data tables stay in your n8n, with their rows: “Sunrise Orders”, “Sunrise Settings”, “[TEST] Sunrise Orders”. The office never deletes a table.";

  it("names them before anything is deleted, in both questions, and says how to remove one by hand", async () => {
    const db = openDb(":memory:");
    const { job } = doneJob(db, "Sunrise Cafe", { ...n8nState("w1"), ...withTables });
    const n8n = fakeN8n({ w1: wf("Sunrise Cafe: enquiries") });
    const p = await deletePreview(db, job.id, n8n.client);
    expect(p.tables).toEqual(["Sunrise Orders", "Sunrise Settings", "[TEST] Sunrise Orders"]);
    for (const question of [officeOnlyQuestion(p), n8nQuestion(p)]) {
      expect(question).toContain(stay);
      expect(question).toContain("To remove one: in n8n, open the “Data tables” tab of your project and delete the table there.");
    }
    // Without n8n the tables are named all the same: they are on the job's own record.
    expect((await deletePreview(db, job.id, null)).tables).toEqual(p.tables);
    // A job without tables says nothing about them.
    const plain = await deletePreview(db, doneJob(db, "Plain Cafe").job.id, null);
    expect(plain.tables).toBeUndefined();
    expect(officeOnlyQuestion(plain)).not.toContain("data table");
    // Looking sent nothing to n8n about a table.
    expect(n8n.calls.filter((c) => c.includes("data-tables"))).toEqual([]);
  });

  it("deletes the job from the office and n8n without one call about a table, and writes down which tables are left", async () => {
    const db = openDb(":memory:");
    const { job } = doneJob(db, "Sunrise Cafe", { ...n8nState("w1"), ...testCopy("t1"), ...withTables });
    const n8n = fakeN8n({ w1: wf("Sunrise Cafe: enquiries"), t1: wf("[TEST] Sunrise Cafe: enquiries") });
    const r = await deleteJob(db, job.id, { mode: "office_and_n8n", workflows: ["w1", "t1"], switchedOn: [] }, n8n.client);
    expect(r.tables).toEqual(["Sunrise Orders", "Sunrise Settings", "[TEST] Sunrise Orders"]);
    expect(deletedMessage(r)).toContain(stay);
    // Only the two workflows were touched: the real one archived, the [TEST] copy deleted. Nothing about a table.
    expect(n8n.changes()).toEqual(["DELETE /workflows/t1", "POST /workflows/w1/archive"]);
    expect(n8n.calls.filter((c) => c.includes("data-tables"))).toEqual([]);
    const record = JSON.parse(fs.readFileSync(path.join(r.backupDir, "deleted.json"), "utf8"));
    expect(record.dataTablesLeftInN8n).toEqual([
      { id: "tblMade000000001", name: "Sunrise Orders", what: "made by the office for this job" },
      { id: "tblYours00000002", name: "Sunrise Settings", what: "your own table, used by this job" },
      { id: "tblTest000000003", name: "[TEST] Sunrise Orders", what: "a [TEST] table the office made for this job's test copies" },
    ]);
    expect(fs.readFileSync(path.join(r.backupDir, "HOW-TO-BRING-IT-BACK.txt"), "utf8")).toContain("which data tables of the job stay in n8n (the office never deletes a table)");
  });

  it("warns about a test table a workflow uses now, and no longer names one the owner already deleted", async () => {
    const db = openDb(":memory:");
    const by = ["\"[TEST] Sunrise Cafe: enquiries\" (switched on)"];
    const { job } = doneJob(db, "Sunrise Cafe", {
      ...n8nState("w1"),
      tables: withTables.tables,
      testTables: [
        // The owner turned the [TEST] copy into a live app: its table may hold real data.
        { id: "tblTest000000003", name: "[TEST] Sunrise Orders", of: "Sunrise Orders", at: "2026-12-08T03:10:00.000Z", inUse: { at: "2026-12-09T03:10:00.000Z", by } },
        // Deleted by the owner in n8n.
        { id: "tblTest000000004", name: "[TEST] Sunrise Settings", of: "Sunrise Settings", at: "2026-12-08T03:10:00.000Z", gone: "2026-12-09T03:10:00.000Z" },
        { id: "tblTest000000005", name: "[TEST] Sunrise Orders - job ab12", of: "Sunrise Orders", at: "2026-12-09T03:10:00.000Z" },
      ],
    });
    const n8n = fakeN8n({ w1: wf("Sunrise Cafe: enquiries") });
    const p = await deletePreview(db, job.id, n8n.client);
    expect(p.tables).toEqual(["Sunrise Orders", "Sunrise Settings", { name: "[TEST] Sunrise Orders", usedBy: by[0] }, "[TEST] Sunrise Orders - job ab12"]);
    const warned = `“[TEST] Sunrise Orders” (now used by ${by[0]}: do not delete this one while that workflow needs it)`;
    for (const question of [officeOnlyQuestion(p), n8nQuestion(p)]) {
      expect(question).toContain(`These 4 data tables stay in your n8n, with their rows: “Sunrise Orders”, “Sunrise Settings”, ${warned}, “[TEST] Sunrise Orders - job ab12”.`);
      expect(question).not.toContain("[TEST] Sunrise Settings");
    }
    const r = await deleteJob(db, job.id, { mode: "office" }, null);
    expect(deletedMessage(r)).toContain(warned);
    const record = JSON.parse(fs.readFileSync(path.join(r.backupDir, "deleted.json"), "utf8"));
    expect(record.dataTablesLeftInN8n.slice(2)).toEqual([
      { id: "tblTest000000003", name: "[TEST] Sunrise Orders", what: `a [TEST] table the office made for this job's test copies, now used by ${by[0]}: do not delete it while that workflow needs it` },
      { id: "tblTest000000005", name: "[TEST] Sunrise Orders - job ab12", what: "a [TEST] table the office made for this job's test copies" },
    ]);
  });

  it("the office-only delete says the same, and the delete code has no way to reach a table", async () => {
    const db = openDb(":memory:");
    const { job } = doneJob(db, "Sunrise Cafe", withTables);
    const r = await deleteJob(db, job.id, { mode: "office" }, null);
    expect(deletedMessage(r)).toContain(stay);
    const code = fs.readFileSync(path.join(process.cwd(), "lib/job-delete.ts"), "utf8");
    expect(code).not.toMatch(/DataTable|data-tables|setUpTables|clearTestTable/);
  });
});
