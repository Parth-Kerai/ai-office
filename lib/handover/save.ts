import type { OfficeEvent } from "../agents/runner";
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
 *  1. The data tables the build declares are made where they do not exist yet
 *     (./setup.ts).
 *  2. Kai's check of every step runs again against n8n as it is NOW (free, no
 *     AI), so whatever can be filled in today is filled in, also what did not
 *     exist yet when the team built. The checked build becomes the job's
 *     build, and that is what goes to n8n.
 *
 * It is free and changes nothing in n8n but new data tables. "Push to my
 * n8n" and "Upload [TEST] copy" call it; "Test and fix" does the same two
 * things at its start (lib/self-fix/loop.ts). The finish line does not: it
 * only ever applies the build the tests passed on.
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

export async function prepareSave(
  db: DB,
  jobId: string,
  client: TableMaker,
  publish: (e: OfficeEvent) => void = () => {},
  tools: HandoverTools | null = handoverTools(),
): Promise<SavePrep> {
  const known = () => getFlow(db, jobId).handover?.owner ?? [];
  if (!tools) {
    return { checked: false, why: "Your n8n was not asked (N8N_MCP_TOKEN is not set in .env), so nothing was looked up or filled in before saving. Run: npm run check:mcp", tables: NOTHING, changed: [], open: known() };
  }
  // While Kai and Rosa are still at the build it is theirs, also when the job waits for the owner half way: nothing is
  // checked or made behind their back, and the pipeline's own count of check passes is left alone.
  if (getJob(db, jobId)?.stage === "build_qa") {
    return { checked: false, why: "Kai and Rosa have not finished this build yet, so the check was not repeated.", tables: NOTHING, changed: [], open: known() };
  }
  const release = holdJob(jobId);
  if (!release) return { checked: false, why: "The team is still working on this job, so the check was not repeated. Wait until they have finished.", tables: NOTHING, changed: [], open: known() };
  try {
    const tables = await setUpTables(db, jobId, client);
    const { report, runId } = await checkEveryStep(db, jobId, publish, tools);
    closeCheck(db, jobId, runId, report, true, publish);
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
