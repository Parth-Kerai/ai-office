import { describe, expect, it } from "vitest";
import { fieldFacts, fieldReads, investigateStep, investigationBlock, investigationLines, ownerStepsFromFacts } from "@/lib/investigate";
import type { N8nExecution, N8nWorkflowInput } from "@/lib/n8n-client";
import { evidenceText, explainRun, traceToCause } from "@/lib/self-fix/explain";
import { LISTS, fakeN8n, fixedBuild } from "./handover-fixtures";

/**
 * The investigation of one step after a run went wrong there (the owner's
 * rule of 2026-11-15): the real run, the step's settings as they ran, n8n's
 * definition of the step, and the real data in the connected app. Facts
 * only, free, read-only, and never a guess.
 */

type Out = Record<string, unknown> | "nothing" | { error: string } | { carriedOn: string };
function run(outcome: Record<string, Out>): N8nExecution {
  const runData: Record<string, unknown[]> = {};
  for (const [name, o] of Object.entries(outcome)) {
    if (o === "nothing") runData[name] = [{ data: { main: [[]] } }];
    // A step set to carry on after an error is marked as fine by n8n: its failure only shows in the item it hands on.
    else if (typeof (o as { carriedOn?: unknown }).carriedOn === "string") runData[name] = [{ data: { main: [[{ json: { error: (o as { carriedOn: string }).carriedOn } }]] } }];
    else if (typeof (o as { error?: unknown }).error === "string" && Object.keys(o).length === 1) runData[name] = [{ error: { message: (o as { error: string }).error } }];
    else runData[name] = [{ data: { main: [[{ json: o }]] } }];
  }
  return { id: "101", status: "error", data: { resultData: { runData } } } as unknown as N8nExecution;
}
const wf = () => fixedBuild().workflow as unknown as N8nWorkflowInput;
const stepOf = (w: N8nWorkflowInput, name: string) => (w.nodes as Array<{ name: string; parameters: Record<string, unknown> }>).find((n) => n.name === name)!;

describe("investigation: the fields a step reads, against what the run really had", () => {
  it("finds every field an expression reads, from the received item or from another step by name, and nothing in plain text", () => {
    const reads = fieldReads({
      a: "={{ $json.body.type }}",
      b: '=Hello {{ $json["Full Name"].trim() }}, {{ $json.items.length }}',
      c: "={{ $('Prepare Enquiry').item.json.Phone }} / {{ $(\"Read Row\").first().json.row.id }}",
      d: '={{ $node["Booking Webhook"].json.body.email }}',
      plain: "$json.notRead is plain text here",
      nested: [{ deep: { e: "={{ $json.total }}" } }],
    });
    expect(reads.map((r) => `${r.from ?? "(received)"}: ${r.path.join(".")}`).sort()).toEqual([
      "(received): Full Name", "(received): body.type", "(received): items", "(received): total",
      "Booking Webhook: body.email", "Prepare Enquiry: Phone", "Read Row: row.id",
    ]);
  });

  it("says which field was not there, what is there instead, and when a name differs only in capitals. Field names only, never values", () => {
    const w = wf();
    stepOf(w, "Post New Lead").parameters.text = "=New lead: {{ $json.name }} ({{ $json.Email }}) from {{ $('Booking Webhook').item.json.body.source }} via {{ $('Only Discovery Calls').item.json.body.type }}";
    const facts = fieldFacts(w, run({
      "Booking Webhook": { body: { type: "discovery-call", name: "Jordan Lee" } },
      "Only Discovery Calls": "nothing",
      "Create Lead Page": { id: "page-1", email: "jordan@example.com" },
    }), "Post New Lead");
    expect(facts).toEqual([
      'The step reads the field "name" from the item it received, but in this run the item it received had no field "name". Its fields: "id", "email".',
      'The step reads the field "Email" from the item it received, but in this run the item it received had no field "Email". It has "email", which differs only in capitals, spaces or underscores.',
      'The step reads the field "body.source" from the step "Booking Webhook", but in this run "body" in the step "Booking Webhook" had no field "source". Its fields: "type", "name".',
      'The step reads the field "body.type" from the step "Only Discovery Calls", which put out no item in this run.',
    ]);
    expect(facts.join(" ")).not.toContain("jordan@example.com");

    // Fields that were there are said too, so "the data was right" is a fact and not an assumption.
    const ok = fieldFacts(wf(), run({ "Booking Webhook": { body: { type: "discovery-call" } } }), "Only Discovery Calls");
    expect(ok).toEqual(['In this run the item really had the field the step reads: "body.type".']);
    expect(fieldFacts(wf(), null, "Only Discovery Calls")).toEqual([]);
  });
});

describe("investigation: n8n's definition of the step and the real data in the connected app", () => {
  const ex = run({ "Create Lead Page": { id: "page-1" }, "Post New Lead": { error: "channel_not_found" } });

  it("confirms what is in order: the login, the setting names, n8n's own check, and that what the step points at exists", async () => {
    const n8n = fakeN8n();
    const inv = await investigateStep({ workflow: wf(), step: "Post New Lead", execution: ex }, n8n.tools);
    expect(inv.live).toBe(true);
    expect(inv.findings).toEqual([]);
    expect(inv.facts).toContain('The step signs in with "Slack account", which is one of your saved logins in n8n.');
    expect(inv.facts).toContain("n8n's definition of exactly this kind of step was read.");
    expect(inv.facts).toContain("Every setting the step has exists in that definition.");
    expect(inv.facts).toContain("n8n's own check of the step's settings passes.");
    expect(inv.facts).toContain('channelId "all-new-leads" exists (read through your login "Slack account").');
    expect(inv.definition).toContain("SlackV27MessagePostParams");
    // Read-only, and only this one step was asked about.
    expect(n8n.asked.validated).toEqual(["Post New Lead"]);
    expect(n8n.asked.lookups.map((l) => l.methodName)).toEqual(["getChannels"]);
    expect(investigationBlock(inv, "explainer")).toContain("Found wrong at this step: nothing. Its login, its setting names and what it points at are in order");
  });

  it("says what the login can really see when the thing the step points at is not there", async () => {
    const w = wf();
    stepOf(w, "Post New Lead").parameters.channelId = { __rl: true, mode: "name", value: "new-leads" };
    const inv = await investigateStep({ workflow: w, step: "Post New Lead", execution: ex }, fakeN8n().tools);
    expect(inv.findings).toHaveLength(1);
    expect(inv.findings[0]).toMatchObject({ kind: "not_found", missing: { path: "channelId", value: "new-leads", name: "new-leads", login: "Slack account", sees: ["all-new-leads", "social"], fromRun: false } });
    expect(inv.findings[0].problem).toBe('The step "Post New Lead" points at "new-leads" (channelId), which the account behind the login "Slack account" does not have.');
    expect(inv.findings[0].forBuilder).toContain('- "all-new-leads" (value "C111")');
    expect(investigationLines(inv)).toContain('Found: The step "Post New Lead" points at "new-leads" (channelId), which the account behind the login "Slack account" does not have.');

    // The app said "not found" and the login cannot see the thing: the owner's, with what the login does see. No AI is asked.
    const steps = ownerStepsFromFacts({ kind: "error", category: "wrong_resource", step: "Post New Lead", error: "channel_not_found" }, inv)!;
    expect(steps[0]).toBe('The step "Post New Lead" points at "new-leads", and the app answered: channel_not_found');
    expect(steps[1]).toBe('Through its login "Slack account" the office can see "all-new-leads", "social". "new-leads" is not among them.');
    expect(steps[2]).toContain('In n8n: left menu "Credentials", open "Slack account" and check which account or workspace it is connected to');
    expect(steps.at(-1)).toBe('Then press "Test and fix" again.');
    // When the missing thing is the office's own test place, the fix is the office's setting, not the account or the workflow.
    const own = ownerStepsFromFacts({ kind: "error", category: "wrong_resource", step: "Post New Lead", error: "channel_not_found" }, inv, { id: "new-leads", setting: "TEST_SHEET_ID" })!;
    expect(own[1]).toBe('The office was told to use the test spreadsheet with the ID "new-leads" (TEST_SHEET_ID in .env). Through the login "Slack account" no spreadsheet with that ID can be seen.');
    expect(own[2]).toContain("notepad .env, put that ID after TEST_SHEET_ID=");
    expect(own.join(" ")).not.toContain("workspace");
    expect(ownerStepsFromFacts({ kind: "error", category: "wrong_resource", step: "Post New Lead", error: "channel_not_found" }, inv, { id: "another-id", setting: "TEST_SHEET_ID" })![2]).toContain("check which account or workspace");
    // Not for other kinds of error, and not when nothing is missing.
    expect(ownerStepsFromFacts({ kind: "error", category: "node_config", step: "Post New Lead", error: "bad request" }, inv)).toBeNull();
    expect(ownerStepsFromFacts({ kind: "stopped_early", category: "wrong_resource", step: "Post New Lead", error: null }, inv)).toBeNull();
    expect(ownerStepsFromFacts({ kind: "error", category: "wrong_resource", step: "Post New Lead", error: "channel_not_found" }, null)).toBeNull();
  });

  it("tells a wrong name from a wrong account: when the same login shows the rest of what the step uses, the account is right", async () => {
    const lists = { ...LISTS, getUsers: [{ name: "sam", value: "U1" }] };
    const withUser = (keepChannel: boolean) => {
      const w = wf();
      const slack = stepOf(w, "Post New Lead");
      slack.parameters.select = "user";
      slack.parameters.user = { __rl: true, mode: "id", value: "U404" };
      if (!keepChannel) delete slack.parameters.channelId;
      return w;
    };
    // Nothing else of the step is found through the login: the account itself is in doubt.
    const alone = await investigateStep({ workflow: withUser(false), step: "Post New Lead", execution: ex }, fakeN8n({ lists }).tools);
    expect(alone.findings[0].missing).toMatchObject({ value: "U404", loginSeesRest: false });
    expect(ownerStepsFromFacts({ kind: "error", category: "wrong_resource", step: "Post New Lead", error: "user_not_found" }, alone)!.join(" ")).toContain("check which account or workspace it is connected to");

    // The same step also points at a channel that IS found through the same login: the account is the right one.
    const beside = await investigateStep({ workflow: withUser(true), step: "Post New Lead", execution: ex }, fakeN8n({ lists }).tools);
    expect(beside.findings[0].missing).toMatchObject({ value: "U404", loginSeesRest: true });
    const steps = ownerStepsFromFacts({ kind: "error", category: "wrong_resource", step: "Post New Lead", error: "user_not_found" }, beside)!;
    expect(steps[2]).toBe('The same login does show the rest of what this step uses, so the account is the right one: "U404" does not exist there under that name.');
    expect(steps[3]).toContain('create "U404", or rename the one you mean to exactly that');
    expect(steps.join(" ")).not.toContain("workspace");
  });

  it("does not raise a field the step's own expression allows to be absent, unless a look-alike is there", () => {
    const w = wf();
    stepOf(w, "Post New Lead").parameters.text = "={{ $json.error ? 'WARNING' : '' }}{{ $json.note || 'none' }} {{ !!$json.flag }} {{ $json.Id ? 'x' : 'y' }}";
    const facts = fieldFacts(w, run({ "Create Lead Page": { id: "page-1" } }), "Post New Lead");
    expect(facts).toEqual([
      'The step reads the field "Id" from the item it received, but in this run the item it received had no field "Id". It has "id", which differs only in capitals, spaces or underscores.',
      'Not in this run\'s item, but the step\'s own expression allows for that (it has a fallback): "error", "note", "flag".',
    ]);
    expect(fieldReads({ t: "={{ $json.a }} {{ $json.a || 'x' }}" })).toEqual([{ from: null, path: ["a"], guarded: false }]); // read once without a fallback: needed
  });

  it("checks the value the run really used when a setting takes it from the received item, and leaves that case to the diagnosis", async () => {
    const w = wf();
    stepOf(w, "Post New Lead").parameters.channelId = { __rl: true, mode: "id", value: "={{ $json.channel }}" };
    const inv = await investigateStep({ workflow: w, step: "Post New Lead", execution: run({ "Create Lead Page": { id: "page-1", channel: "C999" }, "Post New Lead": { error: "channel_not_found" } }) }, fakeN8n().tools);
    expect(inv.facts).toContain('In this run "channelId" was "C999" (taken from the item the step received).');
    expect(inv.findings[0]).toMatchObject({ kind: "not_found", missing: { value: "C999", fromRun: true } });
    // The value came from the data, not from the build: that is not a wrong account. Rosa decides between the build and the sample data.
    expect(ownerStepsFromFacts({ kind: "error", category: "wrong_resource", step: "Post New Lead", error: "channel_not_found" }, inv)).toBeNull();
    // A value that exists is confirmed the same way.
    const fine = await investigateStep({ workflow: w, step: "Post New Lead", execution: run({ "Create Lead Page": { channel: "C111" } }) }, fakeN8n().tools);
    expect(fine.findings).toEqual([]);
    expect(fine.facts).toContain('channelId "all-new-leads" exists (read through your login "Slack account").');
  });

  it("finds a setting the step does not have, a login that is not a saved one, and what n8n's own check says", async () => {
    const w = wf();
    const slack = stepOf(w, "Post New Lead") as { parameters: Record<string, unknown>; credentials?: unknown };
    slack.parameters.channel = "all-new-leads"; // not a setting of this step
    slack.credentials = { slackOAuth2Api: { id: "REPLACE_ME", name: "Slack (client)" } };
    const inv = await investigateStep({ workflow: w, step: "Post New Lead", execution: ex }, fakeN8n({ invalid: { "Post New Lead": ["Missing required field: text"] } }).tools);
    const kinds = inv.findings.map((f) => f.kind).sort();
    expect(kinds).toEqual(["n8n_check", "setting", "would_change"]);
    expect(inv.findings.find((f) => f.kind === "setting")!.problem).toContain("has a setting this kind of step does not have: channel");
    expect(inv.findings.find((f) => f.kind === "n8n_check")!.problem).toContain("Missing required field: text");
    expect(inv.findings.find((f) => f.kind === "would_change")!.problem).toContain('Your saved login "Slack account" was put on the step');
    expect(inv.facts).not.toContain("Every setting the step has exists in that definition.");
    expect(inv.facts).not.toContain("n8n's own check of the step's settings passes.");
    expect(inv.facts.some((f) => f.startsWith("The step signs in with"))).toBe(false);
  });

  it("says a step the [TEST] copy changed was checked as it ran", async () => {
    const built = wf();
    const ran = wf();
    stepOf(ran, "Post New Lead").parameters.channelId = { __rl: true, mode: "id", value: "C222", cachedResultName: "social" };
    const inv = await investigateStep({ workflow: ran, original: built, step: "Post New Lead", execution: ex }, fakeN8n().tools);
    expect(inv.facts.some((f) => f.startsWith("In the [TEST] copy this step is set up differently from the build"))).toBe(true);
    expect(inv.facts).toContain('channelId "social" exists (read through your login "Slack account").');
    const same = await investigateStep({ workflow: built, original: built, step: "Post New Lead", execution: ex }, fakeN8n().tools);
    expect(same.facts.some((f) => f.startsWith("In the [TEST] copy"))).toBe(false);
  });

  it("never guesses: what could not be read is said, and nothing fails", async () => {
    // No line to n8n: only the run was read.
    const offline = await investigateStep({ workflow: wf(), step: "Post New Lead", execution: ex }, null);
    expect(offline.live).toBe(false);
    expect(offline.notChecked).toEqual(["Your n8n was not asked (N8N_MCP_TOKEN is not set in .env), so the step's definition and the real data in the connected app were not read."]);
    expect(investigationBlock(offline, "explainer")).toContain("the definition and the real data in the app are NOT known: do not assume them");
    // n8n cannot list the choices: said, not assumed either way.
    const noList = await investigateStep({ workflow: wf(), step: "Post New Lead", execution: ex }, fakeN8n({ lists: { ...LISTS, getChannels: new Error("rate limited (HTTP 429)") } }).tools);
    expect(noList.findings).toEqual([]);
    expect(noList.notChecked.join(" ")).toContain("could not be looked up (channelId): rate limited (HTTP 429)");
    expect(noList.facts.some((f) => f.includes("exists (read through"))).toBe(false);
    // n8n is down altogether.
    const down = await investigateStep({ workflow: wf(), step: "Post New Lead", execution: ex }, fakeN8n({ logins: new Error("n8n did not answer") }).tools);
    expect(down.live).toBe(false);
    expect(down.notChecked.join(" ")).toContain("Your n8n could not be asked (n8n did not answer)");
    // A chooser whose value is worked out by a longer formula: what it pointed at is not known, and that is said (and counted on the "Can't do yet" list).
    const w = wf();
    stepOf(w, "Post New Lead").parameters.channelId = { __rl: true, mode: "name", value: "={{ $json.team + '-leads' }}" };
    const formula = await investigateStep({ workflow: w, step: "Post New Lead", execution: run({ "Create Lead Page": { team: "sales" } }) }, fakeN8n().tools);
    expect(formula.notChecked).toContain('"channelId" takes its value from a formula, so what it pointed at in this run could not be looked up.');
    expect(formula.findings).toEqual([]);
    // A step that is not in the workflow.
    const gone = await investigateStep({ workflow: wf(), step: "Nope", execution: ex }, fakeN8n().tools);
    expect(gone.notChecked).toEqual(['The step "Nope" is not in the workflow that ran, so it could not be checked.']);
  });

  it("keeps personal details out of every fact, and gives the builder the real list and the definition", async () => {
    const w = wf();
    stepOf(w, "Post New Lead").parameters.channelId = { __rl: true, mode: "id", value: "={{ $json.contact }}" };
    const inv = await investigateStep({ workflow: w, step: "Post New Lead", execution: run({ "Create Lead Page": { contact: "jordan@example.com" } }) }, fakeN8n().tools);
    expect(JSON.stringify(inv)).not.toContain("jordan@example.com");
    const forKai = investigationBlock(inv, "builder");
    expect(forKai).toContain('What to do: In "Post New Lead", channelId is not filled in. What really exists there (read through the login "Slack account"):');
    expect(forKai).toContain('- "social" (value "C222")');
    expect(forKai).toContain("n8n's definition of this kind of step:");
    const forRosa = investigationBlock(inv, "explainer");
    expect(forRosa).toContain("If the builder can settle it:");
    expect(forRosa).toContain("If only the owner can:");
  });
});

describe("investigation: where the run ended is not always where it went wrong", () => {
  const evidenceOf = (w: N8nWorkflowInput, ex: N8nExecution, failedNode: string) =>
    traceToCause(w, ex, explainRun(w, ex, { test: "happy-path.json", message: "The run failed.", failedNode, nodesRun: [], status: "fail", executionId: "101" }));

  it("moves the evidence to the first step that went wrong when the workflow carried on past its error", () => {
    // The page step is set to carry on when it fails; the run only stops two steps later.
    const w = wf();
    (stepOf(w, "Create Lead Page") as unknown as { onError: string }).onError = "continueRegularOutput";
    const ex = run({
      "Booking Webhook": { body: { type: "discovery-call" } }, "Only Discovery Calls": { body: { type: "discovery-call" } },
      "Create Lead Page": { carriedOn: "The resource you are requesting could not be found" }, "Post New Lead": { error: "Bad request - please check your parameters" },
    });
    const e = evidenceOf(w, ex, "Post New Lead");
    expect(e).toMatchObject({ step: "Create Lead Page", endedAt: "Post New Lead", stepType: "n8n-nodes-base.notion", category: "wrong_resource", login: "Notion account" });
    expect(e.error).toBe("The resource you are requesting could not be found");
    expect(evidenceText(e)).toContain('The run ended at "Post New Lead", which only reported the failure. The first thing that went wrong was earlier, at the step "Create Lead Page": the workflow carried on past its error, which was: The resource you are requesting could not be found');
    // What that first step received is what is shown, not what the last step received.
    expect(JSON.stringify(e.received)).toContain("discovery-call");
  });

  it("leaves the evidence where it is when nothing went wrong earlier, and never blames the office's own helper steps or a step it left off", () => {
    const w = wf();
    const plain = run({ "Booking Webhook": { body: {} }, "Only Discovery Calls": { body: {} }, "Create Lead Page": { id: "p1" }, "Post New Lead": { error: "channel_not_found" } });
    expect(evidenceOf(w, plain, "Post New Lead")).toMatchObject({ step: "Post New Lead" });
    expect(evidenceOf(w, plain, "Post New Lead").endedAt).toBeUndefined();

    // A helper step of the test copy whose error is carried on (its tab already exists), and a step switched off for the test.
    const copy = wf();
    (copy.nodes as unknown[]).unshift({ name: "[TEST setup] Create test tab", type: "n8n-nodes-base.googleSheets", typeVersion: 4.7, position: [0, 0], parameters: {}, onError: "continueRegularOutput" });
    (copy.connections as Record<string, unknown>)["[TEST setup] Create test tab"] = { main: [[{ node: "Only Discovery Calls", type: "main", index: 0 }]] };
    (stepOf(copy, "Create Lead Page") as unknown as { disabled: boolean }).disabled = true;
    const ex = run({
      "[TEST setup] Create test tab": { carriedOn: "A sheet with that name already exists" }, "Booking Webhook": { body: {} }, "Only Discovery Calls": { body: {} },
      "Create Lead Page": { body: {} }, "Post New Lead": { error: "channel_not_found" },
    });
    expect(evidenceOf(copy, ex, "Post New Lead")).toMatchObject({ step: "Post New Lead" });
  });

  it("names a look-alike field name at another step of the run, because the wrong name is often not where the test fails", async () => {
    const w = wf();
    stepOf(w, "Create Lead Page").parameters.title = "={{ $json.body.Name }}";
    const ex = run({ "Booking Webhook": { body: { name: "Jordan" } }, "Only Discovery Calls": { body: { name: "Jordan" } }, "Create Lead Page": { id: "p1" }, "Post New Lead": { ok: true } });
    const inv = await investigateStep({ workflow: w, step: "Post New Lead", execution: ex }, null);
    expect(inv.facts).toContain('Elsewhere in this run, at the step "Create Lead Page": it reads the field "body.Name" from the item it received, but in this run "body" in the item it received had no field "Name". It has "name", which differs only in capitals, spaces or underscores.');
    // Only look-alikes are raised for other steps: an ordinary missing field elsewhere is not this step's business.
    expect(inv.facts.filter((f) => f.startsWith("Elsewhere"))).toHaveLength(1);
  });
});
