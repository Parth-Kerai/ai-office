/**
 * npm run smoke:pipeline
 * Live check of the whole team (Arjun → Lena → Kai ↔ Rosa → Omar → Priya + Leo)
 * against the real Anthropic API, with a fixed sample brief. The architecture
 * gate is approved automatically. Uses an in-memory database; files go to a
 * temp folder that is printed at the end. Costs real money (normally under $2;
 * the job's $2 cap applies).
 */
import { config } from "dotenv";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

config({ path: ".env", quiet: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-pipeline-"));
process.env.PROJECTS_DIR = tmp;

const { anthropicStreamer } = await import("../lib/agents/llm");
const db = await import("../lib/db");
const orch = await import("../lib/orchestrator");
const { BriefSchema } = await import("../lib/schemas/maya");

const brief = BriefSchema.parse({
  clientName: "Calm Yoga Studio",
  jobTitle: "Website enquiries to Google Sheets + confirmation email",
  businessType: "Yoga studio with one location and two teachers",
  problem: "Enquiries from the website contact form arrive by email. The owner copies each one into a Google Sheet and replies by hand, often a day late.",
  currentProcess: ["Visitor submits the website contact form", "Owner gets an email", "Owner copies name, email, phone and message into Google Sheets", "Owner writes a reply email"],
  desiredOutcome: "Each enquiry is added to the sheet at once, the visitor gets a confirmation email, and the owner gets a short notification.",
  trigger: "Website contact form submission (the site can send a webhook POST with JSON)",
  apps: [
    { name: "Website contact form", purpose: "Sends the enquiry as a webhook", clientHasAccount: "yes" },
    { name: "Google Sheets", purpose: "Enquiry log", clientHasAccount: "yes" },
    { name: "Gmail", purpose: "Confirmation to the visitor and notification to the owner", clientHasAccount: "yes" },
  ],
  dataInvolved: ["Name", "Email", "Phone", "Message", "Submitted time"],
  volume: "about 10 enquiries per day",
  dataSensitivity: "Names, emails and phone numbers of prospective students",
  edgeCases: ["The same person submits twice within a few minutes", "Email field is missing or invalid"],
  whoGetsNotified: ["Visitor: confirmation email", "Owner: notification email for each enquiry"],
  constraints: ["Must use the client's existing Google account"],
  successCriteria: ["Every enquiry appears in the sheet within a minute", "Visitor gets a confirmation email"],
  assumptions: ["The website can send a JSON webhook with fields name, email, phone, message"],
  openQuestions: [],
});

const d = db.openDb(":memory:");
const client = db.createClient(d, brief.clientName);
const job = db.createJob(d, client.id, brief.jobTitle);
db.insertRun(d, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(brief), finished_at: new Date().toISOString() });
db.updateJob(d, job.id, { stage: "requirements", status: "active" });

const t0 = Date.now();
const stamp = () => `[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s]`;
orch.subscribe(job.id, (e) => console.log(stamp(), e.message));

async function untilIdle() {
  await new Promise((r) => setTimeout(r, 50));
  while (orch.isRunning(job.id)) await new Promise((r) => setTimeout(r, 200));
}

await orch.runPipeline(d, job.id, anthropicStreamer);
for (let guard = 0; guard < 6; guard++) {
  const j = db.getJob(d, job.id)!;
  const flow = db.getFlow(d, job.id);
  if (j.status === "done" || j.status === "paused" || flow.error) break;
  if (flow.question) {
    console.log(stamp(), `QUESTION from ${flow.question.agentId}: ${flow.question.question}`);
    orch.answerQuestion(d, job.id, anthropicStreamer, "Use your best judgment and list it as an assumption.");
  } else if (flow.gate === "architecture") {
    console.log(stamp(), "GATE: approving the architecture automatically (smoke test)");
    orch.gateDecision(d, job.id, anthropicStreamer, { action: "approve" });
  } else if (flow.gate === "qa_stuck") {
    console.log(stamp(), "GATE: QA stuck after 3 rounds. Delivering as is (smoke test)");
    orch.gateDecision(d, job.id, anthropicStreamer, { action: "approve" });
  } else break;
  await untilIdle();
}

const j = db.getJob(d, job.id)!;
const flow = db.getFlow(d, job.id);
console.log(`\nResult: stage=${j.stage} status=${j.status} QA rounds failed=${flow.qaLoops} time=${Math.round((Date.now() - t0) / 1000)}s`);
if (flow.error) console.log(`ERROR (${flow.error.agentId}): ${flow.error.message}`);
console.log("\nCost by agent:");
for (const c of db.costByAgent(d, job.id)) {
  console.log(`  ${c.agent_id.padEnd(6)} ${String(c.calls).padStart(2)} call(s) ${String(c.input_tokens).padStart(7)} in ${String(c.output_tokens).padStart(6)} out  $${c.cost_usd.toFixed(4)}`);
}
console.log(`  TOTAL  $${j.cost_usd.toFixed(4)} (cap $${j.cost_cap_usd.toFixed(2)})`);
const dir = path.join(tmp, client.slug, job.id);
console.log(`\nFiles in ${dir}:`);
for (const f of fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).sort() : []) {
  const st = fs.statSync(path.join(dir, f));
  if (st.isFile()) console.log(`  ${String(st.size).padStart(7)}  ${f}`);
}
