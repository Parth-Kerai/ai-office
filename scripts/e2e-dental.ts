/**
 * npm run e2e:dental
 * Phase 6 end-to-end test. Drives the RUNNING app (http://127.0.0.1:3000)
 * exactly as the browser does, with the sample brief from the spec:
 * Maya's intake → approve brief → Arjun → Lena → approve architecture →
 * Kai ↔ Rosa → Omar → Priya + Leo → push to n8n → download package + PDF.
 *
 * It plays the owner: answers Maya from a fixed fact sheet and approves the
 * gates. It stops (without deciding for you) if QA gets stuck, the cost cap
 * is reached, or an agent fails. Uses the real AI (about US$1) and creates a
 * real job in the app plus an inactive workflow in your n8n.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const HEADERS = { "content-type": "application/json", origin: BASE };

const SAMPLE_BRIEF =
  "A dental clinic gets appointment requests through a website form. Staff copy them into Google Sheets, " +
  "then email the patient a confirmation and remind them 24 hours before. Automate this.";

const FACTS = [
  "Here is everything I know. For anything else, make a sensible assumption and list it in the brief.",
  "- Client: Bright Smile Dental, a family dental clinic with 2 dentists and 1 receptionist, in Sydney (time zone Australia/Sydney).",
  "- Today: a patient fills in the appointment form on the clinic website. The receptionist copies each request into a Google Sheet, emails a confirmation, and the day before emails a reminder by hand.",
  "- The website form can send each submission as a webhook (POST, JSON) with: name, email, phone, preferredDate (YYYY-MM-DD), preferredTime (HH:MM, 24-hour) and notes.",
  "- Apps: the website form, Google Sheets and the clinic's Gmail. The clinic already has accounts for all three.",
  "- Volume: about 25 requests a day.",
  "- Wanted: each request is added to the sheet at once, the patient gets a confirmation email, and a reminder email goes out 24 hours before the requested appointment time. Treat the requested date and time as the appointment unless staff set the row's Status to Cancelled.",
  "- Edge cases: the same person submitting twice; a missing or invalid email; an appointment less than 24 hours away (no reminder needed); cancelled rows must not get a reminder; a reminder must never be sent twice.",
  "- Who is notified: the patient (confirmation and reminder). The receptionist gets an email if anything fails.",
  "- Sensitive data: patient names, phone numbers, emails and treatment notes.",
  "- Success: every request is in the sheet within a minute, with a confirmation sent, and reminders go out 24 hours before.",
  "- No deadline or budget has been set.",
].join("\n");

const t0 = Date.now();
const log = (msg: string) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s] ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api<T = any>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + url, { method, headers: method === "POST" ? HEADERS : undefined, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → HTTP ${res.status}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/** One message to Maya; returns what she did. */
async function tellMaya(jobId: string, text: string) {
  const res = await fetch(`${BASE}/api/jobs/${jobId}/maya`, { method: "POST", headers: HEADERS, body: JSON.stringify({ text }) });
  if (!res.ok || !res.body) throw new Error(`Maya → HTTP ${res.status}: ${await res.text()}`);
  const out = { said: "", questions: [] as string[], brief: null as null | { clientName: string; jobTitle: string }, error: null as string | null };
  let buf = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (!line.startsWith("data: ")) continue;
      const e = JSON.parse(line.slice(6));
      if (e.type === "text") out.said += e.delta;
      else if (e.type === "retry") out.said = "";
      else if (e.type === "questions") out.questions = e.questions;
      else if (e.type === "brief") out.brief = { clientName: e.clientName, jobTitle: e.jobTitle };
      else if (e.type === "error") out.error = e.message;
    }
  }
  return out;
}

// ---------- 1. intake ----------
const { jobId } = await api<{ jobId: string }>("POST", "/api/jobs");
log(`New job ${jobId}`);
log(`Owner → Maya: ${SAMPLE_BRIEF}`);
let turn = await tellMaya(jobId, SAMPLE_BRIEF);
for (let round = 1; !turn.brief; round++) {
  if (turn.error) throw new Error(`Maya failed: ${turn.error}`);
  log(`Maya: ${turn.said.trim()}`);
  turn.questions.forEach((q, i) => log(`  Q${i + 1}. ${q}`));
  if (round > 4) throw new Error("Maya did not finish the brief in 4 rounds.");
  const answer = round === 1 ? FACTS : "I have nothing more to add. Please make sensible assumptions, list them, and submit the brief.";
  log(`Owner → Maya: ${round === 1 ? "(the fact sheet: client, form fields, apps, volume, edge cases, notifications, success)" : answer}`);
  turn = await tellMaya(jobId, answer);
}
log(`Maya submitted the brief: client "${turn.brief.clientName}", job "${turn.brief.jobTitle}"`);

// ---------- 2. pipeline with the human gates ----------
await api("POST", `/api/jobs/${jobId}/approve-brief`);
log("Owner: brief approved. Sam starts the team.");

let lastEvent = 0;
let stopped: string | null = null;
for (let guard = 0; guard < 2000; guard++) {
  await sleep(3000);
  const s = await api("GET", `/api/jobs/${jobId}/state`);
  for (const e of s.events.filter((x: any) => x.id > lastEvent)) {
    if (e.agent_id !== "owner") log(`${e.agent_id}: ${e.message}`);
    lastEvent = e.id;
  }
  if (s.running) continue;
  if (s.job.status === "done") break;
  if (s.job.status === "paused") { stopped = `Paused at the cost cap ($${s.job.cost_usd.toFixed(2)} of $${s.job.cost_cap_usd.toFixed(2)}).`; break; }
  if (s.question) {
    log(`QUESTION from ${s.question.agentId}: ${s.question.question}`);
    await api("POST", `/api/jobs/${jobId}/answer`, { text: "Use your best judgment for this test job and record it as an assumption." });
    log("Owner: answered (use best judgment, record as an assumption).");
  } else if (s.gate === "architecture") {
    await api("POST", `/api/jobs/${jobId}/gate`, { action: "approve" });
    log("Owner: architecture approved.");
  } else if (s.gate === "qa_stuck") { stopped = `Kai and Rosa did not agree after ${s.qaLoops} rounds. Your decision is needed in the app.`; break; }
  else if (s.error) { stopped = `${s.error.agentId} failed: ${s.error.message}`; break; }
  else if (s.job.status === "active") { await sleep(2000); } // between agents
  else { stopped = `Unexpected state: stage ${s.job.stage}, status ${s.job.status}`; break; }
}

const state = await api("GET", `/api/jobs/${jobId}/state`);
console.log(`\n=== RESULT: stage=${state.job.stage} status=${state.job.status} | QA rounds that failed: ${state.qaLoops} | ${Math.round((Date.now() - t0) / 1000)}s ===`);
if (stopped) console.log(`STOPPED: ${stopped}`);
console.log("\nCost by agent:");
for (const c of state.costs) console.log(`  ${String(c.agent_id).padEnd(6)} ${String(c.calls).padStart(2)} call(s) ${String(c.input_tokens).padStart(7)} in ${String(c.output_tokens).padStart(6)} out  $${c.cost_usd.toFixed(4)}`);
console.log(`  TOTAL  $${state.job.cost_usd.toFixed(4)} of $${state.job.cost_cap_usd.toFixed(2)} cap`);
console.log(`\nJob folder: ${state.folder}`);
console.log(`Test run possible: ${state.testable.ok ? `yes (${state.testable.trigger} trigger), ${state.payloads.length} sample payloads` : `no: ${state.testable.reason}`}`);
if (state.job.status !== "done") process.exit(2);

// ---------- 3. push to n8n ----------
try {
  const pushed = await api("POST", `/api/jobs/${jobId}/push`);
  console.log(`\nPushed to n8n (switched off): ${pushed.url}${pushed.errorUrl ? `\nError workflow: ${pushed.errorUrl}` : ""}\nRead back and matches: ${pushed.verified}`);
  console.log(`Credentials to connect: ${pushed.credentialsToConnect.map((c: any) => `${c.placeholderName} [${c.credentialType}]`).join("; ")}`);
} catch (err) {
  console.log(`\nPUSH FAILED: ${err instanceof Error ? err.message : err}`);
}

// ---------- 4. exports ----------
const out = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-e2e-"));
for (const [name, url] of [["proposal.pdf", `/api/jobs/${jobId}/proposal-pdf`], ["package.zip", `/api/jobs/${jobId}/package`]] as const) {
  const res = await fetch(BASE + url);
  if (!res.ok) { console.log(`${name}: FAILED (${res.status}) ${await res.text()}`); continue; }
  const bytes = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(path.join(out, name), bytes);
  console.log(`${name}: ${bytes.length} bytes → ${path.join(out, name)}`);
}
console.log(`\nJOB_ID=${jobId}`);
