import { randomInt } from "node:crypto";
import type { OfficeEvent } from "../agents/runner";
import { loadJobFiles } from "../agents/team";
import { addEvent, getFlow, insertRun, setFlow, updateRun, type DB, type JobFlowState } from "../db";
import { standInValue } from "../hana/audit";
import { addLessonOnce, ready } from "../hana/store";
import { n8nBaseUrl } from "../key-checks";
import { lacksDoc, saveFetchedDoc } from "../knowledge";
import { n8nFromEnv } from "../n8n-client";
import { mcpFromEnv, mcpTokenSet } from "../n8n-mcp";
import { writeJobFile } from "../project-files";
import { renderBuildMd } from "../render";
import type { Architecture } from "../schemas/team";
import {
  GENERATED_SECRET_STANDIN, checkHandover, handoverSummary, itemsForKai, ownerList, renderHandoverMd, renderOwnerListMd, webhookUrl, withSecret,
  type HandoverReport, type HandoverTools, type OwnLists, type SavedLogin,
} from "./check";
import { cutDefinition, hasDefinition, variantKey, variantOfPlanStep } from "./definition";
import { DATA_TABLE, tableLists, tableReader, tablesOf, type BuildOfSteps, type DeclaredTable, type OpenTable, type TableJob, type TableSource } from "./tables";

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
    return withOwnLists(mcpFromEnv());
  } catch {
    return null;
  }
}

let tableSource: TableSource | null | undefined;

/** Tests give a stand-in for n8n's data tables (or null for "cannot be read"); undefined puts .env back in charge. */
export function useTableSource(source: TableSource | null | undefined): void {
  tableSource = source;
}

/**
 * Where n8n's own data tables are read from: the n8n client with the API key
 * from .env (lib/handover/tables.ts uses its reads only). Null when the key
 * is not set, and under tests that gave no stand-in.
 */
export function sourceOfTables(): TableSource | null {
  if (tableSource !== undefined) return tableSource;
  if (process.env.VITEST) return null;
  try {
    return n8nFromEnv();
  } catch {
    return null;
  }
}

/**
 * The same line to n8n, with the lists n8n keeps itself. Without `job` they
 * are added when the line has none (a look at a workflow as it is). With
 * `job` they are read for that job: its declared tables and its record. A
 * fresh read of n8n per call.
 */
export function withOwnLists(tools: HandoverTools | null, job?: TableJob): HandoverTools | null {
  if (!tools || (tools.ownLists && !job)) return tools;
  const source = sourceOfTables();
  return source ? { ...tools, ownLists: tableLists(source, job) } : tools;
}

/**
 * What is this job's own in n8n, for the check: every workflow on the job's
 * record (the same places lib/job-delete.ts reads; a test keeps the two the
 * same) and the data tables on its record. A thing n8n keeps itself that any
 * other workflow uses is never filled into this job's build.
 */
export function ownedBy(flow: JobFlowState): { workflows: string[]; things: string[] } {
  const ids = [
    flow.n8n?.workflowId, flow.n8n?.errorWorkflowId, flow.finish?.created ? flow.finish.workflowId : null, flow.testRun?.workflowId,
    ...(flow.earlierPushes ?? []).flatMap((p) => [p.workflowId, p.errorWorkflowId]),
  ];
  return { workflows: [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""))], things: (flow.tables ?? []).map((t) => t.id) };
}

/**
 * The data tables of a job's build as the office knows them: the ones Kai
 * declares, and the ones only the build's own steps describe (a build made
 * before Kai declared tables, or a table he forgot). `open`: tables the steps
 * name that the office cannot make by itself, with the reason. Reads nothing
 * but the build and the job's own record (./tables.ts, `tablesOf`).
 */
export function buildTables(db: DB, jobId: string, build: BuildOfSteps | null | undefined): { tables: DeclaredTable[]; open: OpenTable[] } {
  return tablesOf(build, { isStandIn: (text) => standInValue(text) !== null, record: getFlow(db, jobId).tables ?? [] });
}

/**
 * What the reader of n8n's data tables must know about a job: the tables its
 * build declares or its steps describe, the tables on its record, its own
 * workflows, and the tables on the record of every other job (those are
 * never used for this one).
 */
export function tableJob(db: DB, jobId: string, build: BuildOfSteps | null | undefined): TableJob {
  const flow = getFlow(db, jobId);
  const elsewhere: TableJob["elsewhere"] = [];
  for (const row of db.prepare("SELECT id, title FROM jobs WHERE id != ?").all(jobId) as Array<{ id: string; title: string }>) {
    for (const t of getFlow(db, row.id).tables ?? []) elsewhere.push({ id: t.id, job: row.title });
  }
  const known = buildTables(db, jobId, build);
  return { declared: known.tables, open: known.open, record: flow.tables ?? [], tag: jobId.slice(0, 4), workflows: ownedBy(flow).workflows, elsewhere };
}

// ---------- what Kai is told before he builds ----------

export interface KaiFacts {
  /** The owner's real saved logins (id, name, type). Null when n8n could not be asked. */
  logins: SavedLogin[] | null;
  /**
   * n8n's own data tables a build of this job may use: the job's own, and those no other workflow or job uses.
   * Names and columns only. Left out when the plan uses no data table, or n8n's tables could not be read.
   */
  tables?: Array<{ name: string; columns: Array<{ name: string; type: string }> }>;
}

/**
 * Before Kai builds: reads the owner's saved logins, and fetches the exact
 * definition of every planned kind of step the office has no definition for
 * yet (kept in knowledge/node-types/fetched for his input). Never fails.
 */
export async function gatherKaiFacts(
  architecture: Architecture | null,
  tools: HandoverTools | null = handoverTools(),
  /** The job, when Kai should be told which of n8n's data tables he may use. */
  job?: { db: DB; jobId: string },
): Promise<KaiFacts> {
  if (!tools) return { logins: null };
  let logins: SavedLogin[] | null = null;
  try {
    logins = await tools.listCredentials();
  } catch {
    return { logins: null };
  }
  // Only for a plan that keeps something in n8n's own tables: which ones exist that this job may use.
  let tables: KaiFacts["tables"];
  const source = job && architecture?.steps.some((s) => s.nodeType === DATA_TABLE) ? sourceOfTables() : null;
  if (job && source) {
    const usable = await tableReader(source, tableJob(job.db, job.jobId, null)).usable();
    if (usable) tables = usable.map((t) => ({ name: t.name, columns: t.columns }));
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
  return { logins, ...(tables ? { tables } : {}) };
}

// ---------- one check ----------

/**
 * The job's own webhook secret. Made (random, once) the first time a build
 * asks for one; a later build or rebuild gets the same one, so an address the
 * owner already pasted somewhere keeps working. Null when the job never needed one.
 */
export function jobSecret(db: DB, jobId: string, build: unknown): string | null {
  const flow = getFlow(db, jobId);
  if (flow.webhookSecret) return flow.webhookSecret;
  if (!JSON.stringify(build ?? "").includes(GENERATED_SECRET_STANDIN)) return null;
  flow.webhookSecret = newSecret();
  setFlow(db, jobId, flow);
  return flow.webhookSecret;
}

const SECRET_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * A new random secret: 32 letters and numbers, nothing else (the owner's rule
 * of 2026-12-08). It travels inside a web address, in a header or in a table
 * cell, so it must need no escaping anywhere: no "?", "@", "&", "-", "_" or
 * space. About 190 bits of randomness, from the system's secure generator.
 */
export function newSecret(): string {
  let out = "";
  for (let i = 0; i < 32; i++) out += SECRET_LETTERS[randomInt(SECRET_LETTERS.length)];
  return out;
}

/** Runs the check on the job's newest build. Kai shows as working while it runs. Never fails: a broken line to n8n becomes a note. */
export async function checkEveryStep(db: DB, jobId: string, publish: (e: OfficeEvent) => void, tools: HandoverTools | null = handoverTools()): Promise<{ report: HandoverReport; runId: string }> {
  const build = loadJobFiles(db, jobId).build!;
  const secret = jobSecret(db, jobId, build) ?? undefined;
  const runId = insertRun(db, { job_id: jobId, agent_id: "kai", status: "thinking", summary: "Checking every step…" });
  publish({ type: "agent", agentId: "kai", status: "thinking", message: tools ? "Kai: checking every step against your n8n…" : "Kai: checking every step…" });
  const keep = override === undefined;
  let report: HandoverReport;
  try {
    report = await checkHandover(build, withOwnLists(tools, tableJob(db, jobId, build)), {
      secret,
      owns: ownedBy(getFlow(db, jobId)),
      onDefinition: (v, text) => {
        try {
          if (keep && lacksDoc(v)) saveFetchedDoc(v, text);
        } catch {
          /* the definition is still used for this check */
        }
      },
    });
  } catch (err) {
    report = await checkHandover(build, null, { secret });
    report.notChecked.unshift(`The check against your n8n stopped early (${err instanceof Error ? err.message.slice(0, 200) : "error"}), so only the build itself was checked.`);
  }
  report.items.push(...firstRowFindings(build.dataTables ?? [], secret));
  return { report, runId };
}

/**
 * A stand-in left in a first row of a declared table: a value nobody told
 * the office. The table is still made; the owner types the value into the
 * cell. The office's own secret is not one: it is filled in when the table is made.
 */
export function firstRowFindings(tables: DeclaredTable[], secret: string | undefined): HandoverReport["items"] {
  const items: HandoverReport["items"] = [];
  for (const t of tables) {
    (t.firstRows ?? []).forEach((row, r) => {
      for (const [column, value] of Object.entries(row)) {
        if (typeof value !== "string") continue;
        const found = standInValue(secret ? value.split(GENERATED_SECRET_STANDIN).join("x") : value);
        if (!found) continue;
        items.push({
          kind: "unfilled", workflow: "main", steps: [],
          problem: `A first row of the data table "${t.name}" still holds the stand-in "${found}" (column "${column}").`,
          kai: null,
          owner:
            `The data table "${t.name}": row ${r + 1} holds the stand-in "${found}" in the column "${column}". The office was not told this value and cannot look it up. ` +
            `In n8n: open the "Data tables" tab of your project, open the table (after the workflow was saved to n8n), and type the real value into that cell.`,
        });
      }
    });
  }
  return items;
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
  // The owner asked to be shown the address to paste, with the job's secret. It is shown to the owner only, never sent to an AI.
  const access = { baseUrl: n8nBaseUrl(), secret: getFlow(db, jobId).webhookSecret ?? null };
  const md = final
    ? `${renderBuildMd(build)}\n${renderHandoverMd(report, access)}`
    : `${renderBuildMd(build)}\n## Kai's check of every step\n\nFound these to fill in from your n8n:\n${itemsForKai(report).map((i) => `- ${i.problem}`).join("\n")}\n`;

  if (final || report.changed.length > 0) {
    // The files in the job's folder are the workflow as it goes to n8n: with the job's secret in place.
    writeJobFile(files.clientSlug, jobId, "workflow.json", `${JSON.stringify(withSecret(build.workflow, access.secret), null, 2)}\n`);
    if (build.errorWorkflow) writeJobFile(files.clientSlug, jobId, "error-workflow.json", `${JSON.stringify(withSecret(build.errorWorkflow, access.secret), null, 2)}\n`);
  }
  if (final) {
    writeJobFile(files.clientSlug, jobId, "build-notes.md", md);
    writeJobFile(files.clientSlug, jobId, "you-must-do-this.md", renderOwnerListMd(report, build.workflow.name, access));
    const flow = getFlow(db, jobId);
    flow.handover = {
      pending: false, passes: flow.handover?.passes ?? 0, checkedAt: report.checkedAt, live: report.live, steps: report.steps,
      owner: ownerList(report), changed: report.changed, confirmed: report.confirmed.length, notChecked: report.notChecked, later: report.later,
      addresses: report.addresses.map((a) => ({ step: a.step, method: a.method, url: webhookUrl(a, access.baseUrl, access.secret), secret: a.secret })),
    };
    setFlow(db, jobId, flow);
  }
  // Every cause the check found and Kai can settle is a lesson for the next build of that kind of step (any client, any app).
  if (!final) {
    for (const item of itemsForKai(report)) {
      if (!item.lesson) continue;
      try {
        addLessonOnce(ready(db), {
          signature: `${item.lesson.errorType}|${item.lesson.nodeType}`, problem: item.lesson.problem, cause: item.lesson.cause, fix: item.lesson.fix,
          how_fixed: "fixed_by_office", workflow_name: build.workflow.name, client_name: files.clientName,
        });
      } catch {
        /* a lesson that could not be saved must not stop a build */
      }
    }
  }
  // The run carries the build (with what the check filled in), so it is the job's newest build from here on.
  updateRun(db, runId, { status: "done", summary, output_md: md, output_json: JSON.stringify(build, null, 2), finished_at: new Date().toISOString() });
  addEvent(db, jobId, "kai", "check", summary);
  publish({ type: "agent", agentId: "kai", status: final ? "done" : "thinking", message: `Kai: ${summary}` });
}
