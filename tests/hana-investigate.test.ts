import { describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { kindsOfNotChecked, listCantDo } from "@/lib/cant-do";
import { openDb, type DB } from "@/lib/db";
import { diagnoseIssue, investigateIssue, notVisibleDiagnosis } from "@/lib/hana/diagnose";
import { FixError, prepareFix } from "@/lib/hana/fix";
import { issueView } from "@/lib/hana/service";
import { getIssue, listIssues, updateIssue, upsertIssues } from "@/lib/hana/store";
import type { N8nClient, N8nExecution, N8nWorkflow } from "@/lib/n8n-client";
import { DiagnosisSchema } from "@/lib/schemas/hana";
import { kindsIn, splitDefinitions } from "@/lib/handover/definition";
import { workOutKind } from "@/lib/investigate";
import { SLACK_POST_DEF, fakeN8n, fixedBuild } from "./handover-fixtures";

/**
 * Step 4 of "debug like an expert" (the owner's request of 2026-11-15): Hana
 * investigates the failing step the same way the office's own tests do,
 * before she is asked for a cause. For any workflow in n8n, built by the
 * office or not. Her safety rules do not change.
 */

const iso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();

/** A switched-on workflow of the owner's: a booking becomes a Notion page and a Slack post. */
function liveWorkflow(change?: (nodes: Array<{ name: string; parameters: Record<string, unknown> }>) => void): N8nWorkflow {
  const wf = fixedBuild().workflow as unknown as N8nWorkflow;
  // The owner filled in the event type by hand, so the workflow runs.
  ((wf.nodes[1] as { parameters: { conditions: { conditions: Array<{ rightValue: string }> } } }).parameters.conditions.conditions[0]).rightValue = "discovery-call";
  change?.(wf.nodes as never);
  return { ...wf, id: "wf-live", name: "Bookings to Notion and Slack", activeVersionId: "v1", versionId: "v1", isArchived: false };
}
const failedRun = (error: string): N8nExecution =>
  ({
    id: "88", workflowId: "wf-live", status: "error", mode: "webhook", startedAt: iso(30),
    data: {
      resultData: {
        lastNodeExecuted: "Post New Lead", error: { message: error, node: { name: "Post New Lead" } },
        runData: {
          "Booking Webhook": [{ data: { main: [[{ json: { body: { type: "discovery-call", name: "Jane Citizen", email: "jane.citizen@example.com" } } }]] } }],
          "Only Discovery Calls": [{ data: { main: [[{ json: { body: { type: "discovery-call" } } }]] } }],
          "Create Lead Page": [{ data: { main: [[{ json: { id: "page-1" } }]] } }],
          "Post New Lead": [{ error: { message: error } }],
        },
      },
    },
  }) as unknown as N8nExecution;

function fakeClient(wf: N8nWorkflow, ex: N8nExecution) {
  const writes: string[] = [];
  const client = {
    baseUrl: "https://n8n.example.test", workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
    async getWorkflow() { return structuredClone(wf); },
    async getExecution() { return ex; },
    async listCredentials() { return []; },
    async deleteTestWorkflow(id: string) { writes.push(`delete ${id}`); return true; },
    async createWorkflow() { writes.push("create"); throw new Error("not expected"); },
    async updateWorkflow() { writes.push("update"); throw new Error("not expected"); },
  } as unknown as N8nClient;
  return { client, writes };
}

let seq = 0;
function fakeModel(replies: unknown[]) {
  const requests: StreamRequest[] = [];
  const streamer: ModelStreamer = {
    async stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined }));
      if (!replies.length) throw new Error("fake model: nothing queued");
      return {
        id: `m${++seq}`, type: "message", role: "assistant", model: req.model,
        content: [{ type: "tool_use", id: `t${seq}`, name: "submit_diagnosis", input: replies.shift() }],
        stop_reason: "tool_use", stop_sequence: null,
        usage: { input_tokens: 10_000, output_tokens: 1_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      } as unknown as FinalMessage;
    },
  };
  return { streamer, requests };
}
const said = (req: StreamRequest) => String((req.messages[0] as { content: unknown }).content);

const FACT = 'The step reads the field "name" from the item it received, but in this run the item it received had no field "name". Its fields: "id".';
const DIAGNOSIS = {
  cause: 'The step "Post New Lead" builds its message from a field called name, but the step before it only hands on the id of the new page. So the message has no name in it.',
  evidence: "The item the step received has the field id only.", basedOn: [FACT],
  causeCategory: "bad_expression", confidence: "high", canAutoFix: true, whyNotAutoFix: null,
  fixSummary: "Read the name from the booking, not from the page.",
  changes: [{ nodeName: "Post New Lead", path: "parameters.text", newValue: "=New lead: {{ $('Booking Webhook').item.json.body.name }}", why: "The name is in what the booking sent." }],
  teachSteps: [{ title: "Open the step", where: 'Double-click "Post New Lead".', change: "Change the text to read the name from the booking.", why: "The page step does not hand the name on." }],
  howToCheck: "Send one booking and read the Slack message.", prevention: null,
};

function issueFor(db: DB, over: object = {}) {
  upsertIssues(db, [{
    fingerprint: `wf-live|failed|Post New Lead|${Math.random()}`, workflowId: "wf-live", workflowName: "Bookings to Notion and Slack", kind: "failed", severity: "red", category: "node_config",
    node: "Post New Lead", nodeType: "n8n-nodes-base.slack", errorRaw: "Bad request - please check your parameters", message: 'The step "Post New Lead" sent something the other app rejected.',
    executionId: "88", at: iso(30), ...over,
  } as never]);
  return listIssues(db)[0].id;
}
const met = (db: DB) => listCantDo(db).filter((r) => r.seen_count > 0).map((r) => `${r.kind}:${r.seen_count}:${r.seen_with}`).sort();

describe("Hana investigates before she explains", () => {
  it("is given the facts of the failing step: the run, n8n's definition of it, and the real data in the app; and the card shows what was checked", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    const n8n = fakeN8n();
    const m = fakeModel([DIAGNOSIS]);
    const { client, writes } = fakeClient(liveWorkflow(), failedRun("Bad request - please check your parameters"));
    const stored = await diagnoseIssue(db, id, client, m.streamer, n8n.tools);

    const input = said(m.requests[0]);
    expect(input).toContain("## What was checked at the failing step (build your cause on these facts; never guess past them)");
    expect(input).toContain(FACT);
    expect(input).toContain('The step signs in with "Slack account", which is one of your saved logins in n8n.');
    expect(input).toContain('channelId "all-new-leads" exists (read through your login "Slack account").');
    expect(input).toContain("n8n's definition of this kind of step:");
    // Kept with the diagnosis, and shown on the card in both offices.
    expect(stored.checked).toContain(FACT);
    expect(stored.basedOn).toEqual([FACT]);
    expect(issueView(db, getIssue(db, id)!).diagnosis!.checked).toContain('channelId "all-new-leads" exists (read through your login "Slack account").');
    // Reading only: nothing was created, changed or deleted in n8n, and only this one step was asked about.
    expect(writes).toEqual([]);
    expect(n8n.asked.validated).toEqual(["Post New Lead"]);
    // Hana's rules tell her what the facts are and that she must not go past them.
    expect(String(m.requests[0].system)).toContain("Never state something about the app, the account or a setting name that is neither in the run, the workflow nor those facts.");
  });

  it("says that the real account is not known when n8n cannot be asked, instead of leaving Hana to assume", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    const m = fakeModel([DIAGNOSIS]);
    const stored = await diagnoseIssue(db, id, fakeClient(liveWorkflow(), failedRun("Bad request")).client, m.streamer, null);
    expect(said(m.requests[0])).toContain("the definition and the real data in the app are NOT known: do not assume them");
    expect(stored.checked!.join("\n")).toContain("Could not be checked: Your n8n was not asked");
    expect(stored.checked).toContain(FACT); // the run itself is still read
  });

  it("explains without the AI, and for free, when the app says \"not found\" and the thing is not among what the login can see", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db, { category: "wrong_resource", errorRaw: "channel_not_found" });
    const wf = liveWorkflow((nodes) => { nodes[3].parameters.channelId = { __rl: true, mode: "name", value: "new-leads" }; });
    const m = fakeModel([]);
    const stored = await diagnoseIssue(db, id, fakeClient(wf, failedRun("channel_not_found")).client, m.streamer, fakeN8n().tools);

    expect(m.requests).toHaveLength(0);
    expect(getIssue(db, id)!.cost_usd).toBe(0);
    expect(stored.noAi).toBe(true);
    expect(DiagnosisSchema.safeParse(stored).success).toBe(true);
    // Never a fix of Hana's: it is the account behind the login, or sharing.
    expect(stored).toMatchObject({ canAutoFix: false, changes: [], causeCategory: "wrong_resource", confidence: "high", needsRedesign: false });
    expect(stored.cause).toContain('The step "Post New Lead" points at "new-leads", but the account behind its saved login cannot see it.');
    expect(stored.cause).toContain('Hana read what the account really has: "all-new-leads", "social". "new-leads" is not among them.');
    expect(stored.teachSteps.map((s) => s.title)).toEqual(["Check which account the login is connected to", 'Share "new-leads" with that account', "Choose it in the step again"]);
    expect(stored.teachSteps[0].where).toBe('In n8n: left menu "Credentials", open "Slack account".');
    expect(stored.checked!.join("\n")).toContain('Found: The step "Post New Lead" points at "new-leads" (channelId)');
    expect(stored.basedOn[0]).toContain('"new-leads" is not among them.');
  });

  it("says \"that name does not exist there\" when the same login shows the rest of what the step uses; and asks the AI for anything else", async () => {
    const db = openDb(":memory:");
    const wf = liveWorkflow((nodes) => { nodes[3].parameters.channelId = { __rl: true, mode: "name", value: "new-leads" }; });
    const inv = (await investigateIssue({ node: "Post New Lead" }, wf, failedRun("channel_not_found"), fakeN8n().tools))!;
    inv.findings[0].missing!.loginSeesRest = true;
    const issue = { category: "wrong_resource", node: "Post New Lead", error_raw: "channel_not_found", workflow_name: "Bookings to Notion and Slack" };
    const d = notVisibleDiagnosis(issue, wf, inv)!;
    expect(DiagnosisSchema.safeParse(d).success).toBe(true);
    expect(d.cause).toContain("The same login does show the rest of what this step uses, so the account is the right one.");
    expect(d.teachSteps.map((s) => s.title)).toEqual(["Look at what really exists", "Choose it, or create it"]);
    expect(JSON.stringify(d)).not.toContain("workspace");

    // Not that kind of error, a value that came from the run's own data, or nothing missing: Hana is asked as before.
    expect(notVisibleDiagnosis({ ...issue, category: "bad_expression" }, wf, inv)).toBeNull();
    inv.findings[0].missing!.fromRun = true;
    expect(notVisibleDiagnosis(issue, wf, inv)).toBeNull();
    expect(notVisibleDiagnosis(issue, wf, null)).toBeNull();
    const id = issueFor(db, { category: "wrong_resource", errorRaw: "channel_not_found" });
    const m = fakeModel([DIAGNOSIS]);
    await diagnoseIssue(db, id, fakeClient(liveWorkflow(), failedRun("channel_not_found")).client, m.streamer, fakeN8n().tools); // the channel exists
    expect(m.requests).toHaveLength(1);
  });

  it("never lets a secret or a person's details into a fact", async () => {
    const wf = liveWorkflow((nodes) => {
      nodes[3].parameters.otherOptions = { apiKey: "sk-live-abcdefghijklmnopqrstuvwxyz123456", note: "Bearer abcdefghijklmnopqrstuvwxyz0123456789" };
      nodes[3].parameters.channelId = { __rl: true, mode: "id", value: "={{ $json.contact }}" };
    });
    const ex = failedRun("Bad request");
    (ex.data!.resultData!.runData as Record<string, unknown>)["Create Lead Page"] = [{ data: { main: [[{ json: { id: "page-1", contact: "jane.citizen@example.com" } }]] } }];
    const n8n = fakeN8n();
    const inv = (await investigateIssue({ node: "Post New Lead" }, wf, ex, n8n.tools))!;
    const all = JSON.stringify(inv);
    expect(all).not.toContain("sk-live-abcdefghijklmnopqrstuvwxyz123456");
    expect(all).not.toContain("Bearer abcdefghijklmnopqrstuvwxyz0123456789");
    expect(all).not.toContain("jane.citizen@example.com");
    // The step was read without its secrets, too: what n8n is asked about never carries them.
    expect(JSON.stringify(n8n.asked)).not.toContain("sk-live-abcdefghijklmnopqrstuvwxyz123456");
    // A card with no failing step, or a step that is not in the workflow, has nothing to investigate.
    expect(await investigateIssue({ node: null }, wf, ex, n8n.tools)).toBeNull();
    expect(await investigateIssue({ node: "Gone" }, wf, ex, n8n.tools)).toBeNull();
  });
});

describe("Hana and the \"Can't do yet\" list", () => {
  it("counts a fix that needs the workflow's shape changed", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    const redesign = { ...DIAGNOSIS, canAutoFix: false, changes: [], whyNotAutoFix: "The workflow needs a step added.", needsRedesign: true, redesignBrief: "Add a step that looks the lead up before posting." };
    await diagnoseIssue(db, id, fakeClient(liveWorkflow(), failedRun("Bad request")).client, fakeModel([redesign]).streamer, null);
    expect(met(db)).toEqual(["hana_settings_only:1:slack"]);
  });

  it("counts a fix she cannot prove because the workflow does not start with a Webhook or Manual trigger (the owner's decision: kept so for now)", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    const wf = liveWorkflow((nodes) => {
      const trigger = nodes[0] as unknown as { type: string; typeVersion: number; parameters: Record<string, unknown> };
      trigger.type = "n8n-nodes-base.formTrigger";
      trigger.typeVersion = 2.2;
      trigger.parameters = { formTitle: "Book a call", formFields: { values: [{ fieldLabel: "name" }] } };
    });
    updateIssue(db, id, { diagnosis_json: JSON.stringify({ ...DIAGNOSIS, diagnosedAt: iso(1), workflowVersionId: "v1" }) });
    await expect(prepareFix(db, id, fakeClient(wf, failedRun("Bad request")).client, "owner@example.com", {})).rejects.toThrow(FixError);
    expect(met(db)).toEqual(["hana_fix_trigger:1:formTrigger"]);
    // A webhook workflow is not that limit.
    const db2 = openDb(":memory:");
    const id2 = issueFor(db2);
    updateIssue(db2, id2, { diagnosis_json: JSON.stringify({ ...DIAGNOSIS, diagnosedAt: iso(1), workflowVersionId: "v1" }) });
    await prepareFix(db2, id2, fakeClient(liveWorkflow(), failedRun("Bad request")).client, "owner@example.com", {}).catch(() => {});
    expect(met(db2)).toEqual([]);
  });
});

describe("a workflow as it is in n8n: settings left at their default are not stored (seen live on 2026-11-15)", () => {
  const LIST = "# Errors\n\nError: Node 'n8n-nodes-base.slack' requires resource and operation discriminators. Available resource (operations): channel (archive, create); message (delete, post, send_and_wait).";
  // What n8n answers for each kind: the Slack definition of the fixtures, written for the kind that was asked for.
  const defFor = (resource: string, operation: string) => SLACK_POST_DEF.replace("resource: 'message';", `resource: '${resource}';`).replace("operation: 'post';", `operation: '${operation}';`);
  function tools(defs: Record<string, string>) {
    const base = fakeN8n();
    const asked: Array<Array<Record<string, unknown>>> = [];
    return {
      asked,
      tools: {
        ...base.tools,
        async nodeDefinitions(q: Array<{ nodeId: string; resource?: string; operation?: string }>) {
          asked.push(q);
          if (q.length === 1 && !q[0].resource && !q[0].operation) return LIST;
          return `# TypeScript Type Definitions\n\n${q.map((k) => defs[`${k.resource}/${k.operation}`] ?? "").filter(Boolean).join("\n\n")}`;
        },
      },
    };
  }
  const handMade = () => {
    const wf = liveWorkflow();
    const slack = wf.nodes[3] as unknown as { parameters: Record<string, unknown> };
    delete slack.parameters.resource; // n8n dropped both: they were at their default
    delete slack.parameters.operation;
    return wf;
  };

  it("reads n8n's list of kinds and tells several definitions in one answer apart", () => {
    expect(kindsIn(LIST)).toEqual([
      { resource: "channel", operation: "archive" }, { resource: "channel", operation: "create" },
      { resource: "message", operation: "delete" }, { resource: "message", operation: "post" }, { resource: "message", operation: "send_and_wait" },
    ]);
    expect(kindsIn("no list here")).toEqual([]);
    const two = `# TypeScript Type Definitions\n\n${defFor("message", "post")}\n\n${defFor("message", "delete")}\n# Errors\n\nNode 'x' not found`;
    expect(splitDefinitions(two)).toHaveLength(2);
    expect(splitDefinitions(LIST)).toEqual([]);
  });

  it("works out which kind of step it is from the settings the step does have, when exactly one kind fits, and checks it as that", async () => {
    // Only "message / post" has every setting this step uses (the others lack "channelId").
    const t = tools({ "message/post": defFor("message", "post"), "message/delete": defFor("message", "delete").replace(/channelId\?:/g, "messageTs?:"), "channel/create": defFor("channel", "create").replace(/channelId\?:/g, "channelName?:") });
    const node = handMade().nodes[3] as never;
    const kind = await workOutKind(node, t.tools);
    expect(kind.node.parameters).toMatchObject({ resource: "message", operation: "post" });
    expect(kind.fact).toBe('The step does not store which kind of step it is (n8n leaves out a setting that is at its default). From its other settings it is "message / post", and it was checked as that.');
    // Asked once for the list, then once for all the kinds together: never one question per kind.
    expect(t.asked).toHaveLength(2);
    expect(t.asked[1]).toHaveLength(5);

    const inv = (await investigateIssue({ node: "Post New Lead" }, handMade(), failedRun("Bad request"), t.tools))!;
    expect(inv.facts).toContain(kind.fact);
    expect(inv.facts).toContain('channelId "all-new-leads" exists (read through your login "Slack account").');
    // A step that names its kind is left as it is, with no extra question.
    const named = tools({});
    expect((await workOutKind(liveWorkflow().nodes[3] as never, named.tools)).fact).toBeUndefined();
    expect(named.asked).toEqual([]);
  });

  it("says that the kind is not known when several kinds fit, or none, and never picks one", async () => {
    const two = tools({ "message/post": defFor("message", "post"), "message/send_and_wait": defFor("message", "sendAndWait") });
    const inv = (await investigateIssue({ node: "Post New Lead" }, handMade(), failedRun("Bad request"), two.tools))!;
    expect(inv.notChecked[0]).toBe("The step does not say which kind of step it is (n8n does not store a setting that is left at its default), and its other settings fit 2 kinds (message / post, message / sendAndWait). So its definition, its setting names and what it points at could not be checked.");
    expect(inv.facts.some((f) => f.includes("exists (read through"))).toBe(false);
    expect(kindsOfNotChecked(inv.notChecked)).toContain("kind_not_known");
    const none = await workOutKind(handMade().nodes[3] as never, tools({}).tools);
    expect(none.notChecked).toContain("fit none of the kinds n8n lists");
  });

  it("says when the step was changed in n8n after the run it is looking at, and does not count settings n8n merely dropped", async () => {
    const wf = handMade();
    const ex = failedRun("Node does not have any credentials set") as N8nExecution & { workflowData?: unknown };
    // When the run happened the step had no login yet, another text, and its default settings were still written out.
    const then = structuredClone(liveWorkflow().nodes) as unknown as Array<{ name: string; parameters: Record<string, unknown>; credentials?: unknown }>;
    delete then[3].credentials;
    then[3].parameters.text = "=Old text";
    ex.workflowData = { nodes: then, connections: wf.connections };
    const inv = (await investigateIssue({ node: "Post New Lead" }, wf, ex, null))!;
    expect(inv.facts).toContain("The step was changed in n8n after this run (its saved login and its settings (text)). The run shows the step as it was then; what was checked against n8n and the real account is the step as it is now.");
    // Unchanged since: nothing is said, although "resource" and "operation" are no longer stored.
    ex.workflowData = { nodes: structuredClone(liveWorkflow().nodes), connections: wf.connections };
    const same = (await investigateIssue({ node: "Post New Lead" }, wf, ex, null))!;
    expect(same.facts.some((f) => f.startsWith("The step was changed"))).toBe(false);
  });
});
