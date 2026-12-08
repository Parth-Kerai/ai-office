import type { OfficeEvent } from "../agents/runner";
import { loadJobFiles } from "../agents/team";
import { noteCantDo, syncCantDoFile } from "../cant-do";
import { getFlow, getJob, setFlow, type DB } from "../db";
import { holdJob } from "../orchestrator";
import { ownerList, type HandoverTools } from "./check";
import { checkEveryStep, closeCheck, handoverTools, sourceOfTables, tableJob } from "./run";
import { setUpTables, type TableMaker, type TableSetup, type TablesGate } from "./setup";
import { offersKey, tableOffers, tableReader, type ShownTable, type TableOffer, type TableSource } from "./tables";

/**
 * What happens just before a job's workflow is saved to n8n on the owner's
 * click (the owner's request of 2026-12-08: "Before saving a workflow, look up
 * every data table, file, folder, sheet, channel and login by name in my real
 * n8n and fill in the real ID"):
 *
 *  1. The data tables the build declares, and the ones only its own steps
 *     fully describe, are made where they do not exist yet (./setup.ts).
 *  2. Kai's check of every step runs again against n8n as it is NOW (free, no
 *     AI), so whatever can be filled in today is filled in, also what did not
 *     exist yet when the team built. The checked build becomes the job's
 *     build, and that is what goes to n8n.
 *  3. While something is still open the workflow is not saved (`stillOpen`):
 *     the owner is shown the list, and it is saved as it is only from the
 *     owner's yes ("After building, check every step ... If anything is
 *     blank, fix it before showing me the workflow").
 *
 * It is free and changes nothing in n8n but new data tables. "Push to my
 * n8n" and "Upload [TEST] copy" call it; "Test and fix" does the first two
 * things at its start (lib/self-fix/loop.ts). The finish line does not: it
 * only ever applies the build the tests passed on.
 *
 * "Check again" (`checkAgain`) is step 2 alone: it reads, and makes nothing.
 *
 * "Create missing tables" (`makeMissingTables`; the owner's request of
 * 2026-12-08, after a check left five open things that were one missing
 * table) is steps 1 and 2 without a save: the tables the last check offered
 * are made now, from the owner's yes to an exact list, and every step is
 * checked again right away. Every pass leaves on the job what the office
 * could make at that moment (`flow.handover.make`), which is what the cards
 * offer; the server never trusts that list, it reads n8n again.
 */

export interface SavePrep {
  /** False: the check was not repeated (`why` says so), and nothing was made. */
  checked: boolean;
  why: string | null;
  tables: TableSetup;
  /** What the check filled in just now. */
  changed: string[];
  /** Everything that is still open: the owner's "You must do this" list, and tables that could not be made. */
  open: string[];
}

const NOTHING: TableSetup = { made: [], notes: [], problems: [] };

/**
 * The data tables the office could make for the job right now, as n8n is at
 * this moment: read, nothing made. It is what the button "Create missing
 * tables" offers. Never fails: when n8n cannot be read there is no offer.
 */
async function offersFor(db: DB, jobId: string, source: TableSource | null): Promise<TableOffer[]> {
  if (!source) return [];
  try {
    return tableOffers(await tableReader(source, tableJob(db, jobId, loadJobFiles(db, jobId).build)).plan());
  } catch {
    return [];
  }
}

/**
 * One pass. `client` null: nothing is made in n8n, the check alone runs.
 * `gate`: the owner said yes to an exact list of tables; nothing is made, and
 * nothing else is done, unless the tables are exactly that list.
 */
async function pass(db: DB, jobId: string, client: TableMaker | null, publish: (e: OfficeEvent) => void, tools: HandoverTools | null, gate?: TablesGate): Promise<SavePrep> {
  const known = () => getFlow(db, jobId).handover?.owner ?? [];
  const not = (why: string): SavePrep => ({ checked: false, why, tables: NOTHING, changed: [], open: known() });
  if (!loadJobFiles(db, jobId).build) return not("Kai has not built a workflow for this job yet.");
  if (!tools) return not("Your n8n was not asked (N8N_MCP_TOKEN is not set in .env), so nothing was looked up or filled in. Run: npm run check:mcp");
  // While Kai and Rosa are still at the build it is theirs, also when the job waits for the owner half way: nothing is
  // checked or made behind their back, and the pipeline's own count of check passes is left alone.
  if (getJob(db, jobId)?.stage === "build_qa") return not("Kai and Rosa have not finished this build yet, so the check was not repeated.");
  const release = holdJob(jobId);
  if (!release) return not("The team is still working on this job, so the check was not repeated. Wait until they have finished.");
  try {
    const tables = client ? await setUpTables(db, jobId, client, new Date(), gate) : NOTHING;
    // The owner's yes was for an exact list, and that is not what the office would make now: nothing was made, nothing is checked.
    if (tables.refused) return not(tables.refused);
    const { report, runId } = await checkEveryStep(db, jobId, publish, tools);
    closeCheck(db, jobId, runId, report, true, publish);
    // Something a step points at does not exist, and it is nothing the office makes (it makes n8n's own declared data
    // tables only): a known limit, counted on the "Can't do yet" list by kind of step. Counting never fails a save.
    const missing = report.items.find((i) => i.lesson?.errorType === "wrong_resource");
    if (missing && noteCantDo(db, "missing_not_made", missing.lesson?.nodeType)) syncCantDoFile(db);
    const open = [...ownerList(report), ...tables.problems];
    // What the office could make right now, for the button on Kai's card. The check that just closed wrote the job's
    // list afresh, so an offer never outlives the check it came from.
    const make = await offersFor(db, jobId, client ?? sourceOfTables());
    if (tables.problems.length || make.length) {
      const flow = getFlow(db, jobId);
      if (flow.handover) {
        // What could not be made is the owner's to do, like everything else on the list.
        if (tables.problems.length) flow.handover.owner = open;
        if (make.length) flow.handover.make = make;
        setFlow(db, jobId, flow);
      }
    }
    return { checked: true, why: null, tables, changed: report.changed, open };
  } finally {
    release();
  }
}

/** Before a save to n8n: the declared tables are made, then every step is checked and filled in. */
export function prepareSave(
  db: DB,
  jobId: string,
  client: TableMaker,
  publish: (e: OfficeEvent) => void = () => {},
  tools: HandoverTools | null = handoverTools(),
): Promise<SavePrep> {
  return pass(db, jobId, client, publish, tools);
}

/**
 * "Check again": every step is checked against n8n as it is now, and what can
 * be filled in is filled in. Free, and it makes nothing in n8n: a table the
 * build declares is only made when the workflow is saved there.
 */
export function checkAgain(db: DB, jobId: string, publish: (e: OfficeEvent) => void = () => {}, tools: HandoverTools | null = handoverTools()): Promise<SavePrep> {
  return pass(db, jobId, null, publish, tools);
}

/** What the owner is told when the tables to make are no longer the ones they said yes to. Nothing was made. */
export const TABLES_CHANGED =
  "Nothing was made: what the office would make now is not exactly what you were shown (your n8n or the workflow changed since the last check). Press “Check again” and look at the list once more.";
export const NO_TABLE_LEFT = "Nothing was made: there is no data table left for the office to make (your n8n or the workflow changed since the last check). Press “Check again”.";

/**
 * "Create missing tables": the data tables the last check offered are made
 * now, without saving a workflow, and every step is checked again right
 * away, so each new table is filled into every step that names it.
 *
 * `shown` is the exact list the owner said yes to: each table's name, its
 * columns with their kinds, and the number of first rows. n8n is read again
 * first. When what the office would make now is not exactly that list,
 * nothing is made, nothing is checked, and the owner is asked to check again
 * (one read, one plan, one decision: ./setup.ts, `gate`).
 *
 * It only ever makes NEW tables. It changes, renames and deletes nothing,
 * reads no row, and touches no workflow in n8n. Free: no AI call.
 */
export function makeMissingTables(
  db: DB,
  jobId: string,
  client: TableMaker,
  shown: ShownTable[],
  publish: (e: OfficeEvent) => void = () => {},
  tools: HandoverTools | null = handoverTools(),
): Promise<SavePrep> {
  const gate: TablesGate = (plans) => {
    const now = tableOffers(plans);
    if (now.length === 0) return NO_TABLE_LEFT;
    return offersKey(now) === offersKey(shown) ? null : TABLES_CHANGED;
  };
  return pass(db, jobId, client, publish, tools, gate);
}

/**
 * The stop before a save. Null: go on. Otherwise the words for the owner,
 * and nothing is saved.
 *
 * `said` is the request's `unfilled`: how many open things the owner was
 * shown when they said "save anyway". The save goes on only when no more than
 * that are open now, so a yes never covers something that turned up since.
 * (It is a number, not the list: the same open thing is not always worded the
 * same twice, because its words can name what an account shows at that moment.)
 */
export function stillOpen(prep: SavePrep, said: unknown): string | null {
  const n = prep.open.length;
  if (n === 0) return null;
  if (typeof said === "number" && Number.isInteger(said) && said >= n) return null;
  const one = n === 1;
  return (
    `Not saved to n8n: ${one ? "1 thing in this workflow is" : `${n} things in this workflow are`} still open. ` +
    `${one ? "It is" : "They are"} listed on Kai's card under "Still open". Do ${one ? "it" : "them"} and press "Check again", or press the button once more to save the workflow as it is.`
  );
}
