import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_HANDOVER_PASSES, checkHandover, handoverForKai, handoverSummary, itemsForKai, ownerList, renderHandoverMd, renderOwnerListMd,
} from "@/lib/handover/check";
import { describesStep, hasDefinition, isShown, parseDefinition, variantOfNode, variantOfPlanStep } from "@/lib/handover/definition";
import { lacksDoc, nodeTypeDocs, readFetchedDoc, saveFetchedDoc } from "@/lib/knowledge";
import type { Build } from "@/lib/schemas/team";
import { BROKEN_BUILD, DEFS, LISTS, LOGINS, NOOP_DEF, NOTION_CREATE_DEF, SLACK_POST_DEF, WEBHOOK_DEF, fakeN8n, fixedBuild, noDefinition } from "./handover-fixtures";

const build = (b: unknown = BROKEN_BUILD) => structuredClone(b) as Build;
const nodeOf = (b: Build, name: string) => b.workflow.nodes.find((n) => n.name === name)!;
const itemsOf = (r: Awaited<ReturnType<typeof checkHandover>>, kind: string) => r.items.filter((i) => i.kind === kind);

describe("reading n8n's definition of a step", () => {
  it("finds the login types, the setting names and the step's own name", () => {
    const d = parseDefinition(NOTION_CREATE_DEF);
    expect(d.parsed).toBe(true);
    expect(d.displayName).toBe("Notion");
    expect(d.credentialTypes).toEqual(["notionApi", "notionOAuth2Api"]);
    expect(d.settings).toEqual(["resource", "operation", "authentication", "dataSourceId", "title", "propertiesUi", "blockUi", "options", "simple"]);
    expect(d.choices.authentication).toEqual(["apiKey", "oAuth2"]);
    expect(d.pinned).toEqual({ resource: "databasePage", operation: "create" });
  });

  it("finds every field with a real lookup, however deep it sits", () => {
    const d = parseDefinition(NOTION_CREATE_DEF);
    expect(d.lookups.map((l) => `${l.path} ${l.kind} ${l.method}`)).toEqual([
      "dataSourceId listSearch getDataSources",
      "propertiesUi.propertyValues.key loadOptions getDataSourcePropertiesOptions",
      "propertiesUi.propertyValues.peopleValue loadOptions getUsers",
      "blockUi.blockValues.type loadOptions getBlockTypes",
      "blockUi.blockValues.text.text.database listSearch getDatabases",
    ]);
    expect(d.lookups[0].modes).toEqual(["list", "id"]);
    // "type" under propertyValues has no lookup; "type" under blockValues has one: the path keeps them apart.
    expect(d.lookups.some((l) => l.path === "propertiesUi.propertyValues.type")).toBe(false);
  });

  it("reads when a field is shown, and keeps a setting whose type starts on a later line in its place", () => {
    const d = parseDefinition(SLACK_POST_DEF);
    expect(d.credentialTypes).toEqual(["slackApi", "slackOAuth2Api"]);
    expect(d.settings).toEqual(["resource", "operation", "authentication", "select", "channelId", "user", "messageType", "text", "otherOptions"]);
    const channel = d.lookups.find((l) => l.path === "channelId")!;
    expect(channel).toMatchObject({ kind: "listSearch", method: "getChannels", show: { select: ["channel"] }, modes: ["list", "id", "name", "url"] });
    expect(d.lookups.map((l) => l.path)).toContain("otherOptions.ephemeral.ephemeralValues.user");
    expect(isShown(channel.show, { select: "channel" })).toBe(true);
    expect(isShown(channel.show, { select: "user" })).toBe(false);
    expect(isShown(channel.show, {})).toBeNull();
    expect(isShown(channel.show, { select: "={{ $json.to }}" })).toBeNull();
  });

  it("reads a step type that has no kinds (written as an interface), and one whose sign-in may be none", () => {
    expect(parseDefinition(NOOP_DEF)).toMatchObject({ parsed: true, settings: ["emptyGroupAnchor"], credentialTypes: [], lookups: [] });
    const hook = parseDefinition(WEBHOOK_DEF);
    expect(hook.settings).toEqual(["httpMethod", "path", "authentication", "responseMode", "options"]);
    expect(hook.choices.authentication).toContain("none");
  });

  it("does not trust a text it cannot read, and knows when n8n had no definition", () => {
    expect(parseDefinition("")).toMatchObject({ parsed: false, settings: [] });
    expect(parseDefinition("interface Credentials {\n  aApi: CredentialReference;\n}\nsomething else")).toMatchObject({ parsed: false, credentialTypes: ["aApi"] });
    expect(hasDefinition(`# TypeScript Type Definitions\n\n${NOTION_CREATE_DEF}`, "n8n-nodes-base.notion")).toBe(true);
    expect(hasDefinition(noDefinition("n8n-nodes-base.notion"), "n8n-nodes-base.notion")).toBe(false);
  });

  it("knows whether a definition is for exactly this kind of step", () => {
    const d = parseDefinition(NOTION_CREATE_DEF);
    expect(describesStep(d, { resource: "databasePage", operation: "create" })).toBe(true);
    expect(describesStep(d, { resource: "databasePage", operation: "update" })).toBe(false);
    expect(describesStep(d, {})).toBe(false);
  });

  it("names the kind of a built step and of a planned step", () => {
    expect(variantOfNode({ type: "n8n-nodes-base.notion", typeVersion: 3, parameters: { resource: "databasePage", operation: "create" } })).toEqual({ type: "n8n-nodes-base.notion", resource: "databasePage", operation: "create", mode: undefined, version: "3" });
    expect(variantOfNode({ type: "n8n-nodes-base.switch", typeVersion: 3.5, parameters: { mode: "rules", operation: "={{ $json.op }}" } })).toMatchObject({ mode: "rules", operation: undefined });
    expect(variantOfPlanStep({ nodeType: "n8n-nodes-base.slack", operation: "message / post" })).toEqual({ type: "n8n-nodes-base.slack", resource: "message", operation: "post" });
    expect(variantOfPlanStep({ nodeType: "n8n-nodes-base.set", operation: null })).toEqual({ type: "n8n-nodes-base.set" });
  });
});

describe("Kai's check of every step, against the owner's n8n", () => {
  it("finds what went wrong in the real example: stand-ins, a made-up setting name, the wrong login type", async () => {
    const n8n = fakeN8n();
    const r = await checkHandover(build(), n8n.tools);
    expect(r.live).toBe(true);
    expect(r.steps).toBe(4); // the sticky note is not a step

    // The Notion step was built for the login type the owner has: the real login is put on it, nothing else changes.
    expect(nodeOf(r.build, "Create Lead Page").credentials).toEqual({ notionApi: { id: "cred-notion", name: "Notion account" } });
    expect(r.changed).toEqual(['Your saved login "Notion account" was put on the step "Create Lead Page".']);

    // The Slack step was built for a login type the owner does not have: Kai gets the real one, with its type.
    const [login] = itemsOf(r, "login");
    expect(login.steps).toEqual(["Post New Lead"]);
    expect(login.kai).toContain('"Slack account" (type slackOAuth2Api, id cred-slack)');
    expect(login.kai).toContain("slackApi, slackOAuth2Api");
    expect(login.kai).toContain("sign-in setting");
    expect(nodeOf(r.build, "Post New Lead").credentials).toEqual({ slackApi: { id: "REPLACE_ME", name: "Slack (client)" } });

    // "databaseId" is not a setting of this step.
    const [setting] = itemsOf(r, "setting");
    expect(setting.kai).toContain('the setting "databaseId", which this step does not have');
    expect(setting.kai).toContain("dataSourceId");

    // The chooser the step does have is empty: Kai gets what really exists.
    const unfilled = itemsOf(r, "unfilled");
    const chooser = unfilled.find((i) => i.steps[0] === "Create Lead Page")!;
    expect(chooser.kai).toContain('- "Leads" (value "ds-leads-1")');
    expect(chooser.kai).toContain('"mode": "list"');

    // A value nobody knows: straight to the owner, with Kai's own note. The stand-in under the made-up setting is not listed twice.
    const slug = unfilled.find((i) => i.steps[0] === "Only Discovery Calls")!;
    expect(slug.kai).toBeNull();
    expect(slug.owner).toContain("REPLACE_WITH_EVENT_SLUG");
    expect(slug.owner).toContain("double-click the step");
    expect(slug.owner).toContain("Kai's note: Event slug");
    expect(unfilled).toHaveLength(2);

    // What exists was confirmed, by name and by value.
    expect(r.confirmed).toContain('"Post New Lead": channelId "all-new-leads" exists (read through your login "Slack account").');
    expect(r.confirmed.some((c) => c.includes('propertiesUi.propertyValues[0].key "Email" exists'))).toBe(true);

    expect(itemsForKai(r).map((i) => i.kind).sort()).toEqual(["login", "setting", "unfilled"]);
    expect(handoverSummary(r, false)).toBe("Checked all 4 steps: 3 things to fill in from your n8n. Filling them in now.");
  });

  it("asks n8n for each step exactly as it is built, and reads lists with the step's own login", async () => {
    const n8n = fakeN8n();
    await checkHandover(build(), n8n.tools);
    expect(n8n.asked.definitions).toContainEqual({ nodeId: "n8n-nodes-base.notion", resource: "databasePage", operation: "create", mode: undefined, version: "3" });
    expect(n8n.asked.validated).toEqual(["Booking Webhook", "Only Discovery Calls", "Create Lead Page", "Post New Lead"]);
    const channels = n8n.asked.lookups.find((l) => l.methodName === "getChannels")!;
    expect(channels).toMatchObject({ nodeType: "n8n-nodes-base.slack", version: 2.7, methodType: "listSearch", credentialType: "slackOAuth2Api", credentialId: "cred-slack" });
    expect(n8n.asked.lookups.find((l) => l.methodName === "getDataSources")).toMatchObject({ credentialType: "notionApi", credentialId: "cred-notion" });
  });

  it("is satisfied once Kai applied the findings: only the value nobody knows is left for the owner", async () => {
    const r = await checkHandover(build(fixedBuild()), fakeN8n().tools);
    expect(itemsForKai(r)).toEqual([]);
    expect(r.items.map((i) => i.kind)).toEqual(["unfilled"]);
    expect(r.changed).toEqual([]);
    expect(r.confirmed).toContain('"Create Lead Page": dataSourceId "Leads" exists (read through your login "Notion account").');
    expect(handoverSummary(r, true)).toBe('Checked all 4 steps against your n8n: 4 values confirmed or filled in. 1 thing is on your "You must do this" list.');
    expect(ownerList(r)).toHaveLength(1);
  });

  it("turns a chooser given by name into the real ID by itself", async () => {
    const b = build(fixedBuild());
    nodeOf(b, "Create Lead Page").parameters.dataSourceId = { __rl: true, mode: "list", value: "", cachedResultName: "leads" };
    const r = await checkHandover(b, fakeN8n().tools);
    expect(nodeOf(r.build, "Create Lead Page").parameters.dataSourceId).toEqual({ __rl: true, mode: "list", value: "ds-leads-1", cachedResultName: "Leads" });
    expect(r.changed).toEqual(['"Create Lead Page": "Leads" (dataSourceId) was found through your login "Notion account" and its real ID was filled in.']);
    expect(itemsForKai(r)).toEqual([]);
    // The build that was handed in is not touched.
    expect((nodeOf(b, "Create Lead Page").parameters.dataSourceId as { value: string }).value).toBe("");
  });

  it("says so when a name or an ID does not exist in the account, and points at the login's account (the owner's lesson)", async () => {
    const b = build(fixedBuild());
    (nodeOf(b, "Post New Lead").parameters.channelId as { value: string }).value = "new-leads";
    nodeOf(b, "Create Lead Page").parameters.dataSourceId = { __rl: true, mode: "list", value: "", cachedResultName: "Customers" };
    const r = await checkHandover(b, fakeN8n().tools);
    const missing = itemsOf(r, "not_found");
    const channel = missing.find((i) => i.steps[0] === "Post New Lead")!;
    expect(channel.kai).toContain('"new-leads", but that does not exist in the account behind the login "Slack account"');
    expect(channel.kai).toContain('- "all-new-leads" (value "C111")');
    expect(channel.owner).toContain("connected to a different account or workspace");
    expect(channel.owner).toContain('Credentials, open "Slack account"');
    const named = missing.find((i) => i.steps[0] === "Create Lead Page")!;
    expect(named.problem).toContain('Kai named "Customers", which is not in the list');
    expect(nodeOf(r.build, "Create Lead Page").parameters.dataSourceId).toMatchObject({ value: "" });
  });

  it("puts a login on the owner's list when no saved login of an accepted type exists, with the clicks", async () => {
    const r = await checkHandover(build(), fakeN8n({ logins: LOGINS.filter((l) => l.type !== "slackOAuth2Api") }).tools);
    const [login] = itemsOf(r, "login");
    expect(login.kai).toBeNull();
    expect(login.owner).toContain("Slack: your n8n has no saved login");
    expect(login.owner).toContain('"Add credential", search for "Slack"');
    // Without a login the channel cannot be looked up: that is said, not guessed.
    expect(r.notChecked.some((n) => n.includes('"Post New Lead"') && n.includes("no saved login yet"))).toBe(true);
  });

  it("asks Kai to choose when several saved logins fit, and takes the one whose name he already used", async () => {
    const two = [...LOGINS, { id: "cred-notion-2", name: "Notion (other client)", type: "notionApi" }];
    const several = await checkHandover(build(), fakeN8n({ logins: two }).tools);
    const login = itemsOf(several, "login").find((i) => i.steps[0] === "Create Lead Page")!;
    expect(login.kai).toContain('- "Notion account" (type notionApi, id cred-notion)');
    expect(login.kai).toContain('- "Notion (other client)" (type notionApi, id cred-notion-2)');
    expect(login.kai).toContain("use the one the plan names");
    expect(login.owner).toContain('one of: "Notion account", "Notion (other client)"');

    const b = build();
    nodeOf(b, "Create Lead Page").credentials = { notionApi: { id: "REPLACE_ME", name: "Notion (other client)" } };
    const byName = await checkHandover(b, fakeN8n({ logins: two }).tools);
    expect(nodeOf(byName.build, "Create Lead Page").credentials).toEqual({ notionApi: { id: "cred-notion-2", name: "Notion (other client)" } });
  });

  it("leaves a step alone whose sign-in may be none, and a login that is already real", async () => {
    const r = await checkHandover(build(fixedBuild()), fakeN8n().tools);
    expect(itemsOf(r, "login")).toEqual([]);
    expect(nodeOf(r.build, "Booking Webhook").credentials).toBeUndefined();
    // A webhook that asks for a header login but has none is a finding.
    const b = build(fixedBuild());
    nodeOf(b, "Booking Webhook").parameters.authentication = "headerAuth";
    const strict = await checkHandover(b, fakeN8n().tools);
    expect(itemsOf(strict, "login")[0].steps).toEqual(["Booking Webhook"]);
  });

  it("wants a readable reason on every switched-off step", async () => {
    const b = build(fixedBuild());
    nodeOf(b, "Post New Lead").disabled = true;
    const off = await checkHandover(b, fakeN8n().tools);
    expect(itemsOf(off, "switched_off")[0].kai).toContain('write the reason in the step\'s "notes"');
    expect(itemsOf(off, "switched_off")[0].owner).toContain("switched off and nobody wrote why");
    nodeOf(b, "Post New Lead").notes = "Off until the client has made the channel.";
    expect(itemsOf(await checkHandover(b, fakeN8n().tools), "switched_off")).toEqual([]);
  });

  it("passes on what n8n's own check of a step says", async () => {
    const r = await checkHandover(build(fixedBuild()), fakeN8n({ invalid: { "Post New Lead": ['Field "parameters.text" has wrong type: expected string, got undefined.'] } }).tools);
    const [item] = itemsOf(r, "n8n_check");
    expect(item.kai).toContain('n8n\'s own check of "Post New Lead" says: Field "parameters.text" has wrong type');
    expect(r.definitions.map((d) => d.step)).toEqual(["Post New Lead"]);
  });

  it("does not judge a step by a definition of another kind or version of it", async () => {
    // n8n only has the "create" definition; the step is an "update".
    const b = build(fixedBuild());
    Object.assign(nodeOf(b, "Create Lead Page").parameters, { operation: "update", pageId: { __rl: true, mode: "id", value: "={{ $json.id }}" } });
    const r = await checkHandover(b, fakeN8n().tools);
    expect(itemsOf(r, "setting")).toEqual([]);
    expect(r.notChecked.some((n) => n.includes('no exact definition') && n.includes('"Create Lead Page"'))).toBe(true);
    // The login types are still known, so the login is still checked.
    expect(itemsOf(r, "login")).toEqual([]);
  });

  it("falls back to the newest version's definition for logins only, when n8n does not know the step's version", async () => {
    const n8n = fakeN8n();
    const real = n8n.tools.nodeDefinitions;
    n8n.tools.nodeDefinitions = async (q) => (q[0].version ? noDefinition(q[0].nodeId) : real(q));
    const r = await checkHandover(build(), n8n.tools);
    expect(itemsOf(r, "setting")).toEqual([]); // setting names are not judged by another version
    expect(nodeOf(r.build, "Create Lead Page").credentials).toEqual({ notionApi: { id: "cred-notion", name: "Notion account" } });
  });

  it("reports what it could not look up, grouped, instead of guessing", async () => {
    const lists = { ...LISTS, getDataSourcePropertiesOptions: new Error('n8n could not do "explore_node_resources": {"results":[],"error":"No data source ID selected"}') };
    const r = await checkHandover(build(fixedBuild()), fakeN8n({ lists }).tools);
    expect(r.notChecked).toContain('"Create Lead Page": 2 values could not be looked up (propertiesUi.propertyValues[0].key, propertiesUi.propertyValues[1].key): No data source ID selected.');
    expect(itemsOf(r, "not_found")).toEqual([]);
  });

  it("reads each real list once, and stops at the limit", async () => {
    const b = build(fixedBuild());
    const n8n = fakeN8n();
    await checkHandover(b, n8n.tools);
    // Two fields of one step share the list of the data source's fields.
    expect(n8n.asked.lookups.filter((l) => l.methodName === "getDataSourcePropertiesOptions")).toHaveLength(1);
    const few = fakeN8n();
    const limited = await checkHandover(b, few.tools, { maxLookups: 1 });
    expect(few.asked.lookups).toHaveLength(1);
    expect(limited.notChecked.some((n) => n.startsWith("Only the first 1 real lists were read"))).toBe(true);
  });

  it("hands each exact definition n8n gave to whoever keeps them", async () => {
    const kept: string[] = [];
    await checkHandover(build(), fakeN8n().tools, { onDefinition: (v) => kept.push(`${v.type} ${v.resource ?? "-"}/${v.operation ?? "-"}`) });
    expect(kept.sort()).toEqual(["n8n-nodes-base.notion databasePage/create", "n8n-nodes-base.slack message/post", "n8n-nodes-base.webhook -/-"]);
  });

  it("checks the error workflow's steps as well", async () => {
    const b = build(fixedBuild());
    b.errorWorkflow = {
      name: "Sample: error alerts",
      nodes: [
        { id: "e1", name: "On Error", type: "n8n-nodes-base.errorTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
        { ...structuredClone(nodeOf(b, "Post New Lead")), id: "e2", name: "Post Error Alert", credentials: { slackApi: { id: "REPLACE_ME", name: "Slack (client)" } } },
      ],
      connections: { "On Error": { main: [[{ node: "Post Error Alert", type: "main", index: 0 }]] } },
      settings: {},
    };
    const r = await checkHandover(b, fakeN8n().tools);
    expect(r.steps).toBe(6);
    const [login] = itemsOf(r, "login");
    expect(login).toMatchObject({ workflow: "error", steps: ["Post Error Alert"] });
    expect(login.owner).toContain('"Post Error Alert (error workflow)"');
  });
});

describe("Kai's check without a line to n8n", () => {
  it("checks what the build itself shows, says what it could not check, and sends nothing back to Kai", async () => {
    const r = await checkHandover(build(), null);
    expect(r.live).toBe(false);
    expect(r.notChecked[0]).toContain("N8N_MCP_TOKEN is not set");
    expect(itemsForKai(r)).toEqual([]);
    expect(itemsOf(r, "login").map((i) => i.steps)).toEqual([["Create Lead Page"], ["Post New Lead"]]);
    // Both stand-ins are found, also the one under the made-up setting name (nothing says it is made up).
    expect(itemsOf(r, "unfilled").map((i) => i.steps[0]).sort()).toEqual(["Create Lead Page", "Only Discovery Calls"]);
    expect(handoverSummary(r, true)).toContain("(your n8n was not asked)");
  });

  it("still sends a switched-off step without a reason back to Kai", async () => {
    const b = build();
    nodeOf(b, "Post New Lead").disabled = true;
    expect(itemsForKai(await checkHandover(b, null)).map((i) => i.kind)).toEqual(["switched_off"]);
  });

  it("carries on with the build alone when n8n cannot be reached", async () => {
    const r = await checkHandover(build(), fakeN8n({ logins: new Error("Could not reach n8n at https://n8n.example.test.") }).tools);
    expect(r.live).toBe(false);
    expect(r.notChecked[0]).toContain("Your n8n could not be asked (Could not reach n8n");
    expect(itemsForKai(r)).toEqual([]);
  });
});

describe("what Kai and the owner are shown", () => {
  it("gives Kai the findings with the real lists, the stand-ins still open, and the exact definitions", async () => {
    const text = handoverForKai(await checkHandover(build(), fakeN8n().tools));
    expect(text).toContain("Your check of every step found these. Fix each one and change nothing else");
    expect(text).toContain('- "Leads" (value "ds-leads-1")');
    expect(text).toContain("## Still not filled in");
    expect(text).toContain('"Only Discovery Calls", conditions.conditions[0].rightValue still holds the stand-in "REPLACE_WITH_EVENT_SLUG"');
    expect(text).toContain('### For the step "Create Lead Page"');
    expect(text).toContain("NotionV3DatabasePageCreateParams");
    expect(text).toContain('### For the step "Post New Lead"');
  });

  it("gives the owner a numbered list with where to click, and says when nothing is left", async () => {
    const r = await checkHandover(build(fixedBuild()), fakeN8n().tools);
    const md = renderHandoverMd(r);
    expect(md).toContain("### You must do this\n1. The step \"Only Discovery Calls\"");
    expect(md).toContain("### Confirmed in your real accounts");
    expect(renderOwnerListMd(r, "Sample")).toContain("# You must do this: Sample");

    const clean = build(fixedBuild());
    (nodeOf(clean, "Only Discovery Calls").parameters.conditions as { conditions: Array<{ rightValue: string }> }).conditions[0].rightValue = "discovery-call";
    const none = await checkHandover(clean, fakeN8n().tools);
    expect(none.items).toEqual([]);
    expect(renderHandoverMd(none)).toContain("_Nothing. Every value, login and name is filled in._");
    expect(handoverSummary(none, true)).toContain("Nothing is left for you.");
  });

  it("sends Kai back at most twice", () => {
    expect(MAX_HANDOVER_PASSES).toBe(2);
  });
});

describe("definitions the office fetched itself", () => {
  it("keeps one file per kind of step and adds it to Kai's input only where the hand-kept file says nothing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-defs-"));
    try {
      const notion = { type: "n8n-nodes-base.notion", resource: "databasePage", operation: "create" };
      // No hand-kept Notion file exists in the office's knowledge folder.
      expect(lacksDoc(notion, dir)).toBe(true);
      expect(nodeTypeDocs([notion.type], [notion], dir).missing).toEqual([notion.type]);

      saveFetchedDoc(notion, NOTION_CREATE_DEF, dir);
      expect(readFetchedDoc(notion, dir)).toContain("NotionV3DatabasePageCreateParams");
      expect(lacksDoc(notion, dir)).toBe(false);
      const docs = nodeTypeDocs([notion.type], [notion, notion], dir);
      expect(docs.missing).toEqual([]);
      expect(docs.docs).toContain("fetched by the office");
      expect(docs.docs.split("NotionV3DatabasePageCreateParams = {").length).toBe(2); // once, though asked for twice

      // Slack has a hand-kept file that describes "message / post": nothing is added for that kind.
      const post = { type: "n8n-nodes-base.slack", resource: "message", operation: "post" };
      expect(lacksDoc(post, dir)).toBe(false);
      // Another kind of Slack step is not in the hand-kept file: the fetched one is added beside it.
      const create = { type: "n8n-nodes-base.slack", resource: "channel", operation: "create" };
      expect(lacksDoc(create, dir)).toBe(true);
      saveFetchedDoc(create, "## n8n-nodes-base.slack (v27)\nFETCHED-CHANNEL-CREATE", dir);
      const slack = nodeTypeDocs([post.type], [post, create], dir).docs;
      expect(slack).toContain("# n8n-nodes-base.slack");
      expect(slack).toContain("FETCHED-CHANNEL-CREATE");
      // Two modes of one step type do not overwrite each other.
      saveFetchedDoc({ type: "n8n-nodes-base.switch", mode: "rules" }, "RULES", dir);
      saveFetchedDoc({ type: "n8n-nodes-base.switch", mode: "expression" }, "EXPRESSION", dir);
      expect(readFetchedDoc({ type: "n8n-nodes-base.switch", mode: "rules" }, dir)).toContain("RULES");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The fixtures stand for the owner's n8n: keep them honest.
describe("the stand-in for n8n", () => {
  it("answers like n8n: a definition per step type, or '# Errors' when it has none", async () => {
    const n8n = fakeN8n();
    expect(await n8n.tools.nodeDefinitions([{ nodeId: "n8n-nodes-base.slack" }])).toContain(DEFS["n8n-nodes-base.slack"]);
    expect(await n8n.tools.nodeDefinitions([{ nodeId: "n8n-nodes-base.unknown" }])).toContain("# Errors");
  });
});
