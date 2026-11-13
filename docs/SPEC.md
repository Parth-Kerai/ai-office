# AI Office: original spec (as pasted by the owner, 2026-11-11)

Recovered from the first session's transcript on 2026-11-12. This is the source of truth for what each phase covers.

You are the lead engineer building "AI Office": a local web app for my AI automation agency. I describe a client's business problem by chat or voice. A team of AI agents, shown as original cartoon characters in a 2D open-plan office, turns it into a production-ready n8n automation package that I test and deliver to the client. You handle the setup too. I will only add the API keys myself.

PHASE S: SETUP (do this first, before any app code)
1. Check my machine. I'm on Windows and use PowerShell, so give every command for PowerShell. Check: Windows version, Node.js (need 20 or newer; 22 LTS preferred), npm, Git for Windows, Docker Desktop (running, with WSL 2), winget. For anything missing, give me the exact install command or download link, then wait for me to say "done".
2. Start n8n in Docker if it isn't already running:
   docker volume create n8n_data
   docker run -d --name n8n --restart unless-stopped -p 127.0.0.1:5678:5678 -v n8n_data:/home/node/.n8n docker.n8n.io/n8nio/n8n
   Wait until http://localhost:5678 responds. Then tell me to open it in my browser and create my n8n owner account.
3. Run git init. Create .gitignore (.env, node_modules, /projects, *.db, .next). Create .env.example and .env with these lines and empty values:
   ANTHROPIC_API_KEY=
   N8N_BASE_URL=http://localhost:5678
   N8N_API_KEY=
   OPENAI_API_KEY=   (optional, can stay empty)
4. STOP and give me a short checklist:
   - Anthropic key: console.anthropic.com > API Keys > Create Key. Add credit under Billing and set a monthly spend limit.
   - n8n key: http://localhost:5678 > Settings > n8n API > Create an API key.
   - Optional OpenAI key: platform.openai.com > API keys (only for better voice transcription).
   - Then run: notepad .env  and paste the keys after the = signs, save, and type "keys added" here.
   Never ask me to paste keys into this chat, and never print, log or commit them.
5. After I type "keys added": write scripts/check-keys.ts (npm run check:keys). It reads .env and tests each key without printing it: one tiny Anthropic call with claude-haiku-5-5, and GET {N8N_BASE_URL}/api/v1/workflows?limit=1 with header X-N8N-API-KEY. Print OK or FAILED with a plain-English fix. Run it. Continue only when the required keys pass.
6. Create CLAUDE.md with the project rules below, show me a short build plan, and wait for my "go".

TECH STACK (propose changes only if there is a strong reason)
- Next.js (App Router) + TypeScript + Tailwind, a single app, served on 127.0.0.1 only. I'm on Windows: keep npm scripts cross-platform (use cross-env where needed) and prefer packages with prebuilt Windows binaries.
- Anthropic TypeScript SDK (@anthropic-ai/sdk) for all agents. Keep model names in config/models.ts: "claude-sonnet-5-5" for workers, "claude-opus-5-5" for the Architect and the Office Manager, "claude-haiku-5-5" for cheap checks.
- SQLite (better-sqlite3 or Drizzle) for clients, jobs, messages, agent runs, token usage and cost.
- Server-Sent Events to stream each agent's progress to the UI.
- Voice input: push-to-talk mic button with a language picker (English, Hindi, Gujarati). Default: the browser Web Speech API (free; Chrome works best). If OPENAI_API_KEY is set, add a "High-quality voice" toggle that records with MediaRecorder and transcribes on the server with OpenAI speech-to-text. The transcript goes into the chat box so I can edit it before sending. Optional: read agent replies aloud with speechSynthesis (off by default).
- Zod for every structured agent output. Vitest for tests.

THE OFFICE (UI)
- A top-down 2D office drawn with SVG/CSS: desks, plants, a meeting table, a whiteboard. Original characters only: simple, friendly, distinct colours and shapes. No copyrighted characters or sprites.
- Each agent sits at a desk with a name tag and a status bubble: idle, thinking (animated dots), waiting for me, done, error.
- Clicking a character opens a side panel with their latest output (rendered markdown or a JSON viewer), their run history, and a chat box to talk to that agent directly.
- Left sidebar: clients and jobs. Bottom bar: the main chat with the Receptionist plus the mic button. Top bar: the current job's stage and its API cost so far in USD.
- A Settings page showing which keys are set (never their values) with a "Test keys" button, and an n8n "Test connection" button.
- Clean, modern, responsive. It should feel like a calm, real office, not a toy.

THE TEAM (each agent = a system prompt file in /agents/*.md + a Zod output schema)
1. Maya, Receptionist (intake). Chats with me until the brief is complete: business type, current manual process step by step, apps and accounts they use, trigger, volume per day, desired outcome, edge cases, who gets notified, data sensitivity, deadline, budget. Max 3 questions at a time. Output: brief.md + brief.json.
2. Arjun, Business Analyst. requirements.md with user stories, acceptance criteria, out-of-scope items, and an ROI estimate (hours saved per month x hourly cost, assumptions labelled).
3. Lena, Solutions Architect. Designs the workflow: trigger, each step, apps, the credentials the client must create, error handling, retries, logging, and whether parts need an n8n AI Agent node. Flags anything that cannot be reliably automated. Output: architecture.md with a Mermaid flowchart + a node-by-node plan.
4. Kai, n8n Builder. Turns the plan into a valid n8n workflow JSON (name, nodes, connections, settings). Uses only real node types from /knowledge/n8n-node-catalog.json (create it with common nodes and their typeVersion, and grow it from real workflows I import into /knowledge/examples). Never hardcodes secrets: credential placeholders and n8n expressions only. Every workflow gets error handling (an Error Trigger workflow, or continue-on-fail plus a notification step) and sticky notes explaining each section.
5. Rosa, QA Engineer. Runs deterministic checks in code first (valid JSON, unique node names, every connection points to an existing node, node types are in the catalog, no secrets in parameters, a trigger exists), then an LLM review against the acceptance criteria. Writes test-plan.md and sample test payloads. On failure, sends specific fixes back to Kai. Max 3 loops, then stops and asks me.
6. Omar, Security Reviewer. Checks personal-data handling, least-privilege credentials, rate limits, webhook authentication, and what happens if an API is down. Output: security-review.md with pass / fix items.
7. Priya, Documentation. setup-guide.md for the client (plain English, numbered: which accounts to connect, how to import, test, and switch it on), handover.md, and a 3-minute walkthrough video script.
8. Leo, Proposals. proposal.md: the problem, the solution, deliverables, timeline, what the client pays separately (n8n hosting, API usage), price from config/pricing.ts (setup fee tiers + monthly care plan), payment terms 50% upfront / 50% on delivery.
9. Sam, Office Manager (orchestrator). Runs the pipeline in order, passes each agent only the files it needs, handles retries and failures, keeps a job log, and tracks tokens and cost per agent.
10. Hana, the Fixer (added 2026-11-13, after Phase 6; not part of the job pipeline). Watches the owner's n8n workflows, finds problems, and either fixes them (with approval) or teaches the owner to fix them.
   - Detection (every 10 minutes + "Check now"): n8n API, workflows and recent executions. Flags failed executions, error nodes, and silent problems (an active workflow with no runs in its expected window, or runs that succeed but produce no output). Each issue is a card: workflow name, failing node, plain-English error, time, severity.
   - Diagnosis: reads the execution data and workflow JSON, explains the cause in simple beginner English, suggests a fix. Common cases: expired/missing credentials, quota limits (e.g. Gemini 429), wrong sheet/tab IDs, bad expressions, field mismatches.
   - Two modes per issue. "Fix it for me": never touch the live workflow directly; make a [TEST] copy, apply the fix, run it through the Test run system with Rosa's checks, show the before/after diff and the test result; only after "Approve" apply it to the live workflow; keep a backup for one-click rollback. "Teach me": step-by-step guide in simple English (where to click, what to change, why), read aloud on request (English/Hindi/Gujarati), and a "Did it work?" button that re-checks the workflow.
   - Safety: no live changes without the owner's explicit approval; never delete workflows or data; never activate a workflow automatically; respect the cost cap and show the cost of each fix; never expose API keys or credential secrets in the UI or logs.
   - Memory: each issue, cause and fix is saved as a lesson in SQLite; a similar issue shows the past lesson first.
   - UI: her own desk and panel with a status light (green all good, amber warning, red failure); Sam includes her open issues in his summary.
   - Follow-up (2026-11-14): the office builds many different AI agents and automations for many clients. Hana watches ALL workflows the office has built, linked to their client and job, with filters by client and job. She handles every kind of build: simple automations, AI agent nodes (LLM, memory, tools), sub-workflows and error workflows. She hands redesigns to Lena and Kai, sends credential-related fixes to Omar, asks Priya to update that client's guides, and gives Sam open issues per client. Lessons are tagged by error type and node type, so a fix learned on one client's workflow is reused for any client.
   - Upgrade (2026-11-13, the owner's words in short): "Only change Hana. Do not change how the other nine agents, the pipeline, test runs, push, packages or proposals work. If something outside Hana must change, ask me first." Reason: she missed a real failure. In "[TEST] Hana Test Cafe" the node "Ask Gemini for Reply" was deactivated and the run ended at "Stop - AI Reply Failed"; she skipped it because she ignored [TEST] workflows and manual runs.
     - Scope: every workflow (published, unpublished, [TEST] copies, office-built and the owner's own) and every execution mode (production, manual tests, retries, sub-workflows, error workflows). Cards are labelled "Live" or "Test run".
     - Every node and service n8n supports (AI models, CRMs, Slack, Notion, Airtable, Stripe, WhatsApp, Telegram, Gmail, Google Sheets, databases, webhooks, HTTP requests, and future ones): generic detection from n8n's execution errors, node types and credentials, with no extra code per service.
     - Catch: (1) failed runs including "Stop and Error" endings, always traced to the real upstream cause; (2) disabled nodes on the main path, before any run; (3) errors hidden by "continue on fail"; (4) silent problems (the run succeeded but the expected outcome didn't happen: message never sent, nothing saved, empty AI reply), using Rosa's test plan; (5) credentials missing, expired, revoked, or a node with none, for any service; (6) placeholders left in nodes (REPLACE_WITH_..., example IDs, empty required fields); (7) quota and rate limits from any service; (8) broken links to deleted or archived sub-workflows and error workflows; (9) published workflows that stopped running, and schedules that look wrong; (10) slow, stuck or waiting runs far longer than usual; (11) published workflows with no error workflow; (12) wrong IDs or access problems in any app; (13) webhook problems (wrong path, test URL used in production, missing secret header).
     - Behaviour: check every 2 minutes plus "Check now"; catch up on anything missed while the app was closed (a "last checked" marker per workflow); group repeats into one card with a count; auto-close a card when the next run succeeds; "known / ignore" per card; severity red/amber/blue. All existing safety rules stay.
     - Also: a fix may switch a deactivated node back on (test, approve, roll back as for any fix); a "Start redesign job" button on Hana's handoffs that only creates a new job (the normal pipeline is unchanged); tests for items 1-13, including the exact case and at least one non-Google service.
   - Follow-up (2026-11-13, the owner's words in short): no Header Auth exception for AI calls in test copies. "Fix it at the source: change Kai's rules so AI steps (Gemini, OpenAI, Anthropic, etc.) always use n8n's built-in AI nodes (e.g. Google Gemini Chat Model with a Basic LLM Chain or AI Agent) with my existing n8n credentials (e.g. 'Google Gemini(PaLM) Api account'), never a raw HTTP Request. Add this to Rosa's validator as a check, and to Hana as advice when a workflow calls an AI model via HTTP Request. Then rebuild the Hana Test Cafe job with this rule, upload a fresh [TEST] copy." Allowed changes: Kai, Rosa's validator and lib/test-run.ts only as far as needed. Also: show "Start redesign job" in Lena's and Kai's "From Hana" lists too, and put the brief into the new job's chat automatically.

PIPELINE + HUMAN GATES
- Maya -> (I approve the brief) -> Arjun -> Lena -> (I approve the architecture) -> Kai <-> Rosa loop -> Omar -> Priya + Leo in parallel -> job done.
- Each gate shows Approve / Request changes. My change requests go back to the right agent.
- Any agent can ask me a question; the job pauses and that character shows "waiting for me".

N8N INTEGRATION (public API at {N8N_BASE_URL}/api/v1, header X-N8N-API-KEY)
- "Push to my n8n": POST /api/v1/workflows with the validated JSON (only fields the API accepts), then GET it back to confirm it saved. Never activate it automatically. Show a link to open it in n8n.
- "Import my example": pick a workflow from my n8n, save it into /knowledge/examples, and update the node catalog. Kai uses these as examples.

OUTPUT FOR EVERY JOB
- Saved to /projects/<client-slug>/<job-id>/: brief.md, requirements.md, architecture.md, workflow.json, error-workflow.json (if separate), test-plan.md, test-payloads/, security-review.md, setup-guide.md, handover.md, proposal.md, job-log.json.
- "Download package" zips the folder. "Export proposal as PDF" button.

QUALITY RULES (put these in CLAUDE.md)
- Correctness over speed. Never invent n8n node types, parameters, API endpoints or prices. If unsure, the agent says so and asks.
- Every agent returns structured output validated by Zod; on a parse failure, retry once with the error, then surface it.
- Retries with backoff for API errors, timeouts on every call, and a per-job cost cap (default $2) that pauses the job.
- Secrets only from .env. Bind to 127.0.0.1. No telemetry.
- Unit tests for the validator, the orchestrator state machine and the n8n client. Run them after each phase.
- Ask me before any command that deletes files, changes system settings, or installs something globally.

BUILD PHASES. After each one: run the tests, start the app, tell me exactly how to try it, and wait for my "next".
- Phase S: setup (above).
- Phase 1: app skeleton, database, the office UI with all characters and status bubbles (fake data), the Settings page.
- Phase 2: main chat + voice button + Maya working for real, with streaming.
- Phase 3: all agents, the orchestrator, human gates, cost tracking.
- Phase 4: Rosa's validator, the n8n client, Push to my n8n, Import my example.
- Phase 5: job package export, proposal PDF, and a README with setup and daily-use steps.
- Phase 6: an end-to-end test with this sample brief: "A dental clinic gets appointment requests through a website form. Staff copy them into Google Sheets, then email the patient a confirmation and remind them 24 hours before. Automate this." Show me the full package and push the workflow to my n8n.

Start Phase S now.

