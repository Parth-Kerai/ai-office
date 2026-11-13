/**
 * npm run rebuild:job -- <job id> [--kai "instruction for Kai"] [--rosa "instruction for Rosa"]
 *
 * Kai rebuilds the workflow of a finished job and Rosa checks it (see
 * lib/rebuild.ts). Uses the AI, so it costs money; the job's cost cap applies.
 * Nothing is pushed to n8n. Stop the app first if it is working on this job.
 */
import { config } from "dotenv";

config({ path: ".env", quiet: true });

const { anthropicStreamer } = await import("../lib/agents/llm");
const { getDb } = await import("../lib/db");
const { RebuildError, rebuildWorkflow } = await import("../lib/rebuild");

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const jobId = args.find((a, i) => !a.startsWith("--") && !(args[i - 1] ?? "").startsWith("--"));
if (!jobId) {
  console.error('Usage: npm run rebuild:job -- <job id> [--kai "..."] [--rosa "..."]');
  process.exit(1);
}

try {
  const r = await rebuildWorkflow(getDb(), jobId, anthropicStreamer, {
    notes: { kai: flag("kai"), rosa: flag("rosa") },
    publish: (e) => {
      if (e.type === "agent") console.log(`  ${e.message}`);
    },
  });
  console.log(`\n${r.ok ? "Rebuilt" : "NOT rebuilt cleanly"} in ${r.rounds} round${r.rounds === 1 ? "" : "s"}. Cost: $${r.costUsd.toFixed(2)}.`);
  console.log(r.summary);
  process.exit(r.ok ? 0 : 2);
} catch (err) {
  console.error(err instanceof RebuildError ? err.message : err);
  process.exit(1);
}
