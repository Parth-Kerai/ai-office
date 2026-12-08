import { loadJobFiles } from "../agents/team";
import { addEvent, getFlow, setFlow, type DB } from "../db";
import type { N8nDataTable, N8nNewTable } from "../n8n-client";
import { GENERATED_SECRET_STANDIN, withSecret } from "./check";
import { jobSecret, tableJob } from "./run";
import { planNote, tableReader, type JobTable, type TableSource } from "./tables";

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
 * file only carries it out and keeps the job's record.
 *
 * The owner's rules, all kept here:
 * - Only ever MAKE a table, with its first rows. Never change, rename or
 *   delete a table, a column or a row that exists. (The n8n client has no
 *   function that could.)
 * - A table another workflow or another job uses is never used: the job gets
 *   its own, under a name of its own, and the owner is told why.
 * - The job's secret goes into a first row only on the way to n8n; it is
 *   never written into a note, the log or the record.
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
}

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
 */
export async function setUpTables(db: DB, jobId: string, client: TableMaker, now: Date = new Date()): Promise<TableSetup> {
  const out: TableSetup = { made: [], notes: [], problems: [] };
  const build = loadJobFiles(db, jobId).build;
  const declared = build?.dataTables ?? [];
  if (!build || declared.length === 0) return out;

  let plans: Awaited<ReturnType<ReturnType<typeof tableReader>["plan"]>>;
  try {
    plans = await tableReader(client, tableJob(db, jobId, build)).plan();
  } catch (err) {
    out.problems.push(`The data tables in your n8n could not be read (${short(err)}), so no table was made. Try again in a minute.`);
    return out;
  }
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
          (p.retry ? "Try again in a minute." : `In n8n: left menu "Data tables", remove the ones you no longer need, or tell Kai another name for this table with "Fix or change this job".`),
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
              ? ` The office did not write into it, because it only writes into a table it has just made. The workflow expects ${firstRows.length === 1 ? "this row" : "these rows"} in it: ${rowsAsText(firstRows)}. If the table does not hold ${firstRows.length === 1 ? "it" : "them"} yet, add ${firstRows.length === 1 ? "it" : "them"} in n8n (left menu "Data tables").` +
                (JSON.stringify(firstRows).includes(GENERATED_SECRET_STANDIN) ? SECRET_HINT : "")
              : ""),
        );
      }
      if (p.missing.length) {
        out.problems.push(
          `The data table "${p.table.name}" has no column ${quote(p.missing)}, and the office never changes a table. ` +
            `In n8n: left menu "Data tables", open "${p.table.name}", and add ${p.missing.length === 1 ? "that column" : "those columns"} with exactly ${p.missing.length === 1 ? "that name" : "those names"} (capitals included).`,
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
      out.notes.push(`${planNote(p)} The office made "${table.name}" in your n8n with ${what}.`);
      addEvent(db, jobId, "kai", "tables", `Made the data table "${table.name}" in n8n (${what}).`);
      if (made.rowsProblem) {
        out.problems.push(
          `The data table "${table.name}" was made, but its first ${rows.length === 1 ? "row" : "rows"} could not be written (${made.rowsProblem.replace(/\.$/, "")}). ` +
            `In n8n: left menu "Data tables", open "${table.name}", and add ${rows.length === 1 ? "this row" : "these rows"} by hand: ${rowsAsText(rows)}.` +
            (JSON.stringify(rows).includes(GENERATED_SECRET_STANDIN) ? SECRET_HINT : ""),
        );
      }
    } catch (err) {
      out.problems.push(`The data table "${p.name}" could not be made (${short(err)}). In n8n: left menu "Data tables", make it by hand with the columns ${quote(p.declared.columns.map((c) => c.name))}, then press "Check again".`);
    }
  }
  return out;
}
