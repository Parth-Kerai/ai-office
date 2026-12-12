import type { Metadata } from "next";
import { Inter, Shippori_Mincho } from "next/font/google";
import { StudioPreview, type FocusDocs, type LiteClient, type LiteRun } from "@/components/studio/StudioPreview";
import { MODELS } from "@/config/models";
import { getDb, getDefaultJobCap, listClientsWithJobs, listRuns } from "@/lib/db";
import { MAX_JOB_CAP_USD, MIN_JOB_CAP_USD } from "@/lib/job-cap";
import { keyStatus } from "@/lib/key-checks";
import { defaultJobId } from "@/lib/studio/live";
import "./studio.css";

// Both fonts are downloaded once when the app is built and then served by the app itself:
// the browser never asks another website for them.
const inter = Inter({ subsets: ["latin"], variable: "--st-font-ui", display: "swap" });
const display = Shippori_Mincho({ subsets: ["latin"], weight: ["600", "700"], variable: "--st-font-display", display: "swap" });

export const metadata: Metadata = {
  title: "AI Office: 3D office",
  description: "The 3D office: your real jobs, the chat with Maya and the team, their documents, approvals and the jobs board.",
};

export const dynamic = "force-dynamic";

/** Names of the steps in the newest workflow Kai built for each job (sticky notes left out). Read-only. */
function builtSteps(rows: Array<{ job_id: string; output_json: string | null }>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const row of rows) {
    if (out[row.job_id] || !row.output_json) continue;
    try {
      const nodes = (JSON.parse(row.output_json) as { workflow?: { nodes?: Array<{ name?: unknown; type?: unknown }> } }).workflow?.nodes ?? [];
      out[row.job_id] = nodes
        .filter((n) => typeof n.name === "string" && !(typeof n.type === "string" && n.type.endsWith("stickyNote")))
        .map((n) => String(n.name))
        .slice(0, 40);
    } catch {
      /* an unreadable build simply shows no steps */
    }
  }
  return out;
}

/**
 * The 3D office. It shows the real office (jobs, who is working, costs, Hana's status), read from the
 * same data the 2D office reads. This page itself changes nothing; the chat and the buttons inside it
 * use the office's existing addresses, exactly as the 2D office does.
 *
 * The agents' documents are read for one job only, the one named in the address (`?job=<id>`), or the
 * job the office opens on. The 2D office's page reads the same rows for every job at once.
 */
export default async function OfficePreviewPage({ searchParams }: { searchParams: Promise<{ job?: string | string[] }> }) {
  const asked = (await searchParams).job;
  const db = getDb();
  const clients: LiteClient[] = listClientsWithJobs(db).map((c) => ({
    id: c.id,
    name: c.name,
    jobs: c.jobs.map((j) => ({ id: j.id, client_id: j.client_id, title: j.title, stage: j.stage, status: j.status, cost_usd: j.cost_usd, cost_cap_usd: j.cost_cap_usd, created_at: j.created_at })),
  }));
  const runs = db.prepare("SELECT id, job_id, agent_id, status, summary, cost_usd, started_at, finished_at FROM agent_runs ORDER BY started_at DESC").all() as LiteRun[];
  const kai = db.prepare("SELECT job_id, output_json FROM agent_runs WHERE agent_id = 'kai' AND output_json IS NOT NULL ORDER BY started_at DESC").all() as Array<{ job_id: string; output_json: string | null }>;
  const askedId = typeof asked === "string" && clients.some((c) => c.jobs.some((j) => j.id === asked)) ? asked : null;
  const focusId = askedId ?? (asked === "new" ? null : defaultJobId(clients));
  const docs: FocusDocs = {
    jobId: focusId,
    runs: focusId
      ? listRuns(db, focusId).map((r) => ({
          id: r.id, agent_id: r.agent_id, status: r.status, summary: r.summary, error: r.error, output_md: r.output_md, output_json: r.output_json,
          input_tokens: r.input_tokens, output_tokens: r.output_tokens, cost_usd: r.cost_usd, started_at: r.started_at,
        }))
      : [],
  };
  // For the settings in Sam's cabinet: which keys are set (true or false, never a value), the n8n address and the model names.
  // The 2D office's Settings page reads exactly this.
  const status = keyStatus(process.env);
  const settings = {
    keys: { ANTHROPIC_API_KEY: status.ANTHROPIC_API_KEY, N8N_API_KEY: status.N8N_API_KEY, N8N_MCP_TOKEN: status.N8N_MCP_TOKEN, OPENAI_API_KEY: status.OPENAI_API_KEY },
    n8nBaseUrl: status.N8N_BASE_URL, ownerEmailSet: status.OWNER_TEST_EMAIL, testSheetSet: status.TEST_SHEET_ID, models: MODELS,
    // The spending cap new jobs start with (the owner's setting, or US$10), as the 2D Settings page reads it.
    jobCap: { usd: getDefaultJobCap(db), min: MIN_JOB_CAP_USD, max: MAX_JOB_CAP_USD },
  };
  return (
    <div className={`${inter.variable} ${display.variable}`}>
      <StudioPreview clients={clients} runs={runs} stepsByJob={builtSteps(kai)} docs={docs} settings={settings} />
    </div>
  );
}
