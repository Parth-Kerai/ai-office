import type { OfficeEvent } from "../agents/runner";
import { loadJobFiles } from "../agents/team";
import { addEvent, getFlow, insertRun, setFlow, updateRun, type DB } from "../db";
import { lacksDoc, saveFetchedDoc } from "../knowledge";
import { mcpFromEnv, mcpTokenSet } from "../n8n-mcp";
import { writeJobFile } from "../project-files";
import { renderBuildMd } from "../render";
import type { Architecture } from "../schemas/team";
import {
  checkHandover, handoverSummary, itemsForKai, ownerList, renderHandoverMd, renderOwnerListMd,
  type HandoverReport, type HandoverTools, type SavedLogin,
} from "./check";
import { cutDefinition, hasDefinition, variantKey, variantOfPlanStep } from "./definition";

/**
 * Kai's check of every step, as the build step of the pipeline and the
 * rebuild tool use it: the line to n8n, what Kai is told before he builds,
 * and how a check is shown and saved. The rules of the check itself are in
 * ./check.ts.
 */

// ---------- the line to the owner's n8n ----------

let override: HandoverTools | null | undefined;

/** Tests give the check a stand-in for n8n (or null for "no line to n8n"); undefined puts .env back in charge. */
export function useHandoverTools(tools: HandoverTools | null | undefined): void {
  override = tools;
}

/** n8n's MCP access from .env, or null when the token is not set: the check then reads the build alone. */
export function handoverTools(): HandoverTools | null {
  if (override !== undefined) return override;
  if (!mcpTokenSet()) return null;
  try {
    return mcpFromEnv();
  } catch {
    return null;
  }
}

// ---------- what Kai is told before he builds ----------

export interface KaiFacts {
  /** The owner's real saved logins (id, name, type). Null when n8n could not be asked. */
  logins: SavedLogin[] | null;
}

/**
 * Before Kai builds: reads the owner's saved logins, and fetches the exact
 * definition of every planned kind of step the office has no definition for
 * yet (kept in knowledge/node-types/fetched for his input). Never fails.
 */
export async function gatherKaiFacts(architecture: Architecture | null, tools: HandoverTools | null = handoverTools()): Promise<KaiFacts> {
  if (!tools) return { logins: null };
  let logins: SavedLogin[] | null = null;
  try {
    logins = await tools.listCredentials();
  } catch {
    return { logins: null };
  }
  if (override === undefined && architecture) {
    const planned = [...new Map(architecture.steps.map(variantOfPlanStep).map((v) => [variantKey(v), v])).values()];
    const wanted = planned.filter((v) => lacksDoc(v)).slice(0, 12);
    await Promise.all(
      wanted.map(async (v) => {
        try {
          const text = await tools.nodeDefinitions([{ nodeId: v.type, resource: v.resource, operation: v.operation }]);
          // A type with many kinds of step and no kind named comes back as all of them: too much to hand to Kai.
          if (hasDefinition(text, v.type) && text.length < 40_000) saveFetchedDoc(v, cutDefinition(text, v.type));
        } catch {
          /* Kai is told the definition is missing, and the check after his build fetches the exact one */
        }
      }),
    );
  }
  return { logins };
}

// ---------- one check ----------

/** Runs the check on the job's newest build. Kai shows as working while it runs. Never fails: a broken line to n8n becomes a note. */
export async function checkEveryStep(db: DB, jobId: string, publish: (e: OfficeEvent) => void, tools: HandoverTools | null = handoverTools()): Promise<{ report: HandoverReport; runId: string }> {
  const build = loadJobFiles(db, jobId).build!;
  const runId = insertRun(db, { job_id: jobId, agent_id: "kai", status: "thinking", summary: "Checking every step…" });
  publish({ type: "agent", agentId: "kai", status: "thinking", message: tools ? "Kai: checking every step against your n8n…" : "Kai: checking every step…" });
  const keep = override === undefined;
  let report: HandoverReport;
  try {
    report = await checkHandover(build, tools, {
      onDefinition: (v, text) => {
        try {
          if (keep && lacksDoc(v)) saveFetchedDoc(v, text);
        } catch {
          /* the definition is still used for this check */
        }
      },
    });
  } catch (err) {
    report = await checkHandover(build, null);
    report.notChecked.unshift(`The check against your n8n stopped early (${err instanceof Error ? err.message.slice(0, 200) : "error"}), so only the build itself was checked.`);
  }
  return { report, runId };
}

/**
 * Saves what a check found. `final` false: Kai is about to fill in what the
 * check found, so only the run is closed. `final` true: the build notes and
 * the owner's "You must do this" list are written, and the job remembers the list.
 */
export function closeCheck(db: DB, jobId: string, runId: string, report: HandoverReport, final: boolean, publish: (e: OfficeEvent) => void): void {
  const files = loadJobFiles(db, jobId);
  const build = report.build;
  const summary = handoverSummary(report, final);
  const md = final
    ? `${renderBuildMd(build)}\n${renderHandoverMd(report)}`
    : `${renderBuildMd(build)}\n## Kai's check of every step\n\nFound these to fill in from your n8n:\n${itemsForKai(report).map((i) => `- ${i.problem}`).join("\n")}\n`;

  if (final || report.changed.length > 0) {
    writeJobFile(files.clientSlug, jobId, "workflow.json", `${JSON.stringify(build.workflow, null, 2)}\n`);
    if (build.errorWorkflow) writeJobFile(files.clientSlug, jobId, "error-workflow.json", `${JSON.stringify(build.errorWorkflow, null, 2)}\n`);
  }
  if (final) {
    writeJobFile(files.clientSlug, jobId, "build-notes.md", md);
    writeJobFile(files.clientSlug, jobId, "you-must-do-this.md", renderOwnerListMd(report, build.workflow.name));
    const flow = getFlow(db, jobId);
    flow.handover = {
      pending: false, passes: flow.handover?.passes ?? 0, checkedAt: report.checkedAt, live: report.live, steps: report.steps,
      owner: ownerList(report), changed: report.changed, confirmed: report.confirmed.length, notChecked: report.notChecked,
    };
    setFlow(db, jobId, flow);
  }
  // The run carries the build (with what the check filled in), so it is the job's newest build from here on.
  updateRun(db, runId, { status: "done", summary, output_md: md, output_json: JSON.stringify(build, null, 2), finished_at: new Date().toISOString() });
  addEvent(db, jobId, "kai", "check", summary);
  publish({ type: "agent", agentId: "kai", status: final ? "done" : "thinking", message: `Kai: ${summary}` });
}
