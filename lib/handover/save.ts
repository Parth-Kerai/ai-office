import type { OfficeEvent } from "../agents/runner";
import { loadJobFiles } from "../agents/team";
import { noteCantDo, syncCantDoFile } from "../cant-do";
import { getFlow, getJob, setFlow, type DB } from "../db";
import { holdJob } from "../orchestrator";
import { ownerList, type HandoverTools } from "./check";
import { checkEveryStep, closeCheck, handoverTools } from "./run";
import { setUpTables, type TableMaker, type TableSetup } from "./setup";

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

/** One pass. `client` null: nothing is made in n8n, the check alone runs. */
async function pass(db: DB, jobId: string, client: TableMaker | null, publish: (e: OfficeEvent) => void, tools: HandoverTools | null): Promise<SavePrep> {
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
    const tables = client ? await setUpTables(db, jobId, client) : NOTHING;
    const { report, runId } = await checkEveryStep(db, jobId, publish, tools);
    closeCheck(db, jobId, runId, report, true, publish);
    // Something a step points at does not exist, and it is nothing the office makes (it makes n8n's own declared data
    // tables only): a known limit, counted on the "Can't do yet" list by kind of step. Counting never fails a save.
    const missing = report.items.find((i) => i.lesson?.errorType === "wrong_resource");
    if (missing && noteCantDo(db, "missing_not_made", missing.lesson?.nodeType)) syncCantDoFile(db);
    const open = [...ownerList(report), ...tables.problems];
    if (tables.problems.length) {
      // What could not be made is the owner's to do, like everything else on the list.
      const flow = getFlow(db, jobId);
      if (flow.handover) {
        flow.handover.owner = open;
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
