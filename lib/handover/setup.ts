import { loadJobFiles } from "../agents/team";
import { addEvent, getFlow, setFlow, type DB } from "../db";
import { isLive, type N8nDataTable, type N8nNewTable, type N8nTableUsers } from "../n8n-client";
import { GENERATED_SECRET_STANDIN, withSecret } from "./check";
import type { TestTableTwin } from "../test-run";
import { buildTables, jobSecret, tableJob } from "./run";
import { DATA_TABLE, TEST_TABLE_PREFIX, missingColumns, namesFor, planNote, tableChoice, tableReader, type DeclaredTable, type JobTable, type TablePlan, type TableSource, type TestTableEntry } from "./tables";

export { testTableIds, testTablesOf, testTablesUsed } from "./tables";

/**
 * Making the data tables a job needs (the owner's request and yes of
 * 2026-12-08: "If a data table the job needs does not exist, create it with
 * the right columns (exact names and capitals). Never reuse a table that
 * another live workflow already uses; make a new one for this job.").
 *
 * This is the ONE place that makes a data table for a job. It runs only when
 * the owner saves the job's workflow to n8n ("Push to my n8n", "Upload [TEST]
 * copy", "Test and fix"), never while the team builds. What is to happen with
 * each declared table is decided by `planTables` in ./tables.ts (pure); this
 * file only carries it out and keeps the job's record. A table the build does
 * not declare but its own steps fully describe counts as declared (the
 * owner's request of 2026-12-08, for all jobs, old and new: `buildTables`).
 *
 * The owner's rules, all kept here:
 * - Only ever MAKE a table, with its first rows. Never change, rename or
 *   delete a table or a column, and never touch a row of a real table. (The
 *   n8n client has no function that could.)
 * - A table another workflow or another job uses is never used: the job gets
 *   its own, under a name of its own, and the owner is told why.
 * - The job's secret goes into a first row only on the way to n8n; it is
 *   never written into a note, the log or the record.
 *
 * The job's TEST tables (the owner's yes of 2026-12-08; second half of this
 * file): every test copy of a job works on tables of its own, named
 * "[TEST] ...", so a test never reads or writes a real table.
 * - `prepareTestTables` makes one for each table the build declares, with the
 *   declared columns and first rows. It only ever takes a table that is on the
 *   job's own list of test tables, or makes a new one: never a table it finds
 *   by name.
 * - `resetTestTables` empties them at the start of a pass through the tests
 *   and writes the first rows again. It is the one caller of the client's
 *   `emptyTestTable`, and only for tables on the job's own list.
 * - A test table is the office's only while nothing uses it but the job's own
 *   switched-off test copy (`testTablesTaken`, asked before a table is given
 *   to a copy and before every emptying). The owner once turned a [TEST] copy
 *   into a live app: from the moment a copy is switched on, or any other
 *   workflow uses the table, it may hold real data. It is then marked
 *   (`inUse`, never cleared), never emptied or tested with again, and the
 *   job gets a new test table.
 * - The list (`flow.testTables`) is kept for good and shown in the job's
 *   reports, so the owner can delete old ones by hand. The office never
 *   deletes a table, a test table included.
 */

/** What this file needs from the n8n client: the reads of ./tables.ts, and the one function that makes a table. */
export interface TableMaker extends TableSource {
  createDataTable(t: N8nNewTable): Promise<{ table: N8nDataTable; rowsAdded: number; rowsProblem: string | null }>;
}

export interface TableSetup {
  /** The tables made just now. */
  made: JobTable[];
  /** What was done, in words for the owner. */
  notes: string[];
  /** What could not be done, and what the owner can do about it. */
  problems: string[];
  /** Set when the caller's gate said no once n8n was read: nothing was made and nothing was put on record. This is why. */
  refused?: string;
}

/**
 * A caller's last word before anything is made ("Create missing tables": the owner said yes to an exact list).
 * It is asked once, with what the office is about to do as n8n is at that moment. A text stops everything.
 */
export type TablesGate = (plans: TablePlan[]) => string | null;

const quote = (names: string[]) => names.map((n) => `"${n}"`).join(", ");
const short = (err: unknown) => (err instanceof Error ? err.message : "error").replace(/\.$/, "").slice(0, 200);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Where the owner finds the job's secret, for a row typed by hand. The secret itself is never written here. */
const SECRET_HINT = ` Where it says ${GENERATED_SECRET_STANDIN}, type this job's secret: Kai's notes show it with the address to paste (the part after the question mark, or the header to send).`;

/** The rows as the owner would type them, with the stand-in where the job's secret goes (never the secret itself). */
const rowsAsText = (rows: Array<Record<string, unknown>>) => rows.map((r) => Object.entries(r).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(", ")).join("; ");

/**
 * Makes every declared table of the job's newest build that does not exist
 * yet, and puts the tables the job uses on its record. Never throws: what
 * could not be done comes back under `problems`.
 *
 * With a `gate`, n8n is read once, the gate is asked with exactly the plan
 * that would be carried out, and nothing is made or recorded unless it agrees
 * (`refused`). One read, one plan, one decision: what the gate saw is what is done.
 */
export async function setUpTables(db: DB, jobId: string, client: TableMaker, now: Date = new Date(), gate?: TablesGate): Promise<TableSetup> {
  const out: TableSetup = { made: [], notes: [], problems: [] };
  const build = loadJobFiles(db, jobId).build;
  // The tables Kai declares, and the ones only the build's own steps describe (a build made before Kai declared tables).
  const declared = buildTables(db, jobId, build).tables;
  if (!build || declared.length === 0) {
    const stop = gate?.([]) ?? null;
    return stop ? { ...out, refused: stop } : out;
  }

  let plans: Awaited<ReturnType<ReturnType<typeof tableReader>["plan"]>>;
  try {
    plans = await tableReader(client, tableJob(db, jobId, build)).plan();
  } catch (err) {
    const unread = `The data tables in your n8n could not be read (${short(err)}), so no table was made. Try again in a minute.`;
    // With a gate nothing goes on that it did not see.
    if (gate) return { ...out, refused: unread };
    out.problems.push(unread);
    return out;
  }
  const stop = gate?.(plans) ?? null;
  if (stop) return { ...out, refused: stop };
  const secret = jobSecret(db, jobId, build);
  const at = now.toISOString();
  /** The record is saved after every table, so a later failure never loses what was already made. */
  const put = (t: JobTable) => {
    const flow = getFlow(db, jobId);
    const record = (flow.tables ?? []).filter((r) => !same(r.declared, t.declared));
    flow.tables = [...record, t];
    setFlow(db, jobId, flow);
  };

  for (const p of plans) {
    if (p.do === "blocked") {
      out.problems.push(
        `The data table "${p.declared.name}" was not made: ${p.why}. ` +
          (p.retry ? "Try again in a minute." : `In n8n: open the "Data tables" tab of your project and remove the ones you no longer need, or tell Kai another name for this table with "Fix or change this job".`),
      );
      continue;
    }
    if (p.do === "use") {
      if (!p.onRecord) {
        put({ id: p.table.id, name: p.table.name, declared: p.declared.name, made: false, at });
        const firstRows = p.declared.firstRows ?? [];
        out.notes.push(
          `Your data table "${p.table.name}" is used for this job: no other workflow uses it, and it has the columns the workflow needs.` +
            // The office writes first rows only into a table it has just made, and it never reads a row, so it cannot know what this one holds.
            (firstRows.length
              ? ` The office did not write into it, because it only writes into a table it has just made. The workflow expects ${firstRows.length === 1 ? "this row" : "these rows"} in it: ${rowsAsText(firstRows)}. If the table does not hold ${firstRows.length === 1 ? "it" : "them"} yet, add ${firstRows.length === 1 ? "it" : "them"} in n8n (the "Data tables" tab of your project).` +
                (JSON.stringify(firstRows).includes(GENERATED_SECRET_STANDIN) ? SECRET_HINT : "")
              : ""),
        );
      }
      if (p.missing.length) {
        out.problems.push(
          `The data table "${p.table.name}" has no column ${quote(p.missing)}, and the office never changes a table. ` +
            `In n8n: open the "Data tables" tab of your project, open "${p.table.name}", and add ${p.missing.length === 1 ? "that column" : "those columns"} with exactly ${p.missing.length === 1 ? "that name" : "those names"} (capitals included).`,
        );
      }
      continue;
    }
    const rows = p.declared.firstRows ?? [];
    try {
      const made = await client.createDataTable({ name: p.name, columns: p.declared.columns.map((c) => ({ name: c.name, type: c.type })), rows: withSecret(rows, secret) });
      const table: JobTable = { id: made.table.id, name: made.table.name || p.name, declared: p.declared.name, made: true, at };
      put(table);
      out.made.push(table);
      const what = `${p.declared.columns.length} column${p.declared.columns.length === 1 ? "" : "s"}${made.rowsAdded ? ` and ${made.rowsAdded} first row${made.rowsAdded === 1 ? "" : "s"}` : ""}`;
      // A table the build does not declare: where its columns came from is said.
      const from = p.declared.fromSteps;
      const read = from ? ` Its columns were read from ${from.length === 1 ? "the step" : "the steps"} ${quote(from)} of this build.` : "";
      out.notes.push(`${planNote(p)} The office made "${table.name}" in your n8n with ${what}.${read}`);
      addEvent(db, jobId, "kai", "tables", `Made the data table "${table.name}" in n8n (${what}).`);
      if (made.rowsProblem) {
        out.problems.push(
          `The data table "${table.name}" was made, but its first ${rows.length === 1 ? "row" : "rows"} could not be written (${made.rowsProblem.replace(/\.$/, "")}). ` +
            `In n8n: open the "Data tables" tab of your project, open "${table.name}", and add ${rows.length === 1 ? "this row" : "these rows"} by hand: ${rowsAsText(rows)}.` +
            (JSON.stringify(rows).includes(GENERATED_SECRET_STANDIN) ? SECRET_HINT : ""),
        );
      }
    } catch (err) {
      out.problems.push(`The data table "${p.name}" could not be made (${short(err)}). In n8n: open the "Data tables" tab of your project and make it by hand with the columns ${quote(p.declared.columns.map((c) => c.name))}, then press "Check again".`);
    }
  }
  return out;
}

// ---------- the job's own test tables ----------

/** A workflow as n8n lists it: enough to see whether it is switched on and which data tables its steps point at. */
interface ListedWorkflow {
  id: string;
  name: string;
  active?: boolean;
  activeVersionId?: string | null;
  isArchived?: boolean;
  nodes?: Array<Record<string, unknown>>;
}

/**
 * What keeping a job's test tables needs from the n8n client: making a table (as above), emptying one of the
 * office's own, and the reads that say what else uses a table.
 */
export interface TestTableKeeper extends TableMaker {
  emptyTestTable(id: string, name: string, rows?: Array<Record<string, unknown>>): Promise<{ removed: number; rowsAdded: number; rowsProblem: string | null }>;
  listWorkflows(q: { limit?: number; cursor?: string }): Promise<{ data: ListedWorkflow[]; nextCursor?: string | null }>;
  getWorkflow(id: string): Promise<unknown>;
}

export interface TestTables {
  /** One per declared table that has a test table: what the Data Table steps of a test copy are pointed at. */
  twins: TestTableTwin[];
  /** What was done, in words for the owner. */
  notes: string[];
  /** What could not be done. The steps that use such a table stay switched off in the copy. */
  problems: string[];
}

/** A test table a test may not touch: something else uses it (`taken`), or that could not be checked. */
export interface TableStop {
  id: string;
  name: string;
  why: string;
  /** True: it is in use, and marked so for good. False: n8n could not be asked, so the office left it alone this time. */
  taken: boolean;
}

/** Why a test may not touch its tables, and what to do: a table in use needs a fresh copy; one that could not be checked, another try. */
export function tableStopText(stops: TableStop[], whenTaken: string): string {
  return `${stops.map((s) => s.why).join(" ")} ${stops.some((s) => s.taken) ? whenTaken : "Try again in a minute."}`;
}

/** One workflow as the office's own look at n8n found it. */
interface WorkflowSeen {
  id: string;
  name: string;
  live: boolean;
  archived: boolean;
  /** Its Data Table steps: the table each is fixed to, and whether the step is switched off. */
  points: Array<{ id: string; name: string; off: boolean }>;
}
/** One look at every workflow, shared by the checks of one go. */
export interface WorkflowLook {
  all?: Promise<WorkflowSeen[]>;
}

const seenAs = (wf: ListedWorkflow): WorkflowSeen => ({
  id: String(wf.id),
  name: String(wf.name ?? wf.id),
  live: isLive(wf),
  archived: wf.isArchived === true,
  points: (Array.isArray(wf.nodes) ? wf.nodes : [])
    .filter((n) => String(n.type ?? "").startsWith(DATA_TABLE))
    .map((n) => ({ ...tableChoice(n.parameters as Record<string, unknown> | undefined), off: n.disabled === true })),
});

async function everyWorkflow(client: TestTableKeeper): Promise<WorkflowSeen[]> {
  const out: WorkflowSeen[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 30; page++) {
    const res = await client.listWorkflows({ limit: 100, cursor });
    for (const wf of res.data ?? []) out.push(seenAs(wf));
    if (!res.nextCursor) return out;
    cursor = res.nextCursor;
  }
  throw new Error("your n8n has more workflows than the office reads in one go");
}

const TEST_COPY_NAME = "[TEST]";
const takenWhy = (name: string, by: string[]) =>
  `The data table "${name}" was made for this job's tests, but it is now used by ${by.join(", ")}. It may hold real data, so it is no longer a test table: the office will not empty it or test with it again.`;

/**
 * Before a test may touch them: is each of these test tables still the
 * office's alone? One answer per table that is NOT; an empty list means all
 * of them are free. Read-only in n8n, and never throws.
 *
 * A test table is the office's to empty only while nothing uses it but the
 * job's own test copy, and only while that copy is switched off. The owner
 * turned a [TEST] copy into a live app once (2026-11-16): the moment a copy
 * is switched on, its tables hold real data. So a table counts as in use when
 * n8n itself names a user of it, or the office's own look at every workflow
 * finds a step that points at it, other than:
 * - the job's own test copy on record, while it is switched off and still
 *   named "[TEST] ...";
 * - a switched-off workflow named "[TEST] ..." whose steps on this table are
 *   all switched off (it cannot read or write the table: a copy Hana made).
 * A table found in use is marked on the job's list for good (`inUse`): it is
 * never emptied or tested with again, also when that use ends, because the
 * rows it holds by then are not the office's.
 */
export async function testTablesTaken(
  db: DB,
  jobId: string,
  client: TestTableKeeper,
  tables: Array<{ id: string; name: string }>,
  now: Date = new Date(),
  look: WorkflowLook = {},
): Promise<TableStop[]> {
  const out: TableStop[] = [];
  if (tables.length === 0) return out;
  const before = getFlow(db, jobId);
  const ownCopy = before.testRun?.workflowId ?? null;
  const open: Array<{ id: string; name: string }> = [];
  for (const t of tables) {
    // Once in use, always: n8n is not even asked.
    const known = (before.testTables ?? []).find((x) => x.id === t.id)?.inUse;
    if (known) out.push({ id: t.id, name: t.name, why: takenWhy(t.name, known.by), taken: true });
    else open.push(t);
  }
  if (open.length === 0) return out;
  const unsure = (t: { id: string; name: string }, err: unknown): TableStop => ({
    id: t.id, name: t.name, taken: false,
    why: `The office could not check what else uses the test table "${t.name}" (${short(err)}), so it left the table alone.`,
  });

  let seen: WorkflowSeen[];
  try {
    seen = await (look.all ??= everyWorkflow(client));
  } catch (err) {
    look.all = undefined;
    return [...out, ...open.map((t) => unsure(t, err))];
  }

  const found = new Map<string, string[]>();
  for (const t of open) {
    let named: N8nTableUsers;
    try {
      named = await client.dataTableUsers(t.id);
    } catch (err) {
      out.push(unsure(t, err));
      continue;
    }
    const stepsOn = (w: WorkflowSeen) => w.points.filter((c) => (c.id ? c.id === t.id : c.name !== "" && same(c.name, t.name)));
    const ids = new Set<string>([...named.users.map((u) => u.id).filter(Boolean), ...seen.filter((w) => stepsOn(w).length > 0).map((w) => w.id)]);
    const by: string[] = [];
    let failed: unknown = null;
    for (const id of ids) {
      let w = seen.find((x) => x.id === id);
      if (!w) {
        // n8n names it, the list of workflows does not have it. Something that is not a workflow is a user. A workflow
        // is asked for by its ID: one that was deleted is not a user, one that is there is judged like the others.
        const user = named.users.find((u) => u.id === id)!;
        if (!/workflow/i.test(user.type)) {
          by.push(`"${user.name || id}" (${user.type || "not a workflow"})`);
          continue;
        }
        try {
          w = seenAs({ ...((await client.getWorkflow(id)) as ListedWorkflow), id });
        } catch (err) {
          if ((err as { status?: number }).status !== 404) failed = err;
          continue;
        }
      }
      const steps = stepsOn(w);
      const testCopy = !w.live && w.name.startsWith(TEST_COPY_NAME);
      if (testCopy && id === ownCopy) continue;
      if (testCopy && steps.length > 0 && steps.every((s) => s.off)) continue;
      by.push(`"${w.name}" (${w.live ? "switched on" : w.archived ? "archived" : "switched off"})`);
    }
    for (const u of named.users) if (!u.id) by.push(`"${u.name || "something n8n does not name"}"`);
    if (named.hidden > 0) by.push(`${named.hidden} more that this API key may not see`);
    if (failed !== null && by.length === 0) {
      out.push(unsure(t, failed));
      continue;
    }
    if (by.length) {
      found.set(t.id, by);
      out.push({ id: t.id, name: t.name, why: takenWhy(t.name, by), taken: true });
    }
  }

  if (found.size) {
    // Marked for good, so the table is never the office's again.
    const flow = getFlow(db, jobId);
    for (const e of flow.testTables ?? []) {
      const by = found.get(e.id);
      if (by && !e.inUse) e.inUse = { at: now.toISOString(), by };
    }
    setFlow(db, jobId, flow);
    for (const [id, by] of found) addEvent(db, jobId, "rosa", "tables", `The test table ${id} is in use (${by.join(", ")}): the office no longer empties it or tests with it.`);
  }
  return out;
}

/**
 * The job's test tables, one for each table its newest build declares: found
 * on the job's own list, or made now. Never throws: without a test table the
 * steps that use the table are switched off in the copy, with the reason.
 *
 * A table is only ever taken from the job's own list (same ID, still under
 * its "[TEST] ..." name, with every declared column, and used by nothing but
 * the job's own switched-off test copy). Anything else is made new, under a
 * name no table in n8n has: a table that merely has the right name is never
 * used, whoever made it.
 */
export async function prepareTestTables(db: DB, jobId: string, client: TestTableKeeper, now: Date = new Date()): Promise<TestTables> {
  const out: TestTables = { twins: [], notes: [], problems: [] };
  const build = loadJobFiles(db, jobId).build;
  // One rule for every job (the owner's yes of 2026-12-08): also a table only the build's own steps describe gets a test table.
  const declared: DeclaredTable[] = buildTables(db, jobId, build).tables;
  if (!build || declared.length === 0) return out;

  let inN8n: N8nDataTable[];
  try {
    inN8n = await client.listDataTables();
  } catch (err) {
    out.problems.push(`The data tables in your n8n could not be read (${short(err)}), so no test table was made or found: the Data Table steps are switched off in this copy.`);
    return out;
  }
  const at = now.toISOString();
  const secret = jobSecret(db, jobId, build);
  const tag = jobId.slice(0, 4);

  // A test table n8n no longer has was deleted by the owner. It is marked, never taken off the list.
  {
    const flow = getFlow(db, jobId);
    const have = new Set(inN8n.map((t) => t.id));
    let changed = false;
    for (const t of flow.testTables ?? []) {
      if (!t.gone && !have.has(t.id) && inN8n.length < 1000) {
        t.gone = at;
        changed = true;
      } else if (t.gone && have.has(t.id)) {
        delete t.gone;
        changed = true;
      }
    }
    if (changed) setFlow(db, jobId, flow);
  }

  const look: WorkflowLook = {};
  /** The job's own test table for a declared one: on its list, not in use, still in n8n under that name, with every declared column. */
  const ownFor = (d: DeclaredTable): TestTableEntry | undefined =>
    [...(getFlow(db, jobId).testTables ?? [])].reverse().find((t) => {
      if (t.gone || t.inUse || !same(t.of, d.name) || !t.name.startsWith(TEST_TABLE_PREFIX)) return false;
      const table = inN8n.find((x) => x.id === t.id);
      return !!table && table.name === t.name && missingColumns(d, table).length === 0;
    });

  for (const d of declared) {
    const real = (getFlow(db, jobId).tables ?? []).find((r) => same(r.declared, d.name)) ?? null;
    const names = [d.name, ...(real && !same(real.name, d.name) ? [real.name] : [])];
    const twin = (t: { id: string; name: string }): TestTableTwin => ({ id: t.id, name: t.name, realId: real?.id ?? null, names });

    // Its own test table, as long as nothing else has started to use it. One that is in use is marked and passed over.
    let own: TestTableEntry | undefined;
    let unsure: TableStop | undefined;
    for (let tries = 0; tries < 8 && (own = ownFor(d)); tries++) {
      const [stop] = await testTablesTaken(db, jobId, client, [own], now, look);
      if (!stop) break;
      own = undefined;
      if (!stop.taken) {
        unsure = stop;
        break;
      }
      out.notes.push(`${stop.why} This job gets a new test table.`);
    }
    if (own) {
      out.twins.push(twin(own));
      continue;
    }
    if (unsure) {
      out.problems.push(`${unsure.why} The steps that use that table are switched off in this copy.`);
      continue;
    }

    const name = namesFor(`${TEST_TABLE_PREFIX}${d.name}`, tag).find((n) => !inN8n.some((t) => same(t.name, n)));
    if (!name) {
      out.problems.push(`No test table was made for "${d.name}": every name the office would give it is taken in your n8n. The steps that use that table are switched off in this copy. In n8n: open the "Data tables" tab of your project and remove the "[TEST] ..." tables you no longer need.`);
      continue;
    }
    try {
      const made = await client.createDataTable({ name, columns: d.columns.map((c) => ({ name: c.name, type: c.type })), rows: withSecret(d.firstRows ?? [], secret) });
      const table = { id: made.table.id, name: made.table.name || name };
      // Saved at once, so the list never misses a table that exists in n8n.
      const fresh = getFlow(db, jobId);
      fresh.testTables = [...(fresh.testTables ?? []), { id: table.id, name: table.name, of: d.name, at }];
      setFlow(db, jobId, fresh);
      inN8n.push({ id: table.id, name: table.name, columns: d.columns.map((c) => ({ name: c.name, type: c.type })) });
      out.twins.push(twin(table));
      const what = `${d.columns.length} column${d.columns.length === 1 ? "" : "s"}${made.rowsAdded ? ` and ${made.rowsAdded} first row${made.rowsAdded === 1 ? "" : "s"}` : ""}`;
      out.notes.push(`The office made the test table "${table.name}" in your n8n (${what}). In this job's test copies the Data Table steps use it instead of "${real?.name ?? d.name}", so a test never touches a real table.`);
      addEvent(db, jobId, "rosa", "tables", `Made the test table "${table.name}" in n8n (${what}).`);
      if (made.rowsProblem) {
        out.problems.push(`The test table "${table.name}" was made, but its first ${(d.firstRows ?? []).length === 1 ? "row" : "rows"} could not be written (${made.rowsProblem.replace(/\.$/, "")}). A test that reads ${(d.firstRows ?? []).length === 1 ? "it" : "them"} may fail.`);
      }
    } catch (err) {
      out.problems.push(`The test table for "${d.name}" could not be made (${short(err)}). The steps that use that table are switched off in this copy.`);
    }
  }
  return out;
}

/**
 * At the start of a pass through the tests: every test table the copy uses
 * is emptied and given its first rows again, so no test builds on what an
 * earlier pass left behind. Only a table on the job's own list of test
 * tables, under the name on that list, is ever named to the n8n client (which
 * reads it first and refuses anything else). Never throws, and never deletes
 * a table.
 *
 * All or nothing: every table is first asked about (`testTablesTaken`). If
 * one of them is in use by anything but the job's own switched-off test copy,
 * or that could not be checked, NOTHING is emptied and `stops` says why: the
 * caller must not run the test.
 */
export async function resetTestTables(
  db: DB,
  jobId: string,
  client: TestTableKeeper,
  twins: Array<{ id: string; name: string }>,
  now: Date = new Date(),
): Promise<{ emptied: string[]; problems: string[]; stops: TableStop[] }> {
  const out = { emptied: [] as string[], problems: [] as string[], stops: [] as TableStop[] };
  if (twins.length === 0) return out;
  const build = loadJobFiles(db, jobId).build;
  const list = getFlow(db, jobId).testTables ?? [];
  const secret = build ? jobSecret(db, jobId, build) : null;
  const mine: TestTableEntry[] = [];
  for (const t of twins) {
    const entry = list.find((x) => x.id === t.id && x.name === t.name && !x.gone);
    if (!entry || !entry.name.startsWith(TEST_TABLE_PREFIX)) {
      out.problems.push(`The table "${t.name}" is not on this job's list of test tables, so the office did not empty it.`);
      continue;
    }
    mine.push(entry);
  }
  out.stops = await testTablesTaken(db, jobId, client, mine, now);
  if (out.stops.length) return out;
  for (const entry of mine) {
    const rows = (build?.dataTables ?? []).find((d) => same(d.name, entry.of))?.firstRows ?? [];
    try {
      const done = await client.emptyTestTable(entry.id, entry.name, withSecret(rows, secret));
      out.emptied.push(entry.name);
      if (done.rowsProblem) out.problems.push(`The test table "${entry.name}" was emptied, but its first ${rows.length === 1 ? "row" : "rows"} could not be written again (${done.rowsProblem.replace(/\.$/, "")}). A test that reads ${rows.length === 1 ? "it" : "them"} may fail.`);
    } catch (err) {
      out.problems.push(`The test table "${entry.name}" could not be emptied before the tests (${short(err)}), so it may still hold rows of earlier tests.`);
    }
  }
  return out;
}
