import type { N8nDataTable, N8nTableUsers } from "../n8n-client";
import type { OwnLists } from "./check";

/**
 * n8n's own data tables, for Kai's check (the owner's request of 2026-12-08).
 *
 * A Data Table step takes no login: n8n keeps the tables itself. n8n's lookup
 * tool reads a list only through a login, so the table and the columns of
 * such a step could never be looked up, and every table chooser reached n8n
 * empty. This file reads them through n8n's public API instead.
 *
 * It is the ONE place in Kai's check that knows a kind of step by name. The
 * check itself names no app: it reads n8n's definition of each step and asks
 * for the lists the definition names. A list n8n keeps itself has no login to
 * be read through, and n8n has no general way to ask for one, so the two
 * lists of this one step ("tableSearch", "getDataTableColumns", the names its
 * own definition uses) are answered here. Do not add other apps to this file:
 * an app with a login is read through that login, by the check.
 *
 * Read-only: a table's name, its columns and what uses it. Never a row. What
 * a job's tables should be is worked out here (`planTables`, pure); making
 * one is lib/handover/setup.ts, on the owner's click.
 *
 * The owner's rules, kept by `planTables`:
 * - A table the job needs that does not exist is made, with exactly the
 *   declared columns.
 * - A table that any other workflow uses is never used for a job: a new one
 *   is made for the job, under a name of its own.
 * - A table is never changed: where an existing one lacks a column, a new
 *   one is made (or, for the job's own table, the owner is told).
 */

export const DATA_TABLE = "n8n-nodes-base.dataTable";

/** The columns n8n gives every data table itself: its definition of the step uses them as defaults and returns them with every row. */
export const SYSTEM_COLUMNS = ["id", "createdAt", "updatedAt"];

/** How the office names the tables of its own test copies. No build may declare such a name. */
export const TEST_TABLE_PREFIX = "[TEST] ";

/** What this file needs from the n8n client (lib/n8n-client.ts): reads only. */
export interface TableSource {
  listDataTables(): Promise<N8nDataTable[]>;
  dataTableUsers(id: string): Promise<N8nTableUsers>;
  /**
   * Every workflow with its steps. Optional: with it the office also looks itself for steps that point at a table,
   * so a use that n8n's own answer misses (a table named by its name only) still counts.
   */
  listWorkflows?(q: { limit?: number; cursor?: string }): Promise<{ data: Array<{ id: string; name: string; nodes?: Array<Record<string, unknown>> }>; nextCursor?: string | null }>;
}

/** A table a build declares (lib/schemas/team.ts, `dataTables`). */
export interface DeclaredTable {
  name: string;
  columns: Array<{ name: string; type: string }>;
  firstRows?: Array<Record<string, unknown>>;
}

/** A table on a job's record: the one in n8n that stands for a table the build declares. `made`: the office made it for this job. */
export interface JobTable {
  id: string;
  /** Its name in n8n when it was put on the record. */
  name: string;
  /** The name the build declares it under. */
  declared: string;
  made: boolean;
  at: string;
}

/**
 * One entry of a job's list of the "[TEST]" tables the office made for its test copies (`flow.testTables`).
 * `gone`: n8n no longer has it (the owner deleted it). `inUse`: something other than the job's own switched-off
 * test copy was seen using it, so it may hold real data and is never the office's to empty or test with again.
 */
export interface TestTableEntry {
  id: string;
  name: string;
  of: string;
  at: string;
  gone?: string;
  inUse?: { at: string; by: string[] };
}
type WithTestTables = { testTables?: TestTableEntry[] };

/** The job's test tables that are still in n8n and still only the office's: the ones the owner may delete once the job is no longer tested. */
export function testTablesOf(flow: WithTestTables): string[] {
  return (flow.testTables ?? []).filter((t) => !t.gone && !t.inUse).map((t) => t.name);
}

/** Tables the office made for its tests that something else uses now, and what: shown to the owner with "do not delete". */
export function testTablesUsed(flow: WithTestTables): Array<{ name: string; by: string[] }> {
  return (flow.testTables ?? []).filter((t) => !t.gone && t.inUse).map((t) => ({ name: t.name, by: t.inUse!.by }));
}

/** The IDs of the job's test tables: the only tables a Data Table step of a test copy may use. */
export function testTableIds(flow: WithTestTables): string[] {
  return (flow.testTables ?? []).filter((t) => !t.gone && !t.inUse && t.name.startsWith(TEST_TABLE_PREFIX)).map((t) => t.id);
}

/** What the reader must know about the job a build belongs to. */
export interface TableJob {
  declared: DeclaredTable[];
  record: JobTable[];
  /** A short tag of the job, for the name of a table made for it when the plain name cannot be used. */
  tag: string;
  /** This job's own workflows in n8n: their use of a table is not "another workflow". */
  workflows: string[];
  /** Tables on the record of another job of the office, and that job's title: never used for this one. */
  elsewhere: Array<{ id: string; job: string }>;
}

/** What is to happen with one declared table. */
export type TablePlan =
  /** It exists and may be used. `missing`: declared columns it lacks (only for the job's own table, which is never replaced). */
  | { declared: DeclaredTable; do: "use"; table: N8nDataTable; onRecord: boolean; missing: string[] }
  /** It is made, under `name`. `instead`: the existing table of the plain name that cannot be used, and `users` who uses it. */
  | { declared: DeclaredTable; do: "create"; name: string; why: "missing" | "taken" | "columns" | "unclear"; instead: string | null; users: string[] }
  /** Nothing can be decided now. `retry`: trying again later can help (n8n did not answer). */
  | { declared: DeclaredTable; do: "blocked"; why: string; retry: boolean };

type Chooser = { __rl?: unknown; mode?: unknown; value?: unknown; cachedResultName?: unknown };
type Entry = { name: string; value: string; later?: string; called?: string };

const lower = (s: string) => s.trim().toLowerCase();
const sameName = (a: string, b: string) => lower(a) === lower(b);

/** The one table with this name: the exact name first, then a name that differs only in capitals, when that is one table. */
export function tableNamed<T extends { name: string }>(tables: T[], name: string): T | null {
  const exact = tables.filter((t) => t.name === name);
  if (exact.length === 1) return exact[0];
  const close = tables.filter((t) => sameName(t.name, name));
  return exact.length === 0 && close.length === 1 ? close[0] : null;
}

/** What a step's table chooser says: the ID it holds, and the name it gives. A formula is neither. */
export function tableChoice(parameters: Record<string, unknown> | undefined): { id: string; name: string } {
  const rl = parameters?.dataTableId as Chooser | undefined;
  if (!rl || typeof rl !== "object" || rl.__rl !== true) return { id: "", name: "" };
  const value = typeof rl.value === "string" ? rl.value.trim() : "";
  const cached = typeof rl.cachedResultName === "string" ? rl.cachedResultName.trim() : "";
  if (value.startsWith("=")) return { id: "", name: "" };
  return String(rl.mode ?? "") === "name" ? { id: "", name: value || cached } : { id: value, name: cached };
}

/** The declared columns a real table lacks, by exact name. */
export function missingColumns(declared: DeclaredTable, table: { columns: Array<{ name: string }> }): string[] {
  return declared.columns.filter((c) => !table.columns.some((x) => x.name === c.name)).map((c) => c.name);
}

/** The names a table made for a job may get, in order: the plain name, then names of the job's own. */
export function namesFor(declared: string, tag: string): string[] {
  const own = `${declared} - job ${tag}`;
  return [declared, own, ...[2, 3, 4, 5].map((n) => `${own} (${n})`)];
}

/**
 * What is to happen with each declared table (pure). `tables`: every table in
 * n8n. `othersUsing`: the names of the OTHER workflows and jobs that use a
 * table (never this job's own), or null when that cannot be said.
 */
export async function planTables(
  job: Pick<TableJob, "declared" | "record" | "tag">,
  tables: N8nDataTable[],
  othersUsing: (table: N8nDataTable) => Promise<string[] | null>,
): Promise<TablePlan[]> {
  const plans: TablePlan[] = [];
  for (const declared of job.declared) {
    // The job's own table, as long as it is still in n8n: used whatever else is true, and never replaced.
    const rec = job.record.find((r) => sameName(r.declared, declared.name));
    const mine = rec ? tables.find((t) => t.id === rec.id) : undefined;
    if (mine) {
      plans.push({ declared, do: "use", table: mine, onRecord: true, missing: missingColumns(declared, mine) });
      continue;
    }
    let why: "missing" | "taken" | "columns" | "unclear" = "missing";
    let instead: string | null = null;
    let users: string[] = [];
    let plan: TablePlan | null = null;
    for (const [i, name] of namesFor(declared.name, job.tag).entries()) {
      const there = tables.filter((t) => sameName(t.name, name));
      if (there.length === 0) {
        plan = { declared, do: "create", name, why, instead, users };
        break;
      }
      // Several tables that differ from the name only in capitals: none of them is "the" table of that name.
      const table = tableNamed(there, name);
      if (!table) {
        if (i === 0) {
          instead = there[0].name;
          why = "unclear";
        }
        continue;
      }
      const others = await othersUsing(table);
      if (others === null) {
        plan = { declared, do: "blocked", retry: true, why: `n8n could not say whether another workflow uses the data table "${table.name}"` };
        break;
      }
      if (others.length === 0 && missingColumns(declared, table).length === 0) {
        plan = { declared, do: "use", table, onRecord: false, missing: [] };
        break;
      }
      if (i === 0) {
        instead = table.name;
        users = others;
        why = others.length > 0 ? "taken" : "columns";
      }
    }
    plans.push(plan ?? { declared, do: "blocked", retry: false, why: `your n8n already has several data tables named like "${declared.name}", and none of them can be used for this job` });
  }
  return plans;
}

/** One sentence for the owner about a table that is made, saying why when the plain name could not be used. */
export function planNote(p: Extract<TablePlan, { do: "create" }>): string {
  if (p.why === "taken") return `Your data table "${p.instead}" is used by ${p.users.map((u) => `"${u}"`).join(", ")}, and the office never points a job at a table another workflow uses, so this job gets its own table "${p.name}".`;
  if (p.why === "columns") return `Your data table "${p.instead}" does not have the columns this workflow needs, and the office never changes a table, so this job gets its own table "${p.name}".`;
  if (p.why === "unclear") return `Your n8n has more than one data table named like "${p.instead}", so this job gets its own table "${p.name}".`;
  return `The data table "${p.name}" does not exist in your n8n yet.`;
}

/** The same for a list entry: what the office will do, and why the plain name is not used. */
function laterText(p: Extract<TablePlan, { do: "create" }>): string {
  const why =
    p.why === "taken" ? ` (your table "${p.instead}" is used by ${p.users.map((u) => `"${u}"`).join(", ")}, and a job never shares a table by itself)`
    : p.why === "columns" ? ` (your table "${p.instead}" does not have the columns this workflow needs, and the office never changes a table)`
    : p.why === "unclear" ? ` (your n8n has more than one table named like "${p.instead}")`
    : "";
  return `the office makes the data table "${p.name}"${p.why === "missing" ? "" : " for this job"} when the workflow is saved to n8n${why}`;
}

/** What Kai is told he can do about a table that is not there, or that another workflow uses. */
const MAKES =
  'If the workflow needs a data table that does not exist yet, or one that another workflow uses, declare it under "dataTables" (its exact name, every column with its exact name and type, and any first rows): ' +
  "the office makes it in the owner's n8n when the workflow is saved there. In the step, name it and leave the value empty.";

/** The same for a column that is not there. */
const MAKES_PART =
  'If the workflow needs a column that is not there: for a table declared under "dataTables" that the office still has to make, add the column there (exact name and type). ' +
  'The office never changes a table that already exists: for one of those, keep the column and say so under "uncertain" (the owner must add it in n8n).';

/**
 * The reader of n8n's data tables for one check. One read of the tables
 * serves the whole check. With `job`, the tables the build declares are
 * answered as they will be: the job's own table, a free one of that name, or
 * one the office makes when the workflow is saved.
 */
export function tableReader(source: TableSource, job?: TableJob) {
  let tables: Promise<N8nDataTable[]> | null = null;
  const all = () => (tables ??= source.listDataTables());
  const users = new Map<string, Promise<N8nTableUsers>>();

  /** The office's own look: which workflow has a step that points at which table. */
  let scan: Promise<Array<{ id: string; name: string; points: Array<{ id: string; name: string }> }>> | null = null;
  const scanned = () =>
    (scan ??= (async () => {
      if (!source.listWorkflows) return [];
      const out: Array<{ id: string; name: string; points: Array<{ id: string; name: string }> }> = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const res = await source.listWorkflows({ limit: 100, cursor });
        for (const wf of res.data ?? []) {
          const points = (wf.nodes ?? [])
            .filter((n) => String(n.type ?? "").startsWith(DATA_TABLE))
            .map((n) => tableChoice(n.parameters as Record<string, unknown> | undefined))
            .filter((c) => c.id || c.name);
          if (points.length) out.push({ id: String(wf.id), name: String(wf.name ?? wf.id), points });
        }
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return out;
    })());

  /** Everything that uses a table: n8n's own answer, the office's own look, and the other jobs of the office. */
  async function usersOf(id: string): Promise<Array<{ id: string; name: string }>> {
    let p = users.get(id);
    if (!p) users.set(id, (p = source.dataTableUsers(id)));
    const r = await p;
    const out = r.users.map((u) => ({ id: u.id, name: u.name || u.id }));
    const table = (await all()).find((t) => t.id === id);
    for (const wf of await scanned()) {
      if (out.some((u) => u.id === wf.id)) continue;
      if (wf.points.some((c) => (c.id ? c.id === id : table !== undefined && sameName(c.name, table.name)))) out.push({ id: wf.id, name: wf.name });
    }
    if (r.hidden > 0) out.push({ id: "", name: `${r.hidden} more that this API key may not see` });
    for (const e of job?.elsewhere ?? []) if (e.id === id) out.push({ id: "", name: `${e.job} (another job in the office)` });
    return out;
  }

  /** The OTHER users of a table (never this job's own workflows). Null: it cannot be said. */
  const othersUsing = async (table: N8nDataTable): Promise<string[] | null> => {
    try {
      return [...new Set((await usersOf(table.id)).filter((u) => !(job?.workflows ?? []).includes(u.id)).map((u) => u.name))];
    } catch {
      return null;
    }
  };

  let planned: Promise<TablePlan[]> | null = null;
  const plan = () => (planned ??= (async () => (job && job.declared.length ? planTables(job, await all(), othersUsing) : []))());

  const withSystem = (columns: Array<{ name: string }>): Entry[] => [
    ...columns.map((c) => ({ name: c.name, value: c.name })),
    // Rows can be found and sorted by these, but n8n fills them in itself: a step never writes them.
    ...SYSTEM_COLUMNS.map((name) => ({ name: `${name} (n8n fills this in itself: never write it)`, value: name })),
  ];

  const lists: OwnLists = {
    ...(job ? { makes: MAKES, makesPart: MAKES_PART } : {}),

    async list(q) {
      if (q.nodeType !== DATA_TABLE) return null;
      if (q.methodName === "tableSearch") {
        const real = await all();
        const out: Entry[] = [];
        const stands = new Set<string>();
        for (const p of await plan()) {
          if (p.do === "blocked") continue; // the real table of that name stays in the list, and the check says what is open
          stands.add(lower(p.declared.name));
          if (p.do === "use") out.push({ name: p.declared.name, value: p.table.id, ...(p.table.name !== p.declared.name ? { called: p.table.name } : {}) });
          else out.push({ name: p.declared.name, value: "", later: laterText(p) });
        }
        // A declared name stands for the table the plan gives it: a table of the same name that cannot be used is not offered.
        for (const t of real) if (!stands.has(lower(t.name))) out.push({ name: t.name, value: t.id });
        return out;
      }
      if (q.methodName === "getDataTableColumns") {
        const chosen = tableChoice(q.currentNodeParameters);
        const real = await all();
        const byId = chosen.id ? real.find((t) => t.id === chosen.id) : undefined;
        if (byId) return withSystem(byId.columns);
        if (chosen.name) {
          const p = (await plan()).find((x) => sameName(x.declared.name, chosen.name));
          if (p?.do === "use") return withSystem(p.table.columns);
          // Not made yet: it will have exactly the declared columns.
          if (p?.do === "create") return withSystem(p.declared.columns);
          const byName = tableNamed(real, chosen.name);
          if (byName) return withSystem(byName.columns);
        }
        throw new Error(chosen.id || chosen.name ? "the data table it names was not found in your n8n" : "the data table is not chosen yet");
      }
      return null; // a list n8n shows only inside its editor
    },

    async usedBy(q) {
      if (q.nodeType !== DATA_TABLE || q.methodName !== "tableSearch" || !q.value) return null;
      return usersOf(q.value);
    },
  };

  return {
    lists,
    /** Every table in n8n. */
    tables: all,
    /** What is to happen with each declared table. */
    plan,
    /**
     * The tables a new build may use: the job's own, and those no workflow and no other job uses. Names and columns
     * only. The office's own test tables are left out. Null: n8n could not be asked.
     */
    async usable(): Promise<N8nDataTable[] | null> {
      try {
        const out: N8nDataTable[] = [];
        for (const t of await all()) {
          if (t.name.startsWith(TEST_TABLE_PREFIX.trim())) continue;
          const mine = (job?.record ?? []).some((r) => r.id === t.id);
          if (mine || (await othersUsing(t))?.length === 0) out.push(t);
        }
        return out;
      } catch {
        return null;
      }
    },
  };
}

export type TableReader = ReturnType<typeof tableReader>;

/** The lists of a Data Table step, read from n8n's public API. */
export function tableLists(source: TableSource, job?: TableJob): OwnLists {
  return tableReader(source, job).lists;
}
