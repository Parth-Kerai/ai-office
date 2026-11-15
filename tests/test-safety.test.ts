import { describe, expect, it } from "vitest";
import { listCantDo } from "@/lib/cant-do";
import { createClient, createJob, insertRun, openDb, updateJob } from "@/lib/db";
import type { N8nWorkflowInput } from "@/lib/n8n-client";
import { prepareAsk } from "@/lib/self-fix/loop";
import { makeTestCopy, sendsMessage, stepRole, unsafeNodes } from "@/lib/test-run";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS } from "./fixtures";

/**
 * Found in the review of 2026-11-15: a test could do real things in two
 * cases. (1) A message step was only recognised for eight apps known by
 * heart; any other app counted as an ordinary write, and with the owner's
 * yes to test records it would have sent to whoever the sample data named.
 * (2) A step that runs another workflow stayed on in the office's own test
 * copies, so the real other workflow ran during a test.
 */

const ME = "owner@example.com";
const node = (name: string, type: string, parameters: Record<string, unknown> = {}, credentials?: Record<string, { id: string; name: string }>) => ({
  id: name.toLowerCase().replace(/\s+/g, "-"), name, type, typeVersion: 2, position: [0, 0] as [number, number], parameters, ...(credentials ? { credentials } : {}),
});
const chain = (...names: string[]) => Object.fromEntries(names.slice(0, -1).map((from, i) => [from, { main: [[{ node: names[i + 1], type: "main", index: 0 }]] }]));
const LOGINS = [
  { id: "c-outlook", name: "Outlook account", type: "microsoftOutlookOAuth2Api" },
  { id: "c-notion", name: "Notion account", type: "notionApi" },
];
const workflow = (): N8nWorkflowInput => ({
  name: "Clinic: bookings",
  nodes: [
    node("New Booking", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "bookings" }),
    node("Save Booking", "n8n-nodes-base.notion", { resource: "databasePage", operation: "create" }, { notionApi: { id: "c-notion", name: "Notion account" } }),
    node("Email The Patient", "n8n-nodes-base.microsoftOutlook", { resource: "message", operation: "send", toRecipients: "={{ $json.body.email }}" }, { microsoftOutlookOAuth2Api: { id: "c-outlook", name: "Outlook account" } }),
    node("Run Reminder Workflow", "n8n-nodes-base.executeWorkflow", { workflowId: { __rl: true, mode: "id", value: "wf-reminders" } }),
  ],
  connections: chain("New Booking", "Save Booking", "Email The Patient", "Run Reminder Workflow"),
  settings: { executionOrder: "v1" },
});
const byName = (wf: N8nWorkflowInput, name: string) => (wf.nodes as Array<{ name: string; disabled?: boolean }>).find((n) => n.name === name)!;

describe("a step that sends something to a person is told from what it does, for any app", () => {
  const step = (type: string, resource: string, operation: string) => ({ type: `n8n-nodes-base.${type}`, parameters: { resource, operation } });

  it("recognises apps the office has never seen", () => {
    const sends: Array<[string, string, string]> = [
      ["microsoftOutlook", "message", "send"], ["microsoftOutlook", "message", "reply"], ["microsoftTeams", "chatMessage", "create"], ["vonage", "sms", "send"],
      ["mattermost", "message", "post"], ["twitter", "tweet", "create"], ["linkedIn", "post", "create"], ["clickUp", "comment", "create"], ["mailgun", "", "send"],
      ["pushover", "message", "send"], ["awsSes", "email", "send"], ["line", "notification", "send"], ["plivo", "call", "create"],
    ];
    for (const [type, resource, operation] of sends) expect(sendsMessage(step(type, resource, operation)), `${type} ${resource}/${operation}`).toBe(true);
    // The eight known by heart still count, whatever the operation.
    expect(sendsMessage({ type: "n8n-nodes-base.slack", parameters: { resource: "channel", operation: "create" } })).toBe(true);
    expect(stepRole(step("microsoftOutlook", "message", "send"))).toBe("message");
  });

  it("does not take a step that reads, or an ordinary write, for a message", () => {
    const not: Array<[string, string, string]> = [
      ["microsoftOutlook", "message", "getAll"], ["microsoftOutlook", "message", "get"], ["microsoftOutlook", "message", "delete"], ["microsoftOutlook", "message", "update"],
      ["notion", "databasePage", "create"], ["hubspot", "contact", "create"], ["airtable", "record", "update"], ["clickUp", "task", "create"], ["set", "", ""], ["code", "", ""],
    ];
    for (const [type, resource, operation] of not) expect(sendsMessage(step(type, resource, operation)), `${type} ${resource}/${operation}`).toBe(false);
    expect(sendsMessage({ type: "@n8n/n8n-nodes-langchain.agent", parameters: { operation: "send" } })).toBe(false); // an AI step only answers
    expect(sendsMessage({ type: "n8n-nodes-base.httpRequest", parameters: { method: "POST" } })).toBe(false); // web calls have their own rule
    expect(stepRole(step("notion", "databasePage", "create"))).toBe("other");
  });

  it("leaves such a step off in the office's test copy, even with the owner's yes to test records", () => {
    const copy = makeTestCopy(workflow(), ME, "abc123", { credentials: LOGINS, auto: { allowWrites: true, testChannels: [] } });
    expect(byName(copy.workflow, "Email The Patient").disabled).toBe(true);
    expect(copy.switchedOff).toContain("Email The Patient");
    expect(copy.changes).toContain('"Email The Patient": switched off for the test (it could message real people or change another system).');
    // The ordinary write still runs, as the owner allowed.
    expect(byName(copy.workflow, "Save Booking").disabled).not.toBe(true);
    expect(copy.changes).toContain('"Save Booking": runs for real in the test and writes into the real place (test data only, marked [TEST]).');
    // Before every run the copy in n8n is checked again: switched back on, it is not run.
    const tampered = structuredClone(copy.workflow);
    byName(tampered, "Email The Patient").disabled = false;
    expect(unsafeNodes(tampered, ME, { mustStayOff: copy.switchedOff }).join(" ")).toContain('"Email The Patient" (messaging node) is switched on.');
  });

  it("asks the owner about it as a message step, not as a place to write test records", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Clinic");
    const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
    const add = (agent: string, json: unknown) => insertRun(db, { job_id: job.id, agent_id: agent, status: "done", output_json: JSON.stringify(json), finished_at: new Date().toISOString() });
    add("maya", SAMPLE_BRIEF); add("arjun", SAMPLE_REQUIREMENTS); add("lena", SAMPLE_ARCHITECTURE); add("rosa", SAMPLE_QA_PASS);
    add("kai", { ...SAMPLE_BUILD, workflow: workflow(), credentialPlaceholders: [] });
    updateJob(db, job.id, { stage: "done", status: "done" });
    const ask = await prepareAsk(db, job.id, null);
    expect(ask.writes.map((w) => w.step)).toEqual(["Save Booking"]);
    expect(ask.messages.map((m) => [m.nodeType, m.steps])).toEqual([["n8n-nodes-base.microsoftOutlook", ["Email The Patient"]]]);
    expect(ask.messages[0].param).toBeNull(); // it cannot be pointed at a test channel, so it stays off and is reported as not tested
  });
});

describe("a step that runs another workflow, or a command, never runs in a test", () => {
  it("is switched off in every kind of test copy: the office's own, the one for testing by hand, and Hana's", () => {
    const copies = [
      makeTestCopy(workflow(), ME, "abc123", { credentials: LOGINS, auto: { allowWrites: true, testChannels: [] } }),
      makeTestCopy(workflow(), ME, "abc123", { credentials: LOGINS }),
      makeTestCopy(workflow(), ME, "abc123", { credentials: LOGINS, liveWorkflow: true }),
    ];
    for (const copy of copies) {
      expect(byName(copy.workflow, "Run Reminder Workflow").disabled).toBe(true);
      expect(copy.switchedOff).toContain("Run Reminder Workflow");
      expect(copy.changes).toContain('"Run Reminder Workflow": switched off for the test (it runs another workflow or a command, which a test cannot make safe).');
    }
    for (const type of ["executeCommand", "ssh", "ftp"]) {
      const wf = workflow();
      (wf.nodes[3] as { type: string }).type = `n8n-nodes-base.${type}`;
      expect(byName(makeTestCopy(wf, ME, "abc123", { credentials: LOGINS, auto: { allowWrites: true, testChannels: [] } }).workflow, "Run Reminder Workflow").disabled, type).toBe(true);
    }
  });

  it("is refused before a run when it was switched on again in n8n", () => {
    const copy = makeTestCopy(workflow(), ME, "abc123", { credentials: LOGINS, auto: { allowWrites: true, testChannels: [] } });
    expect(unsafeNodes(copy.workflow, ME, { mustStayOff: copy.switchedOff })).toEqual([]);
    const tampered = structuredClone(copy.workflow);
    byName(tampered, "Run Reminder Workflow").disabled = false;
    const problems = unsafeNodes(tampered, ME, {}).join(" ");
    expect(problems).toContain('"Run Reminder Workflow" (it runs another workflow or a command) is switched on.');
  });

  it("is on the office's \"Can't do yet\" list, with an upgrade", () => {
    const rows = listCantDo(openDb(":memory:"));
    expect(rows.find((r) => r.kind === "sub_workflow_off")!.upgrade).toContain("Make a [TEST] copy of the other workflow too");
    expect(rows.find((r) => r.kind === "side_effect_messages")!.now_text).toContain("a calendar event that emails its guests");
    expect(rows.find((r) => r.kind === "message_step_off")!.now_text).toContain("told from what the step does, for any app");
  });
});
