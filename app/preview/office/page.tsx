import type { Metadata } from "next";
import { Inter, Shippori_Mincho } from "next/font/google";
import { StudioPreview, type LiteClient, type LiteRun } from "@/components/studio/StudioPreview";
import { getDb, listClientsWithJobs } from "@/lib/db";
import "./studio.css";

// Both fonts are downloaded once when the app is built and then served by the app itself:
// the browser never asks another website for them.
const inter = Inter({ subsets: ["latin"], variable: "--st-font-ui", display: "swap" });
const display = Shippori_Mincho({ subsets: ["latin"], weight: ["600", "700"], variable: "--st-font-display", display: "swap" });

export const metadata: Metadata = {
  title: "AI Office: 3D office",
  description: "The 3D office: your real jobs, the chat with Maya and the team, and the jobs board.",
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

/** Maya's newest brief for each job that has one, as she wrote it (brief.md). Read-only. */
function briefsByJob(rows: Array<{ job_id: string; output_md: string | null }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) if (!out[row.job_id] && row.output_md) out[row.job_id] = row.output_md;
  return out;
}

/**
 * The 3D office. It shows the real office (jobs, who is working, costs, Hana's status), read from the
 * same data the 2D office reads. This page itself changes nothing; the chat inside it uses the
 * office's existing addresses, exactly as the 2D office does.
 */
export default function OfficePreviewPage() {
  const db = getDb();
  const clients: LiteClient[] = listClientsWithJobs(db).map((c) => ({
    id: c.id,
    name: c.name,
    jobs: c.jobs.map((j) => ({ id: j.id, client_id: j.client_id, title: j.title, stage: j.stage, status: j.status, cost_usd: j.cost_usd, cost_cap_usd: j.cost_cap_usd, created_at: j.created_at })),
  }));
  const runs = db.prepare("SELECT id, job_id, agent_id, status, summary, cost_usd, started_at, finished_at FROM agent_runs ORDER BY started_at DESC").all() as LiteRun[];
  const kai = db.prepare("SELECT job_id, output_json FROM agent_runs WHERE agent_id = 'kai' AND output_json IS NOT NULL ORDER BY started_at DESC").all() as Array<{ job_id: string; output_json: string | null }>;
  const maya = db.prepare("SELECT job_id, output_md FROM agent_runs WHERE agent_id = 'maya' AND output_md IS NOT NULL ORDER BY started_at DESC").all() as Array<{ job_id: string; output_md: string | null }>;
  return (
    <div className={`${inter.variable} ${display.variable}`}>
      <StudioPreview clients={clients} runs={runs} stepsByJob={builtSteps(kai)} briefs={briefsByJob(maya)} />
    </div>
  );
}
