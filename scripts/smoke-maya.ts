/**
 * npm run smoke:maya
 * Live check of Maya against the real Anthropic API (costs a few cents).
 * Uses an in-memory database and a temp folder: your real data is untouched.
 */
import { config } from "dotenv";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

config({ path: ".env", quiet: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-smoke-"));
process.env.PROJECTS_DIR = tmp;

const { anthropicStreamer } = await import("../lib/agents/llm");
const { runMayaTurn } = await import("../lib/agents/maya");
const { createDraftJob, getJob, openDb } = await import("../lib/db");

const db = openDb(":memory:");
const { job } = createDraftJob(db);

const turns = [
  "My client Patel Hardware (one shop in Surat) gets supplier invoices as PDF email attachments. " +
    "The accountant types each one into a Google Sheet. About 15 invoices a week.",
  "They use Gmail and Google Sheets, both accounts exist. Fields: supplier, invoice number, date, total, GST. " +
    "Success means every invoice lands in the sheet within an hour, and the accountant gets a daily summary email. " +
    "No other constraints; you decide the rest.",
];

for (const [i, text] of turns.entries()) {
  console.log(`\n--- Owner (turn ${i + 1}) ---\n${text}\n--- Maya ---`);
  await runMayaTurn({
    db,
    jobId: job.id,
    text,
    streamer: anthropicStreamer,
    emit: (e) => {
      if (e.type === "text") process.stdout.write(e.delta);
      else if (e.type === "questions") console.log("\n[questions]\n" + e.questions.map((q, n) => `  ${n + 1}. ${q}`).join("\n"));
      else if (e.type === "brief") console.log(`\n[brief submitted] client="${e.clientName}" title="${e.jobTitle}"`);
      else if (e.type === "retry") console.log(`\n[retry] ${e.reason}`);
      else if (e.type === "error") console.log(`\n[error] ${e.message}`);
      else if (e.type === "done") console.log(`\n[done] turn cost $${e.turnCostUsd.toFixed(4)}, stage=${e.job.stage}`);
    },
  });
  if (getJob(db, job.id)!.stage === "brief_review") break;
}

const j = getJob(db, job.id)!;
console.log(`\nResult: stage=${j.stage}, total cost $${j.cost_usd.toFixed(4)}`);
const files = fs.readdirSync(tmp, { recursive: true }).map(String);
console.log("Files written:", files.filter((f) => f.endsWith(".md") || f.endsWith(".json")).join(", ") || "(none)");
fs.rmSync(tmp, { recursive: true, force: true });
