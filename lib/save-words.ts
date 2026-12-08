/**
 * Saving a job's workflow to n8n: the words and shapes both offices share
 * (the 2D cards in components/N8nPanels.tsx and their 3D twins in
 * components/studio/Work.tsx), so the two can never say different things.
 *
 * The owner's request of 2026-12-08: "After building, check every step: no
 * empty required setting, no placeholder, no REPLACE_WITH text. If anything is
 * blank, fix it before showing me the workflow." So "Push to my n8n" and
 * "Upload [TEST] copy" stop while something is still open, and the workflow
 * is saved as it is only from the owner's yes to a question.
 *
 * This file imports nothing: it decides what is said, never what is done.
 * The server makes its own decision (`stillOpen` in lib/handover/save.ts).
 */

/** What the pass before a save answers: the part of `SavePrep` (lib/handover/save.ts) the cards show. */
export interface PreparedView {
  checked: boolean;
  why: string | null;
  tables: { made: Array<{ name: string }>; notes: string[]; problems: string[] };
  changed: string[];
  open: string[];
}

/** A data table of the job in the owner's n8n, as the cards show it. */
export interface JobTableView {
  name: string;
  /** True: the office made it. False: it is the owner's own table, which nothing else uses. */
  made: boolean;
}

/**
 * A data table the office could make for the job, as the last check left it
 * (`TableOffer` in lib/handover/tables.ts). It is only what the card offers:
 * the server reads n8n again before it makes anything.
 */
export interface TableOfferView {
  /** The name it gets in n8n. */
  name: string;
  /** The name the workflow uses for it. */
  declared: string;
  columns: Array<{ name: string; type: string }>;
  /** How many first rows the office writes into it. */
  rows: number;
  /** No table of that name exists ("missing"), or the one that exists cannot be used for this job. */
  why: "missing" | "taken" | "columns" | "unclear";
  instead: string | null;
  users: string[];
  lacks: string[];
  /** The steps its columns were read from. Empty: Kai listed the table himself. */
  fromSteps: string[];
}

/** What the last check of every step left, as the job's state gives it. */
export interface CheckView {
  checkedAt?: string;
  live?: boolean;
  owner?: string[];
  later?: string[];
  make?: TableOfferView[];
}

const things = (n: number) => `${n} ${n === 1 ? "thing" : "things"}`;

/**
 * What a save request carries besides the job: the owner's two possible
 * "anyway"s. `untested`: push a build that has not passed its tests.
 * `unfilled`: save although that many things were still open (the number the
 * owner was shown; the server refuses when it finds more than that).
 */
export function saveFlags(untested: boolean, unfilled: number): { untested?: true; unfilled?: number } | undefined {
  if (!untested && unfilled <= 0) return undefined;
  return { ...(untested ? { untested: true as const } : {}), ...(unfilled > 0 ? { unfilled } : {}) };
}

/** The question before a workflow with open things is saved. Never asked when nothing is open. */
export function openQuestion(what: "push" | "copy", open: number): { title: string; body: string; yes: string } {
  const was = `At the last check ${open === 1 ? "1 thing was" : `${open} things were`} still open in this workflow. ${open === 1 ? "It is" : "They are"} listed on Kai's card under “Still open”.`;
  const again = "The office checks every step once more just before it saves, and fills in what it can.";
  return what === "push"
    ? {
        title: "Save a workflow that is not finished?",
        body: `${was}\n\n${again}\n\nSave it to your n8n even if ${open === 1 ? "that is" : "those are"} still open? It is created switched off, and a step that is not filled in will not work.`,
        yes: "Save anyway",
      }
    : {
        title: "Upload a [TEST] copy of a workflow that is not finished?",
        body: `${was}\n\n${again}\n\nUpload the [TEST] copy even if ${open === 1 ? "that is" : "those are"} still open? A step that is not filled in will fail in the test.`,
        yes: "Upload anyway",
      };
}

/** The heading over the list of what is still open. */
export function openHeading(open: number): string {
  return `Still open: ${things(open)} only you can do`;
}

/** One line under the heading: what happens with the list. */
export const OPEN_HINT = "Do each one, then press “Check again”: the office looks in your n8n and fills in what is there now.";

/** The short warning on a card that does not show the list itself. */
export function openWarning(open: number): string {
  return `⚠️ ${open === 1 ? "1 thing in this workflow is" : `${open} things in this workflow are`} still open: see “Still open” on Kai's card.`;
}

/** When the last check ran and what it left, in one line. Null: no check on record. */
export function checkedLine(check: CheckView | null | undefined, when: (iso: string) => string): string | null {
  if (!check?.checkedAt) return null;
  const how = check.live === false ? "Checked without your n8n (it could not be asked)" : "Checked against your n8n";
  const open = check.owner?.length ?? 0;
  return `${how} ${when(check.checkedAt)}: ${open === 0 ? "every value, login and name is filled in." : `${things(open)} still open.`}`;
}

/** The job's data tables in n8n, in one line. Null: it has none. */
export function tablesLine(tables: JobTableView[] | null | undefined): string | null {
  if (!tables || tables.length === 0) return null;
  const names = tables.map((t) => `“${t.name}”${t.made ? "" : " (your own table)"}`).join(", ");
  return `${tables.length === 1 ? "This job's data table" : "This job's data tables"} in your n8n: ${names}.`;
}

// ---------- "Create missing tables" ----------

/**
 * The button on Kai's card (the owner's request of 2026-12-08: "when a data
 * table is missing and its columns are known, "Check again" shows a "Create
 * missing tables" button. It only creates tables, never changes, renames or
 * deletes one. After creating, it runs "Check again" by itself and fills the
 * new table into every step that uses it.").
 */
export const MAKE_TABLES = "Create missing tables";
export const MAKING_TABLES = "Creating…";

/** A kind of column in plain words. A kind this file does not know is shown as it is. */
const KIND: Record<string, string> = { string: "text", number: "number", boolean: "yes/no", date: "date" };
export const kindWord = (type: string): string => KIND[type] ?? type;

const named = (names: string[]) => names.map((n) => `“${n}”`).join(", ");

/** One line beside the button: what it does. */
export function makeTablesHint(offers: TableOfferView[]): string {
  return `Makes ${offers.length === 1 ? `“${offers[0].name}”` : `these ${offers.length} data tables`} in your n8n now, then checks every step again by itself. It asks first, and it saves no workflow.`;
}

/**
 * What the request names: exactly what the owner is shown. Each table's
 * name, its columns with their kinds, and the number of first rows. The
 * server makes nothing when it would make anything else.
 */
export function shownTables(offers: TableOfferView[]): { tables: Array<{ name: string; columns: Array<{ name: string; type: string }>; rows: number }> } {
  return { tables: offers.map((o) => ({ name: o.name, columns: o.columns.map((c) => ({ name: c.name, type: c.type })), rows: o.rows })) };
}

/**
 * The question before any table is made: each table's exact name, every
 * column with its kind, where the columns come from, and why a table gets a
 * name of its own. Never asked when there is nothing to make.
 */
export function makeTablesQuestion(offers: TableOfferView[]): { title: string; body: string; yes: string } {
  const one = (o: TableOfferView) => {
    const lines = [
      `“${o.name}”${o.declared !== o.name ? ` (this job's own table; the workflow calls it “${o.declared}”)` : ""}, with ${o.columns.length === 1 ? "1 column" : `${o.columns.length} columns`}:`,
      o.columns.map((c) => `${c.name} (${kindWord(c.type)})`).join(", "),
    ];
    if (o.rows > 0) lines.push(`The office also writes ${o.rows === 1 ? "the first row" : `the ${o.rows} first rows`} the workflow needs in it.`);
    if (o.fromSteps.length) lines.push(`The columns were read from this workflow's own ${o.fromSteps.length === 1 ? "step" : "steps"} ${named(o.fromSteps)}.`);
    if (o.why === "taken") lines.push(`Why not “${o.instead}”: that table is used by ${named(o.users)}, and a job never shares a table by itself.`);
    if (o.why === "columns") {
      lines.push(
        `Why not “${o.instead}”: that table ${o.lacks.length ? `has no column ${named(o.lacks)}` : "does not have the columns this workflow needs"}, and the office never changes a table. ` +
          `If it is the table you mean, say no, add ${o.lacks.length === 1 ? "that column" : "those columns"} to it in n8n by hand (exact name, capitals included), and press “Check again”.`,
      );
    }
    if (o.why === "unclear") lines.push(`Why not “${o.instead}”: your n8n has more than one table named like that.`);
    return lines.join("\n");
  };
  const n = offers.length;
  return {
    title: `Create ${n === 1 ? "1 data table" : `${n} data tables`} in your n8n?`,
    body:
      `The office will make ${n === 1 ? "this data table" : `these ${n} data tables`} in your n8n:\n\n` +
      offers.map(one).join("\n\n") +
      "\n\nIt only makes new tables. It never changes, renames or deletes a table or a column, and it reads no row. " +
      `Then it checks every step again by itself and fills ${n === 1 ? "the new table" : "each new table"} into every step that uses it.\n\n` +
      "No workflow in n8n is changed. To get the filled-in workflow there, push it afterwards.",
    yes: n === 1 ? "Create the table" : "Create the tables",
  };
}

/** What the owner is told about the job's test tables, wherever they are listed. */
export const TEST_TABLES_HINT = "Tests use them instead of your real tables. The office never deletes a table: when you no longer test this job, delete them yourself in n8n (the “Data tables” tab of your project).";

/**
 * The job's own "[TEST]" data tables in the owner's n8n, in one line for a
 * card (the owner's rule of 2026-12-08: "keep a list of every [TEST] table
 * the office creates, and show it in the job's report so I can delete old
 * ones by hand. Never delete a table yourself."). Null: it has none.
 */
export function testTablesLine(names: string[] | null | undefined, used: TableInUse[] | null | undefined = null): string | null {
  const mine = names && names.length ? `${names.length === 1 ? "Test table" : "Test tables"} the office made in your n8n for this job: ${names.map((n) => `“${n}”`).join(", ")}. ${TEST_TABLES_HINT}` : null;
  const taken = used && used.length ? `${used.map(usedTableLine).join(" ")} ${USED_TABLES_HINT}` : null;
  return mine && taken ? `${mine} ${taken}` : (mine ?? taken);
}

/** A table the office made for its tests that something else uses now, and what uses it. */
export interface TableInUse {
  name: string;
  by: string[];
}
/**
 * What the owner is told about such a table. The owner turned a [TEST] copy into a live app once: from then on its
 * tables hold real data, so the office leaves them alone, and never says "delete it" about one.
 */
export const USED_TABLES_HINT = "The office made it for its tests, but it may hold real data now: the office no longer empties it or tests with it. Do not delete it while that workflow needs it.";
const usedTableLine = (t: TableInUse) => `“${t.name}” is now used by ${t.by.join(", ")}.`;

/**
 * What "Upload [TEST] copy" makes, said before the first copy exists (the
 * owner's request of 2026-12-08: the copy keeps the saved logins, and a step
 * is never switched off without the reason being written down).
 */
export function copyIntro(testSheetSet: boolean): string {
  return (
    "Uploads a safe copy named [TEST], never switched on. It keeps your saved logins. Every email goes to your own address, and Data Table steps use this job's own [TEST] tables, never a real one. " +
    "A step that could reach real people or change real data is switched off: the reason is written on the step and in a note at the top of the copy." +
    (testSheetSet ? " Google Sheets steps use your test sheet." : " Set TEST_SHEET_ID in .env to have the Google Sheets steps filled in for you.")
  );
}

/** The same as a section of a report (markdown lines). Empty when the job has none. */
export function testTablesMd(names: string[] | null | undefined, used: TableInUse[] | null | undefined = null): string[] {
  return [
    ...(names && names.length ? ["## [TEST] data tables of this job", ...names.map((n) => `- ${n}`), "", TEST_TABLES_HINT, ""] : []),
    ...(used && used.length ? ["## Data tables that are no longer test tables: do not delete", ...used.map((t) => `- ${t.name}: now used by ${t.by.join(", ")}`), "", USED_TABLES_HINT, ""] : []),
  ];
}

/** Reads `prepared` off a server answer, or off the error a refused save threw. Null when there is none. */
export function preparedOf(from: unknown): PreparedView | null {
  const p = (from as { prepared?: unknown } | null | undefined)?.prepared as Partial<PreparedView> | null | undefined;
  if (!p || typeof p !== "object" || typeof p.checked !== "boolean") return null;
  return {
    checked: p.checked,
    why: typeof p.why === "string" ? p.why : null,
    tables: { made: Array.isArray(p.tables?.made) ? p.tables.made : [], notes: Array.isArray(p.tables?.notes) ? p.tables.notes : [], problems: Array.isArray(p.tables?.problems) ? p.tables.problems : [] },
    changed: Array.isArray(p.changed) ? p.changed : [],
    open: Array.isArray(p.open) ? p.open : [],
  };
}

/**
 * What the office did just before a save (or on "Check again"), as lines for
 * the card. What is still open is not repeated here: the card lists it.
 */
export function preparedLines(p: PreparedView | null | undefined): string[] {
  if (!p) return [];
  if (!p.checked) return p.why ? [p.why] : [];
  const lines = [...p.tables.notes, ...p.changed];
  return lines.length ? lines : ["Every step was checked against your n8n just now. There was nothing new to fill in."];
}

/**
 * The same after a click, from the server's answer or from the error a
 * refused save threw (which still says what was done before it stopped).
 * `said` is the error already shown, so it is not repeated.
 */
export function didLines(from: unknown, said: string | null = null): string[] {
  return preparedLines(preparedOf(from)).filter((line) => line !== said);
}
