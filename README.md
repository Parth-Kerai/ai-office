# AI Office

A local web app for an AI automation agency. You describe a client's business problem by chat or voice. A team of AI agents, shown as cartoon characters in an office, turns it into an n8n automation package that you test and deliver. A tenth agent, Hana, watches the workflows already in your n8n and helps you fix them when they break.

The app runs only on your own computer (http://127.0.0.1:3000). Your keys stay in the `.env` file and are never shown, logged or uploaded.

All commands below are for **PowerShell** on Windows.

## Contents

- [What you get for each job](#what-you-get-for-each-job)
- [First-time setup](#first-time-setup)
- [Start and stop the app](#start-and-stop-the-app)
- [Daily use: one job from start to finish](#daily-use-one-job-from-start-to-finish)
- [Hana: when a workflow breaks](#hana-when-a-workflow-breaks)
- [Your settings](#your-settings)
- [What it costs](#what-it-costs)
- [Safety rules the app enforces](#safety-rules-the-app-enforces)
- [When something goes wrong](#when-something-goes-wrong)
- [Commands](#commands)
- [For developers](#for-developers)

## What you get for each job

Each job is saved in `projects\<client>\<job-id>\`:

| File | Written by | What it is |
| --- | --- | --- |
| `brief.md`, `brief.json` | Maya | The client's problem, in your words |
| `requirements.md` | Arjun | User stories, acceptance criteria, ROI estimate |
| `architecture.md` | Lena | The design, a flowchart and a node-by-node plan |
| `workflow.json`, `error-workflow.json` | Kai | The n8n workflow(s) to import |
| `build-notes.md` | Kai | What Kai built, his check of every step, and things he was unsure about |
| `you-must-do-this.md` | Kai | The short list of things only you can do, each with where to click |
| `test-plan.md`, `test-payloads\` | Rosa | Automatic checks, test cases and sample data |
| `test-results.md` | Rosa | Pass/fail from real test runs in your n8n |
| `security-review.md` | Omar | Security and privacy findings |
| `setup-guide.md`, `handover.md`, `video-script.md` | Priya | Documents for the client |
| `proposal.md`, `proposal.pdf` | Leo | The proposal, with your prices |
| `job-log.json` | Sam | Everything that happened, with cost per agent |

The package is a strong, checked starting point. Before you deliver it you still connect the client's real accounts in n8n and run the tests.

## First-time setup

You need Node.js 20 or newer, Git, and an n8n instance (n8n Cloud or your own). Check Node with:

```powershell
node --version
```

1. Open PowerShell in the project folder and install the packages:

   ```powershell
   cd "C:\Users\Asus\OneDrive\Desktop\muti-agent"
   npm install
   ```

2. Create your settings file from the example, then open it:

   ```powershell
   Copy-Item .env.example .env
   notepad .env
   ```

3. Fill in the values after the `=` signs and save:

   | Line | Where to get it |
   | --- | --- |
   | `ANTHROPIC_API_KEY=` | console.anthropic.com → API Keys. Add credit under Billing and set a monthly limit. |
   | `N8N_BASE_URL=` | Your n8n address, for example `https://yourname.app.n8n.cloud` |
   | `N8N_API_KEY=` | In n8n: Settings → n8n API → Create an API key |
   | `N8N_MCP_TOKEN=` | In n8n: Settings → Instance-level MCP → Enable MCP access (once) → Connect → the "API key" tab → copy the token (n8n shows it in full only once). Used by the self-fix work: real lookups, step checks and [TEST] runs without clicking. Check it with `npm run check:mcp`. |
   | `OWNER_TEST_EMAIL=` | Your own email. Test runs only ever send email to this address. |
   | `TEST_SHEET_ID=` | The long code in the address of a Google Sheet you keep for tests. Each job gets its own tab in it, created for you. |
   | `OPENAI_API_KEY=` | Optional. Not used yet. |

4. Check the keys work (values are never printed):

   ```powershell
   npm run check:keys
   ```

5. Download your n8n's API description, so the app only uses fields your n8n version accepts:

   ```powershell
   npm run n8n:openapi
   ```

## Start and stop the app

```powershell
cd "C:\Users\Asus\OneDrive\Desktop\muti-agent"
npm run dev
```

Open http://127.0.0.1:3000 in Chrome or Edge. To stop the app, press `Ctrl+C` in that PowerShell window.

Changes to `.env` are picked up while the app runs. After changing a file in `config\`, stop and start the app.

## Daily use: one job from start to finish

1. **Start a job.** Click **+ New** in the left sidebar. Type the client's problem in the chat at the bottom, or use the 🎙 button (tap to start, tap to stop, or hold while you speak; English, Hindi or Gujarati). Voice needs Chrome or Edge.
2. **Answer Maya.** She asks at most three questions at a time, then writes the brief.
3. **Approve the brief.** Click **View brief**, then **Approve brief**, or tell Maya what to change.
4. **Let the team work.** Arjun writes the requirements and Lena designs the workflow. The bottom bar shows who is working. You can close the tab; work continues.
5. **Approve the architecture.** Click **View architecture**, then **Approve**, or **Request changes** and say what to change. Sam sends your request to the right person.
6. **Build and checks.** Kai builds the workflow and Rosa reviews it, up to three rounds. Kai first checks every step himself, in code and for free: no value left unfilled, one of your real saved logins on every step that needs one, no step switched off without a reason, and every channel, database, sheet and field really there in the connected account (this needs `N8N_MCP_TOKEN` in `.env`; without it only the build itself is checked). What he can fill in from your real lists, he fills in (at most two extra passes). What only you can do is listed under "You must do this" in his panel, with where to click. If the workflow checks a secret in its webhook address, the office makes that secret itself (letters and numbers only, so it works inside a web link) and Kai's notes show the full address to paste (`.../webhook/<path>?token=...`); you never have to type a secret. For n8n's own data tables Kai lists every table the workflow needs: its name, its exact columns and its first rows. The office makes a missing one when you save the workflow to n8n (see step 8).
   - **Test and fix (finished jobs, Rosa's panel in both offices).** Press "Test and fix" and the office runs every test in n8n by itself, on a switched-off [TEST] copy; you no longer click "Execute workflow" for each test. The first time for a job it asks you two things: may tests write clearly fake records, marked [TEST], into the real place, and which channel message steps should send test messages to. If a test fails, the office first checks the step where it went wrong (free): what the run shows, n8n's own definition of that step, and the real data in the connected app through the step's login (does the channel, sheet, table or column exist, and what can the login see). Rosa then says the true cause from those facts, Kai fixes the build, the same [TEST] copy is updated, and the test runs again: at most 3 fixes per test. Rosa's report lists what was checked. It stops and gives you the exact clicks when only you can fix something (a sign-in, an account or workspace, a permission, a payment). Running tests is free; reading a failed run and fixing cost money, with a limit of US$1.50 per job inside the job's cap. The tests never touch your real workflow. It works for any trigger: the office fills in a Form Trigger with the sample data, sends a Chat Trigger a message, and starts a Schedule or Manual trigger directly. For an app's trigger (a new email, a new row, a new message) it cannot make the app fire, so sample data stands in for the trigger and every step after it runs for real; the report then says the trigger itself was not tested and gives you one test to do by hand. A workflow that stops and waits for a person (a second form page, "send and wait for approval") is not run at all: the report says so, with one hand test. Before the first test Kai's check runs again against your n8n (free), so a sheet or table you created after the build is found; Kai is only asked, and paid, when the check found something new. The check also reads the real columns of a sheet, table or database through your login and compares every mapped column with them: an empty mapping, a column that does not exist and a missing "column to match on" go back to Kai with the real column names.
   - **When a change or a fix fails.** The job never keeps a build that failed: if "Fix or change this job" does not pass Rosa's review, or three fixes do not make a test pass, the workflow is put back as it was before (the attempts stay in Kai's history). If the job's build has not passed its tests, "Push to my n8n" asks you first and the bar says so beside "Download package". If the testing limit of US$1.50 is used up, the card offers "Add US$1.00 to the testing limit". If the app was stopped while tests were running, the card says so and you simply press "Test and fix" again.
   - **"Can't do yet".** What "Test and fix" could not handle is not hidden: a step left off for safety, a trigger it had to fake, an error path no test can cause, a workflow that waits for a person. Each is counted on a list the office keeps itself, with a suggested upgrade, in the section "Can't do yet" of `docs\PROGRESS.md`; Rosa's report of a go names the ones that go met. Run `npm run cant-do` to see the list. The office only ever rewrites that one section of the file.
   - **Lessons.** Every cause the office finds and fixes is kept as a lesson with Hana, in words that fit any app: what Kai's check finds before a test, what the "Test and fix" loop fixes, and what only you could fix. Kai is given the lessons for the kinds of step in the plan before every build, and Rosa before every review and every debug, so the same mistake is not made twice. A few lessons the office knows by heart (a table, a file or a login left empty, steps switched off with no reason, a secret that breaks a web link, a table another workflow uses); `npm run lessons` puts them into Hana's list, and is safe to run again.
   - **Finish line.** When every test passes, the same card shows "Finish line": the tested build goes into the job's real workflow in n8n, with your saved logins, and you get a short go-live list (also saved as `go-live.md`): the address to paste (with its secret), switch it on yourself, and one real test to do. The office never switches a workflow on. If the real workflow is already switched on, or you changed it in n8n by hand, nothing is changed until you press "Apply anyway"; the card first tells you what would change, including a webhook address that would change. A backup is saved before any change, and "Roll back" puts the old workflow back. If the job has no real workflow in n8n yet, "Create the real workflow in my n8n" makes it, switched off. Then Omar reviews security, and Priya and Leo write the documents and the proposal. If Kai and Rosa can't agree, you choose: deliver as is, or give Kai guidance.
7. **Answer questions.** If a character shows "waiting for you", the bottom bar shows their question. Type your answer there.
8. **Push to n8n.** When the job is done, click **Push to my n8n**. The workflow is uploaded switched off, and you get a link. The app never switches a workflow on.
   - **Everything is filled in first.** Just before it saves, the office checks every step against your n8n once more (free). It looks up every data table, file, folder, sheet and channel by name and fills in the real ID, and chooses your saved login for each app, with the right login type. A data table of n8n's own that the workflow needs and that does not exist yet is made now, with the exact column names and first rows. This works for older jobs too: where Kai's build has no list of its tables, the office reads a table from the workflow's own steps, when they name every column and say what kind it is (text, number, yes/no or date). A table that another workflow already uses is never taken, even when the name fits: the job gets a table of its own. Kai's card lists the job's tables and says what was made and filled in.
   - **Nothing is saved half empty.** If something is still open after that check (an empty setting, a stand-in, a file that does not exist, an app you have no login for), the workflow is not saved. Kai's card shows the list under "Still open", each with the exact clicks. Do them and press **Check again** (free; it only reads your n8n), then save. To save the workflow as it is, answer yes to the question ("Save anyway"); the office never does that by itself.
   - **What the office cannot make.** It makes n8n's own data tables only. A Google Doc, a sheet, a folder or a channel that does not exist is yours to make; "Check again" fills it in once it is there. A data table is yours to make only when the workflow does not say exactly what it is (a column without a kind, for example): the office never guesses a column. It is then one line on the list for all the steps that use it, saying what is missing and which columns to make. If you have two logins for one app and the job does not say which, it goes on the list for you to choose; the office never guesses.
   - **Create missing tables.** When "Check again" finds a data table the office can make, Kai's card shows **Create missing tables** (in both offices). It asks first, and shows each table's exact name and every column with its kind (text, number, yes/no or date). After your yes it makes exactly those tables in your n8n, then checks every step again by itself and fills each new table into every step that uses it. It only makes new tables: it never changes, renames or deletes a table or a column, never reads a row, and saves no workflow. A workflow you pushed earlier stays as it is in n8n: press **Push again** afterwards to get the filled-in one there. If your n8n changed since you were shown the list, nothing is made and you are asked to press "Check again". It is free. Where a table of that name exists but lacks columns the workflow needs, the question names them: the office never changes that table, so a yes makes the job a table of its own, and a no leaves you to add the columns by hand and press "Check again".
9. **Test it.** Click **Test run**, then **Upload [TEST] copy**. Open the link, click **Execute workflow** in n8n, then press **Send** next to a test in the app. You get PASS or FAIL for each test. Repeat "Execute workflow" then "Send" for each one. Run **happy-path first**: it prepares the job's tab in your test sheet (named like `TEST bright-smile-dental 2cb9`) with the right header and clears old test rows.
   - **A [TEST] copy is not your real workflow.** A note at the top of the copy says so, and what differs. The copy keeps your saved logins, so its steps can run. It starts in one place only: every other entry point (a second webhook, a form, a schedule) is switched off, and so is every step that could reach real people or change real data. Each of those steps says why, on the step itself. A step that changes another app's data runs only if you allowed test records for this job, and a message step only to the test channel you named; "Test and fix" asks both once per job. To use every entry point, push the real workflow; do not switch a [TEST] copy on for daily use.
   - **Test tables.** In a [TEST] copy the Data Table steps use tables of their own, named like `[TEST] Orders`, never your real tables. The office makes them, and empties them before a test so every test starts clean. The card, the test results and Rosa's report list them. The office never deletes a table: when you no longer test the job, delete them yourself in n8n (the "Data tables" tab of your project).
   - **If a [TEST] copy was switched on after all,** or another workflow uses one of its test tables, the office notices before it empties anything. From then on that table may hold real data: the office never empties it or tests with it again, the next copy gets a new test table, and the card tells you not to delete the old one while that workflow needs it.
10. **Deliver.** Click **Download package** for a zip of everything, and **Proposal PDF** → **Export as PDF** for the proposal.
11. **Fix or change a finished job (both offices).** Under a finished job's buttons, click **Fix or change this job**, type what is wrong or what you want changed, and press **Start: change, review and test**. Kai changes his build with your note and keeps the rest as it is, Rosa reviews it and writes her tests again (at most three rounds), and then "Test and fix" runs by itself. You need no command for this. Good to know:
    - It costs money: a change is usually US$0.20 to $0.50, plus what "Test and fix" needs when a test fails. It counts toward the job's cost cap.
    - Your real workflow in n8n is only changed at the finish line, by its rules: if it is switched on, or you changed it by hand, nothing is changed until you press "Apply anyway".
    - If Rosa's review does not pass after three rounds, no test runs and the bar says why. If the changed build has a new step that would write somewhere or send a message, the office asks you about it first (Rosa's panel, "Test and fix").
    - The security review, the guides and the proposal are not redone, so they may describe the old build. Your note is kept with the job and Kai sees it on every later change.
    - It is for fixes and changes to the same process. For a different process, start a new job.
12. **Delete a finished job (both offices).** Click **Delete…** under a finished job's buttons. Nothing is deleted yet: the office first shows you what would happen, and you choose:
    - **From the office only.** The job, its chat, its documents in the office, its costs and its log are removed. If it was the client's only job, the client leaves the list too. Nothing is touched in n8n. Hana keeps watching those workflows, as "Not built by the office".
    - **From the office AND n8n.** The office lists exactly which workflows it would remove: the ones it made for this job (the pushed workflow, its error workflow, the [TEST] copy, earlier pushes), each with its name, whether it is switched on, when it was last changed, and whether you changed it since. Your real workflows are **archived**, not deleted: in n8n, show archived workflows and choose "Unarchive" to bring one back. Only a switched-off [TEST] copy is deleted for good. A workflow the office did not make for this job is never on the list. You are asked "Are you sure?", and if a workflow is switched on you get a second, separate warning, because archiving switches it off at once.
    - A backup is always saved first, in `backups\deleted-jobs\<date>-<client>-<job>\`: a copy of the whole database, each n8n workflow as a file, and the job's folder (moved there, not erased). The file `HOW-TO-BRING-IT-BACK.txt` in it says how to undo.
    - If n8n refuses one workflow, the office stops: the job stays, and the message says what was and was not removed.

Click any character at any time to read their latest work, see their history, or chat with them about the job. Chat answers questions; to change their work, use **Request changes** at an approval step. Click **Sam** for the job log and the cost per agent.

### Teaching Kai your style

In **Settings → Kai's examples**, click **Show my n8n workflows** and **Import** one you built and trust. Kai can then use its node types and copies its parameter style. Passwords and tokens are removed before the copy is saved, and the files stay out of git.

## Hana: when a workflow breaks

Hana sits on the left side of the office, above Maya. The light above her desk is **green** (all good), **amber** (warning) or **red** (a switched-on workflow is failing). She checks your n8n every 2 minutes while the app is running. Checking is free. When you start the app she first catches up on the runs that happened while it was closed.

**What she watches.** Every workflow in your n8n: switched on or not, `[TEST]` copies, built by the office or by you. And every kind of run: live runs, the test runs you start by hand, retries, and runs of sub-workflows and error workflows. Each card says **Live** or **Test run** (or **Not switched on** for a setup problem in a workflow that isn't published).

**What she catches.** Nothing below is written for one app. She reads n8n's own error texts, step types and logins, so any app n8n supports is covered:
- failed runs, traced back to the step that really caused them (a "Stop and Error" step only reports; the card names the earlier step)
- steps that are switched off but sit on the path the data takes
- errors hidden by "continue on fail"
- runs that finish without errors but where nothing happened (using Rosa's test plan when the office built the workflow), and AI steps that answered nothing
- saved logins that are missing, expired, revoked or deleted, and steps with no login attached
- values never filled in (`REPLACE_WITH_...`, example IDs, an empty chooser)
- usage limits (429 and the like), wrong IDs, and "signed in but not allowed" problems
- links to sub-workflows or error workflows that were deleted or archived
- switched-on workflows that stopped running, and schedules that look wrong
- runs that are stuck, waiting too long, or far slower than usual
- switched-on workflows with no error workflow
- webhooks: a test address used for real, a path nothing listens on, two webhooks on one address, no secret header

**Three colours.** Red: a switched-on workflow is failing. Amber: a warning. Blue: advice about how a workflow is set up. Blue cards are listed apart under "Advice" and never change the light.

1. Click Hana. Each problem is a card: workflow, step, what went wrong in plain English, when, how often, and how serious. The same problem seen again adds to the count on its card; it does not make a new card. **Check now** looks again straight away. A card closes by itself when the next run is clean.
2. Open a card and click **Diagnose**. Hana reads the workflow and the run and explains the cause (this uses the AI, a few cents; the card shows the cost). A switched-off step needs no AI, so that diagnosis is free. If she has solved something similar before, that lesson is shown first. She first checks the failing step, for free: what the run shows, n8n's own definition of that step, and the real data in the connected app through the step's saved login (does the channel, sheet, table or column exist, and what can the login see). She must explain from those facts, and the card lists them under "What Hana checked first". When the app says "not found" and the thing is not among what the login can see, she says so without the AI (free) and teaches you where to look: the account behind the login, sharing, or a name that does not exist there. This works for any workflow in your n8n, also ones the office did not build.
3. Pick a mode:
   - **Teach me**: numbered steps saying where to click, what to change and why. **Read the steps aloud** speaks them in English, Hindi or Gujarati. After you make the change in n8n and run the workflow once, click **Did it work?**
   - **Fix it for me**: Hana changes a copy named `[TEST] ...`, never your real workflow. Open the copy in n8n, click **Execute workflow**, then **Run test** here. You see a before/after table and PASS or FAIL. Only after a PASS can you click **Approve: apply to my workflow**. If the workflow is switched on, the fix is live straight away. **Roll back** puts the old version back.
4. **Known / ignore** puts a card away for good, even if the problem is seen again. **Reopen** (under "Closed, known and ignored") brings it back.

**AI called by HTTP Request.** If a workflow asks an AI model for an answer with a plain HTTP Request, Hana shows a blue card: use n8n's AI nodes instead. Workflows the office builds now always do (see "AI steps" under Safety rules).

**Switching a step back on.** If the cause is a step that was switched off, Hana can switch it back on for you, with the same test, Approve and Roll back as any other fix. She will not do it when the step has no saved login (it would only fail), when it is a trigger, or in a `[TEST]` copy for a step the office switched off on purpose (in a test copy, every step that could message real people or change another system is switched off; an HTTP call that is not a plain read counts as one).

**Many clients.** Hana watches every workflow the office has built and pushed to n8n, plus anything else in your n8n. Each card shows the client and job it belongs to. Use the **Client** and **Job** dropdowns at the top of her panel to see one client or one job at a time.

**Every kind of build.** For an AI agent she names the part that failed (its chat model, memory or a tool). For a step that runs another workflow she points you to that workflow's own card. If an error workflow is broken she tells you whose failures are going unnoticed. She also warns you ("Broken link") when a switched-on workflow points at a workflow that was deleted or archived.

**She passes work to the team.** You see it on the card under "Handed to the team", and in that agent's panel under "From Hana":
- **Omar** gets every saved-login problem, with the other workflows that use the same login.
- **Lena and Kai** get anything that needs a redesign instead of a setting change. **Start redesign job** (on Hana's card, and in Lena's and Kai's "From Hana" list) creates a new job for that client, gives Maya the brief in that job's chat, and opens the job. Maya answers with her questions (one short reply, a cent or two). From there it is a normal job. Pressing the button again opens the same job.
- **Priya** is asked to update that client's guides after a fix changed their workflow.
- **Sam** shows open problems client by client.

**Lessons carry over.** What fixed a problem for one client is shown first when another client's workflow has the same kind of error on the same kind of step.

What Hana will not fix for you: expired logins, usage limits, and outages at another service (only you can sign in again or raise a limit), and workflows that don't start with a Webhook or Manual trigger, which includes sub-workflows and error workflows (they can't be tested safely). For those she teaches you the steps.

## Your settings

| File | What you set there |
| --- | --- |
| `.env` | Keys, your n8n address, your test email and test sheet |
| `config\pricing.ts` | Your currency, setup-fee tiers, monthly care plan and payment terms. Leo never invents a price. |
| `config\agency.ts` | Your agency name and contact line for the proposal PDF |
| `config\test-run.ts` | Which of your n8n credentials a [TEST] copy uses, by name |
| `config\models.ts` | Which Claude model each kind of agent uses |
| `agents\*.md` | Each agent's instructions |

After you change prices, open Leo's panel on a job and click **Redo proposal** if its setup fee shows "to be confirmed".

## What it costs

You pay Anthropic for the AI calls. A full job has cost between about US$0.85 (a simple workflow) and US$1.70 (the dental-clinic test with reminders) in tests; a chat message with an agent costs a cent or less. Each job has its own cost cap. A new job starts at US$10.00; to change that, open Settings (in the 2D office, or the gear in the 3D office), go to **Spending cap for new jobs**, type an amount from US$1 to US$50 and press **Save**. It applies to jobs you start after saving; jobs that exist keep their cap. When a job reaches its cap, the job pauses and the bottom bar offers **Raise cap and continue** (US$2 more each time, up to US$50). The US$1.50 testing limit of "Test and fix" is separate. The top bar shows the cost so far, and Sam's panel shows it per agent.

n8n hosting and any apps the workflow uses are separate.

## Safety rules the app enforces

- It only listens on your own computer (127.0.0.1) and sends no usage data anywhere. It also only answers requests that are addressed to your own computer (127.0.0.1 or localhost), so a web page you happen to visit cannot read a job or press a button in the office.
- Keys come only from `.env`. Settings shows "Set" or "Not set", never the value.
- It never switches a workflow on in n8n. The code has no function that could.
- It changes a workflow that already exists in n8n in one case only: you clicked Approve on a fix from Hana that passed its test. The old version is saved first, and Roll back restores it. Nothing is ever deleted.
- It never creates or changes an n8n credential. It only reads their names.
- Data tables: when you save a workflow, or say yes to "Create missing tables", the office can make one of n8n's own data tables that the workflow needs, and write its first rows. It makes exactly the tables you were shown, or none. It never changes, renames or deletes a table or a column, never reads a row, and never deletes a table. The only rows it ever removes are those of its own `[TEST]` tables, before a test, and only while nothing but the job's own switched-off test copy uses the table.
- It never saves a workflow to n8n while a setting is still empty, unless you said yes to exactly that list.
- A secret the office makes for a webhook is letters and numbers only. It is put into the workflow only where the workflow leaves the office; no AI is ever sent it.
- AI steps: a workflow the office builds calls an AI model (Gemini, OpenAI, Anthropic and others) with n8n's own AI nodes (a Basic LLM Chain or AI Agent with a chat model) and your saved AI login, never with a plain HTTP Request. Lena plans it that way, Kai builds it that way, and Rosa's automatic checks reject a build that does not. In a `[TEST]` copy your login named "Google Gemini(PaLM) Api account" is attached to a Gemini chat model for you (the names are in `config/test-run.ts`).
- It deletes only its own test copies: workflows whose name starts with `[TEST]`. "Delete from the office AND n8n" can also **archive** (never delete) the workflows the office made for that one job, after showing you the exact list and asking; a backup is saved first.
- Kai may only use node types listed in `knowledge\n8n-node-catalog.json`, which comes from your own n8n.
- Workflows contain no passwords or tokens, only credential placeholders.
- In every test copy, a step that sends something to a person (a message, an SMS, a post, an email from any app other than Gmail and Send Email) is switched off unless you named a test channel for it; this is told from what the step does, so it also covers apps the office has never seen. A step that runs another workflow, or a command, is always switched off in a test.
- Test runs by hand: only workflows that start with a Webhook or Manual trigger; every email goes to your own address; a message step runs only to the test channel you named for the job, and a step that changes another app's data only if you allowed test records; Google Sheets nodes use only that job's own tab in your test sheet; Data Table steps use only that job's own `[TEST]` tables. Every step that is switched off says why on the step. The app re-checks all of this in n8n before every test.

## When something goes wrong

| What you see | What to do |
| --- | --- |
| The page doesn't load | Start the app again with `npm run dev`. If it says the port is in use, the app is already running: just open the address. |
| "The team isn't working right now" | The app was restarted in the middle of a job. Click **Continue the job**. |
| "Paused: this job reached its cost cap" | Click **Raise cap and continue**. |
| An agent "hit a problem" | Read the message, then click **Try again**. |
| Keys rejected | Run `npm run check:keys`. It says which key failed and how to fix it. |
| The mic shows a red message | The message says what to do. The code in brackets, such as `(not-allowed)`, names the problem. |
| Test says "Test sheet header mismatch" | The job's tab has different columns than the workflow expects. Run the happy-path test: it resets the tab. |
| Test says "n8n isn't listening" | In n8n, click **Execute workflow** on the [TEST] workflow, then press **Send** again within about two minutes. |
| "Not saved to n8n: ... still open" | Open Kai's card: "Still open" lists each thing with the clicks. Do them, press **Check again**, then save. Or answer yes to save the workflow as it is. |
| "Nothing was made: what the office would make now is not exactly what you were shown" | Your n8n or the workflow changed after the last check (a table of that name appeared, for example). Press **Check again**, read the list once more, then press **Create missing tables**. |
| "Test not sent. The data table ... is now used by ..." | A [TEST] copy was switched on, or another workflow uses its test table, so the office left the table alone. Press **Replace with a fresh [TEST] copy**: it gets test tables of its own. Do not delete the old table while that workflow needs it. |
| A step in a [TEST] copy is switched off | Read the note on the step: it says why. That is the test copy's safety, not a fault in your real workflow. |
| "Export as PDF" fails | The app uses Microsoft Edge or Google Chrome to make the PDF. Click **Preview**, then press `Ctrl+P` and choose "Save as PDF". |
| Push to n8n fails with "additional properties" | Your n8n version changed. Run `npm run n8n:openapi` and tell the developer. |

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the app at http://127.0.0.1:3000 |
| `npm run check:keys` | Test the keys in `.env` without showing them |
| `npm run check:mcp` | Test the office's connection to n8n's MCP access (free, reads only). Add `-- --run-test` to also start one throwaway [TEST] run; that creates and deletes one [TEST] workflow in your n8n |
| `npm run check:triggers` | Test that the office can start a [TEST] run for every kind of trigger: a form, a chat, a schedule, and an app's trigger faked with sample data (free). It creates five throwaway [TEST] workflows in your n8n, runs each once and deletes them; the only step with a login reads your mailbox's label names |
| `npm run check:delete` | Test that "Delete" keeps its rules in your real n8n (free). It works on a scratch copy of the database and four throwaway workflows named `[TEST] Delete check (throwaway)`, which it deletes again. No real job or workflow is touched |
| `npm run backup` | Save a dated copy of the office database into `backups\` and check it, and say which automatic daily copy is the newest. Safe while the office is running. The office also saves one copy a day by itself, the first time you use it that day, into `backups\daily\`; nothing is ever removed from there. Your live database is kept outside OneDrive (see "For developers"), so this is how a copy gets into OneDrive |
| `npm run cant-do` | Show the office's "Can't do yet" list (what it could not handle, how often, and a suggested upgrade for each) and bring its section in `docs\PROGRESS.md` up to date. Free |
| `npm run lessons` | Put the lessons the office knows by heart into Hana's list, in words for any app (a table, file or login left empty, steps switched off with no reason, a secret that breaks a web link). Free; nothing is sent anywhere, and a lesson that is already there is not saved twice |
| `npm run drill -- --job <job id> --fault <tab, test-sheet or field> --budget 0.50` | A fault drill for "Test and fix". It breaks one thing on purpose in a scratch copy of the office and lets the real loop find, explain and fix it with your real n8n and the real AI. It costs money (US$0 to about $0.20 per drill; `--budget` is the most it may spend). Your real job and real workflow are not touched; it makes one [TEST] copy in n8n and deletes it. Wait a minute or two between drills |
| `npm run proof:autofill` | The proof that a build reaches n8n with everything filled in. Kai builds one small made-up job for real; the office saves it to your n8n as a switched-off [TEST] copy exactly as the "Upload [TEST] copy" button does, reads it back, checks every step (its table, its login, the reason on every switched-off step, the secret) and deletes the copy again. It costs money (US$0.20 on 2026-12-08, more when Kai needs a second round; it never spends more than US$1.00, or less with `-- --budget 0.60`). It leaves two data tables in your n8n, named at the end, because the office never deletes a table: delete them by hand. It works on a scratch copy of the database; no job or workflow of yours is touched, and nothing is run or switched on |
| `npm test` | Run the automated tests |
| `npm run typecheck` | Check the code for type errors |
| `npm run build` | Build the app for `npm start` |
| `npm run n8n:openapi` | Download your n8n's API description (read-only) |
| `npm run smoke:maya` | Try Maya against the real AI, without touching your data (about US$0.02) |
| `npm run smoke:pipeline` | Try the whole team on a sample job, without touching your data (about US$0.85) |
| `npm run e2e:dental` | Full end-to-end test through the running app with the dental-clinic sample brief. Creates a real job and an inactive workflow in your n8n (about US$1.25 to US$1.70). |
| `npm run rebuild:job -- <job id>` | Kai rebuilds the workflow of a finished job and Rosa checks it again (about US$0.30 to US$0.60, under the job's cost cap). Nothing is pushed to n8n; use "Push again" afterwards. The security review, guides and proposal are not redone. |

## For developers

### The code on GitHub
The code is kept in a private GitHub repository, `Parth-Kerai/ai-office`. Only the code goes there: your keys (`.env`), the database, the `backups` folder and the job folders in `projects` never leave your computer. After an update has been committed, send it to GitHub with:

```powershell
git push
```

A new tag needs one more line: `git push origin --tags`. The first time, a GitHub window asks you to sign in; after that it is remembered. To see whether anything is waiting to be sent: `git status` (it says "Your branch is ahead of 'origin/main'" when there is).


- Stack: Next.js 16 (App Router), TypeScript, Tailwind v4, SQLite (better-sqlite3), `@anthropic-ai/sdk`, Zod, Vitest. The database is the file named by `DB_PATH` in `.env` (on this computer: `%LOCALAPPDATA%\AIOffice\ai-office.db`, outside OneDrive on purpose, because syncing can lock or damage a database that is being written to); without `DB_PATH` it is `data\ai-office.db` in the project. Back it up with `npm run backup`.
- `CLAUDE.md` holds the project rules. `docs\SPEC.md` is the original specification and `docs\PROGRESS.md` is the build log with every decision.
- Pipeline order is in `lib\orchestrator.ts`; allowed stage changes are in `lib\job-state.ts`. Every agent returns structured output validated by a Zod schema in `lib\schemas\`.
- `lib\n8n-client.ts` is the only code that talks to n8n. Its accepted fields come from `knowledge\n8n-openapi.yml`.
- The 3D office (plan: `docs\SPEC-3D.md`) is at http://127.0.0.1:3000/preview/office while the app runs. The classic 2D office is the default; choose the 3D office under Settings, "Office view". It shows your real jobs ("Live": who is working, who has the job folder, cost, Hana's status, and the newest runs in your n8n on a wall screen) and only reads them; "Sample" shows made-up data, including a sample job that walks through the building at no cost. In Live you can already start a job ("New job"), chat with Maya and approve her brief, chat with the other agents, and switch jobs on the jobs board (click the job's name at the top, or the board on the wall behind Maya). "Follow the job" (top right, or the F key) lets the camera stay with whoever has the job folder; "Whole floor" or a click on a room turns it off. Each agent's panel shows their real document and history, and the buttons you know from the 2D office: approve or request changes (in the bar above the row of faces), answer a question, raise the cost cap, push to n8n, the [TEST] copy and its tests, the proposal PDF, and the package download. Hana's panel (click Hana) has her cards, “Fix it for me” and “Teach me”, as in the 2D office. The settings are behind the gear at the top right and in the cabinet in Sam's office. Under “Office view” (there, or on the 2D Settings page) you choose which office the app opens in: the classic 2D office (the default), the 3D office, or Automatic (3D, or 2D by itself when this computer is slow). The normal 2D office stays the default screen. Its code is in `components\studio\`, `lib\studio\` and `app\preview\office\`.
