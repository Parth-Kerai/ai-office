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
 *
 * A table the build does not declare (the owner's request of 2026-12-08, for
 * all jobs, old and new: a build made before Kai declared tables named a
 * table in five steps, listed its columns in one of them, and the office
 * told the owner to make it by hand). `tablesFromSteps` reads such a table
 * from the build's own Data Table steps, and it then counts like a declared
 * one. Only when every column has a name and a kind: nothing is guessed, and
 * a table the steps do not fully describe stays the owner's, with the reason.
 */

export const DATA_TABLE = "n8n-nodes-base.dataTable";

/** The columns n8n gives every data table itself: its definition of the step uses them as defaults and returns them with every row. */
export const SYSTEM_COLUMNS = ["id", "createdAt", "updatedAt"];

/** How the office names the tables of its own test copies. No build may declare such a name. */
export const TEST_TABLE_PREFIX = "[TEST] ";

/** The kinds of column a data table can have, as n8n's own API description names them (knowledge/n8n-openapi.yml: the request that makes a table). */
export const COLUMN_TYPES = ["string", "number", "boolean", "date"];

/** What n8n accepts as a column's name (the same description), and the longest table name a build may use (lib/schemas/team.ts). */
const COLUMN_NAME = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const MAX_COLUMN_NAME = 63;
const MAX_TABLE_NAME = 100;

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

/** A table a build declares (lib/schemas/team.ts, `dataTables`), or one the office read from the build's own steps. */
export interface DeclaredTable {
  name: string;
  columns: Array<{ name: string; type: string }>;
  firstRows?: Array<Record<string, unknown>>;
  /** Set when the build does not declare the table and the office read it from the build's own Data Table steps: those steps. */
  fromSteps?: string[];
}

/** A table the build's steps name that the office cannot make by itself: the build does not fully say what it is. */
export interface OpenTable {
  name: string;
  /** The steps that name it. */
  steps: string[];
  /** The columns those steps name, as far as they do. */
  columns: string[];
  /** What the build does not say, in words for the owner (no full stop). */
  why: string;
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
  /** The tables the build declares, and the ones only its steps describe (`tablesOf`). */
  declared: DeclaredTable[];
  /** Tables the build's steps name that the office cannot make by itself, and why. */
  open?: OpenTable[];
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
  /**
   * It is made, under `name`. `instead`: the existing table of the plain name that cannot be used, `users` who uses
   * it, and `lacks` the columns it does not have (so the owner can add them by hand instead, if that table is the one meant).
   */
  | { declared: DeclaredTable; do: "create"; name: string; why: "missing" | "taken" | "columns" | "unclear"; instead: string | null; users: string[]; lacks?: string[] }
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

// ---------- a table the build does not declare ----------

/**
 * The kind of column a step's own column list means. Null: not a kind a data table has.
 *
 * A step that writes rows carries the table's columns with n8n's own word for the kind of each, with one
 * difference: a "date" column is called "dateTime" there (n8n's source, read on 2026-12-08,
 * packages/nodes-base/nodes/DataTable/common/methods.ts: `field.type === 'date' ? 'dateTime' : field.type`).
 */
export function columnKind(word: unknown): string | null {
  if (word === "dateTime") return "date";
  return typeof word === "string" && COLUMN_TYPES.includes(word) ? word : null;
}

/** A step of a build, as far as this file reads it. */
interface StepOfBuild {
  name: string;
  type: string;
  parameters?: Record<string, unknown> | null;
}

/** A build, as far as this file reads it. */
export interface BuildOfSteps {
  dataTables?: DeclaredTable[] | null;
  workflow: { nodes: StepOfBuild[] };
  errorWorkflow?: { nodes: StepOfBuild[] } | null;
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const quoted = (names: string[]) => names.map((n) => `"${n}"`).join(", ");

/**
 * What one Data Table step says about the columns of its table. The settings are the ones n8n's own definition of
 * the step has (knowledge/node-types/fetched, every operation on rows): the column list of a step that writes
 * ("columns": each column with its kind under "schema", the ones it writes under "value"), the column of each
 * condition ("filters.conditions[].keyName") and the column rows are sorted by ("orderByColumn", with "orderBy").
 */
function saidByStep(parameters: Record<string, unknown> | null | undefined) {
  const p = parameters ?? {};
  /** Columns that come with a kind, in the step's own order. */
  const kinds: Array<{ name: string; word: unknown }> = [];
  /** Columns the step writes, and columns it only finds or sorts rows by. */
  const written: string[] = [];
  const asked: string[] = [];
  let formula = false;
  const named = (into: string[]) => (v: unknown) => {
    const name = typeof v === "string" ? v.trim() : "";
    if (name.startsWith("=")) formula = true;
    else if (name) into.push(name);
  };
  let automatic = false;
  const mapper = isPlain(p.columns) ? p.columns : null;
  if (mapper) {
    const schema = Array.isArray(mapper.schema) ? mapper.schema.filter(isPlain) : [];
    for (const field of schema) {
      const name = typeof field.id === "string" ? field.id.trim() : "";
      if (name) kinds.push({ name, word: field.type });
    }
    if (isPlain(mapper.value)) Object.keys(mapper.value).forEach(named(written));
    if (Array.isArray(mapper.matchingColumns)) mapper.matchingColumns.forEach(named(written));
    // "Map Automatically" without a column list: the columns are whatever the incoming data has when the workflow runs.
    automatic = String(mapper.mappingMode ?? "") === "autoMapInputData" && schema.length === 0;
  }
  if (isPlain(p.filters) && Array.isArray(p.filters.conditions)) for (const c of p.filters.conditions) if (isPlain(c)) named(asked)(c.keyName);
  if (p.orderBy === true) named(asked)(p.orderByColumn);
  return { kinds, written, asked, formula, automatic };
}

/** What `tablesFromSteps` is told besides the build. */
export interface StepsReading {
  /** Is this text a stand-in for a real value ("REPLACE_WITH_...")? A stand-in is not a table's name. */
  isStandIn?: (text: string) => boolean;
  /** The job's own tables: a step that holds the ID of one describes the table that one stands for. */
  record?: Array<{ id: string; declared: string }>;
}

/**
 * The data tables a build's own steps describe and the build does not declare (pure).
 *
 * A step describes the table it names: the name in its chooser, or, when it holds the ID of a table on the job's
 * own record, the name that table stands for. `tables`: the ones whose every column has a name and a kind, which
 * then count like declared tables. `open`: the ones the steps do not fully describe, with what is not said.
 * Nothing is guessed: a column whose kind no step gives is never given one here.
 */
export function tablesFromSteps(build: BuildOfSteps, o: StepsReading = {}): { tables: DeclaredTable[]; open: OpenTable[] } {
  const declared = build.dataTables ?? [];
  interface Seen {
    spellings: string[];
    steps: string[];
    kinds: Array<{ name: string; word: unknown }>;
    written: string[];
    asked: string[];
    automatic: string[];
    formula: string[];
  }
  const seen = new Map<string, Seen>();
  const steps = [
    ...build.workflow.nodes.map((node) => ({ label: node.name, node })),
    ...(build.errorWorkflow?.nodes ?? []).map((node) => ({ label: `${node.name} (error workflow)`, node })),
  ];
  for (const { label, node } of steps) {
    // Exactly the Data Table step: the one kind of step whose definition was read from the owner's n8n. A variant of
    // it (one handed to an AI step as a tool, say) is not read here: nobody looked up which settings it has.
    if (node.type !== DATA_TABLE) continue;
    const choice = tableChoice(node.parameters ?? undefined);
    const mine = choice.id ? (o.record ?? []).find((r) => r.id === choice.id) : undefined;
    const name = mine ? mine.declared : choice.name;
    if (!name || o.isStandIn?.(name)) continue;
    // A table the build declares is exactly what the build says it is.
    if (declared.some((d) => sameName(d.name, name))) continue;
    const g = seen.get(lower(name)) ?? { spellings: [], steps: [], kinds: [], written: [], asked: [], automatic: [], formula: [] };
    seen.set(lower(name), g);
    if (!g.spellings.includes(name)) g.spellings.push(name);
    g.steps.push(label);
    const said = saidByStep(node.parameters);
    g.kinds.push(...said.kinds);
    g.written.push(...said.written);
    g.asked.push(...said.asked);
    if (said.automatic) g.automatic.push(label);
    if (said.formula) g.formula.push(label);
  }

  const out = { tables: [] as DeclaredTable[], open: [] as OpenTable[] };
  for (const g of seen.values()) {
    const name = g.spellings[0];
    // In the order a writing step lists them (the ones with a kind first), then the ones rows are only found or sorted by.
    // n8n makes its own three itself.
    const columns = [...new Set([...g.kinds.map((c) => c.name), ...g.written, ...g.asked])].filter((c) => !SYSTEM_COLUMNS.includes(c));
    const open = (why: string) => void out.open.push({ name, steps: g.steps, columns, why });
    const the = (list: string[], one: string, many: string) => `${list.length === 1 ? one : many} ${quoted(list)}`;
    if (g.spellings.length > 1) {
      open(`the steps write its name in ${g.spellings.length} ways (${quoted(g.spellings)})`);
      continue;
    }
    if (/^\[test\]/i.test(name)) {
      open('its name starts with "[TEST]", which the office keeps for the tables of its own test copies');
      continue;
    }
    if (name.length > MAX_TABLE_NAME) {
      open(`its name is longer than the ${MAX_TABLE_NAME} letters the office allows for a table it makes`);
      continue;
    }
    if (g.automatic.length) {
      open(`${the(g.automatic, "the step", "the steps")} ${g.automatic.length === 1 ? "maps its" : "map their"} columns automatically, so the build does not list the columns of this table`);
      continue;
    }
    if (g.formula.length) {
      open(`${the(g.formula, "the step", "the steps")} ${g.formula.length === 1 ? "names" : "name"} a column with a formula, so the build does not list every column of this table`);
      continue;
    }
    if (columns.length === 0) {
      open("the build does not say which columns it has");
      continue;
    }
    const refused = columns.filter((c) => !COLUMN_NAME.test(c) || c.length > MAX_COLUMN_NAME);
    if (refused.length) {
      open(`n8n does not accept ${quoted(refused)} as ${refused.length === 1 ? "a column name" : "column names"} (a column name starts with a letter and has only letters, numbers and _, at most ${MAX_COLUMN_NAME})`);
      continue;
    }
    const likeOwn = columns.filter((c) => SYSTEM_COLUMNS.some((s) => lower(s) === lower(c)));
    if (likeOwn.length) {
      open(`${the(likeOwn, "the column", "the columns")} ${likeOwn.length === 1 ? "is" : "are"} written like a column n8n makes itself (${SYSTEM_COLUMNS.join(", ")}), but with other capitals`);
      continue;
    }
    const twice = columns.filter((c) => columns.some((x) => x !== c && lower(x) === lower(c)));
    if (twice.length) {
      open(`the steps write one column in more than one way (${quoted(twice)})`);
      continue;
    }
    const kindOf = new Map<string, { kinds: string[]; unknown: string[] }>();
    for (const c of columns) {
      const words = g.kinds.filter((k) => k.name === c).map((k) => k.word).filter((w): w is string => typeof w === "string" && w.trim() !== "");
      kindOf.set(c, { kinds: [...new Set(words.map(columnKind).filter((k): k is string => k !== null))], unknown: [...new Set(words.filter((w) => columnKind(w) === null))] });
    }
    const strange = columns.filter((c) => kindOf.get(c)!.unknown.length > 0);
    if (strange.length) {
      open(`the build gives ${the(strange, "the column", "the columns")} a kind a data table does not have (${quoted([...new Set(strange.flatMap((c) => kindOf.get(c)!.unknown))])})`);
      continue;
    }
    const clash = columns.find((c) => kindOf.get(c)!.kinds.length > 1);
    if (clash) {
      open(`the steps give the column "${clash}" more than one kind (${quoted(kindOf.get(clash)!.kinds)})`);
      continue;
    }
    const unsaid = columns.filter((c) => kindOf.get(c)!.kinds.length === 0);
    if (unsaid.length) {
      open(`the build does not say what kind of ${unsaid.length === 1 ? "column" : "columns"} ${quoted(unsaid)} ${unsaid.length === 1 ? "is" : "are"} (text, number, yes/no or date)`);
      continue;
    }
    out.tables.push({ name, columns: columns.map((c) => ({ name: c, type: kindOf.get(c)!.kinds[0] })), fromSteps: g.steps });
  }
  return out;
}

/**
 * The tables of a build as the office knows them: the ones the build declares, then the ones only its steps
 * describe. `open`: tables its steps name that the office cannot make by itself.
 */
export function tablesOf(build: BuildOfSteps | null | undefined, o: StepsReading = {}): { tables: DeclaredTable[]; open: OpenTable[] } {
  if (!build) return { tables: [], open: [] };
  const read = tablesFromSteps(build, o);
  return { tables: [...(build.dataTables ?? []), ...read.tables], open: read.open };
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
    let lacks: string[] = [];
    let plan: TablePlan | null = null;
    for (const [i, name] of namesFor(declared.name, job.tag).entries()) {
      const there = tables.filter((t) => sameName(t.name, name));
      if (there.length === 0) {
        plan = { declared, do: "create", name, why, instead, users, ...(lacks.length ? { lacks } : {}) };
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
        if (others.length === 0) lacks = missingColumns(declared, table);
      }
    }
    plans.push(plan ?? { declared, do: "blocked", retry: false, why: `your n8n already has several data tables named like "${declared.name}", and none of them can be used for this job` });
  }
  return plans;
}

/**
 * A data table the office would make for a job, as the owner is shown it before saying yes ("Create missing
 * tables", the owner's request of 2026-12-08): its exact name, every column with its kind, and why it is made.
 */
export interface TableOffer {
  /** The name it gets in n8n. */
  name: string;
  /** The name the build uses for it (the two differ when the plain name cannot be used). */
  declared: string;
  columns: Array<{ name: string; type: string }>;
  /** How many first rows the office writes into it (the rows themselves are never shown: one may hold the job's secret). */
  rows: number;
  /** No table of that name exists ("missing"), or the one that exists cannot be used for this job. */
  why: "missing" | "taken" | "columns" | "unclear";
  /** The existing table of the plain name that cannot be used. */
  instead: string | null;
  /** The workflows and jobs that use that table. */
  users: string[];
  /** The columns that table does not have. */
  lacks: string[];
  /** The steps its columns were read from. Empty: Kai declared the table. */
  fromSteps: string[];
}

/** The tables a plan makes, as offers (pure). A table that is used as it is, or that cannot be decided now, is not one. */
export function tableOffers(plans: TablePlan[]): TableOffer[] {
  return plans.flatMap((p) =>
    p.do === "create"
      ? [{
          name: p.name, declared: p.declared.name, columns: p.declared.columns.map((c) => ({ name: c.name, type: c.type })), rows: (p.declared.firstRows ?? []).length,
          why: p.why, instead: p.instead, users: p.users, lacks: p.lacks ?? [], fromSteps: p.declared.fromSteps ?? [],
        }]
      : [],
  );
}

/** What the owner said yes to, as a request names it: each table's exact name, its columns with their kinds, and the number of first rows. */
export interface ShownTable {
  name: string;
  columns: Array<{ name: string; type: string }>;
  rows: number;
}

/**
 * One text for a list of tables to make, the same for two lists exactly when they would make the same tables: the
 * same names (capitals included), the same columns with the same kinds in the same order, the same number of first
 * rows. The order of the tables does not matter. The server compares what the owner was shown with what it would
 * make now, and makes nothing when the two differ.
 */
export function offersKey(list: ShownTable[]): string {
  const one = (t: ShownTable) => JSON.stringify([t.name, t.columns.map((c) => [c.name, c.type]), t.rows]);
  return JSON.stringify(list.map(one).sort());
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
  // A table the build does not declare: said, so nobody wonders where its columns come from.
  const n = p.declared.columns.length;
  const read = p.declared.fromSteps ? ` with the ${n} ${n === 1 ? "column" : "columns"} its steps name` : "";
  return `the office makes the data table "${p.name}"${p.why === "missing" ? "" : " for this job"}${read} when the workflow is saved to n8n${why}`;
}

/** What the owner is told about a table the steps name that the office cannot make by itself: why, and how to make it by hand. */
export function openTableText(t: OpenTable): string {
  return (
    `The office does not make this table by itself, because ${t.why}. ` +
    `In n8n: open the "Data tables" tab of your project and make "${t.name}" by hand${t.columns.length ? ` with the columns ${quoted(t.columns)}` : ""}, then press "Check again".`
  );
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

    whyNotMade(q) {
      if (q.nodeType !== DATA_TABLE || q.methodName !== "tableSearch") return null;
      const open = (job?.open ?? []).find((t) => sameName(t.name, q.name));
      return open ? openTableText(open) : null;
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
