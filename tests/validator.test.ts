import { describe, expect, it } from "vitest";
import { mergeIntoCatalog, sanitizeExample } from "@/lib/examples";
import { loadCatalog } from "@/lib/knowledge";
import type { N8nWorkflow } from "@/lib/n8n-client";
import { renderValidationMd, validateWorkflows } from "@/lib/validator";
import { SAMPLE_WORKFLOW } from "./fixtures";

const catalog = loadCatalog();
const wf = () => structuredClone(SAMPLE_WORKFLOW) as unknown as Record<string, unknown> & { nodes: Array<Record<string, unknown>>; connections: Record<string, unknown> };
const failed = (r: ReturnType<typeof validateWorkflows>) => r.checks.filter((c) => !c.passed).map((c) => c.id);

describe("Rosa's validator", () => {
  it("passes a good workflow on every check, including the six from the spec", () => {
    const r = validateWorkflows({ workflow: wf() }, catalog);
    expect(r.ok).toBe(true);
    expect(r.checks.map((c) => c.id)).toEqual(expect.arrayContaining(["valid_json", "unique_names", "connections", "node_types", "secrets", "trigger"]));
    expect(renderValidationMd(r)).toContain("All checks passed.");
  });

  it("accepts raw JSON text and rejects text that is not JSON", () => {
    expect(validateWorkflows({ workflow: JSON.stringify(SAMPLE_WORKFLOW) }, catalog).ok).toBe(true);
    const bad = validateWorkflows({ workflow: '{"name": "x", nodes: [' }, catalog);
    expect(failed(bad)).toContain("valid_json");
    expect(bad.checks[0].details[0]).toMatch(/not valid JSON/);
    expect(failed(validateWorkflows({ workflow: { name: "x" } }, catalog))).toContain("valid_json");
  });

  it.each([
    ["node_types", (w: ReturnType<typeof wf>) => { w.nodes[1].type = "n8n-nodes-base.invented"; }],
    ["unique_names", (w: ReturnType<typeof wf>) => { w.nodes[4].name = "Parse Order"; }],
    ["connections", (w: ReturnType<typeof wf>) => { w.connections["Parse Order"] = { main: [[{ node: "Missing", type: "main", index: 0 }]] }; }],
    ["secrets", (w: ReturnType<typeof wf>) => { w.nodes[1].parameters = { token: "xoxb-1234567890-abcdefghij" }; }],
    ["expressions", (w: ReturnType<typeof wf>) => { w.nodes[3].parameters = { text: "={{ $('Parse Orders').item.json.items }}" }; }],
    ["connected", (w: ReturnType<typeof wf>) => { delete w.connections["Append Order"]; }],
    ["sticky_notes", (w: ReturnType<typeof wf>) => { w.nodes = w.nodes.filter((n) => n.type !== "n8n-nodes-base.stickyNote"); }],
    ["error_handling", (w: ReturnType<typeof wf>) => { for (const n of w.nodes) delete n.onError; }],
  ])("fails the %s check when it is broken", (id, breakIt) => {
    const w = wf();
    breakIt(w);
    const r = validateWorkflows({ workflow: w }, catalog);
    expect(r.ok).toBe(false);
    expect(failed(r)).toContain(id);
    expect(renderValidationMd(r)).toContain("❌");
  });

  it("fails the trigger check when there is no trigger", () => {
    const w = wf();
    w.nodes = w.nodes.filter((n) => n.type !== "n8n-nodes-base.gmailTrigger");
    delete w.connections["New Order Email"];
    expect(failed(validateWorkflows({ workflow: w }, catalog))).toContain("trigger");
  });

  it("accepts correct expression references in both syntaxes", () => {
    const w = wf();
    w.nodes[3].parameters = { text: "={{ $('Parse Order').item.json.items }} {{ $node[\"Append Order\"].json.row }}" };
    expect(validateWorkflows({ workflow: w }, catalog).ok).toBe(true);
  });

  it("checks the error workflow too: it must start with an Error Trigger", () => {
    const errWf = {
      name: "Errors",
      nodes: [
        { id: "1", name: "On Error", type: "n8n-nodes-base.errorTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
        { id: "2", name: "Tell Owner", type: "n8n-nodes-base.gmail", typeVersion: 2.2, position: [220, 0], parameters: {} },
      ],
      connections: { "On Error": { main: [[{ node: "Tell Owner", type: "main", index: 0 }]] } },
      settings: {},
    };
    expect(validateWorkflows({ workflow: wf(), errorWorkflow: errWf }, catalog).ok).toBe(true);
    const noTrigger = { ...errWf, nodes: [{ ...errWf.nodes[1] }], connections: {} };
    expect(failed(validateWorkflows({ workflow: wf(), errorWorkflow: noTrigger }, catalog))).toEqual(expect.arrayContaining(["error_trigger"]));
  });
});

describe("import my example", () => {
  const remote: N8nWorkflow = {
    id: "abc123", name: "Leads to CRM", active: true,
    nodes: [
      { id: "1", name: "Hook", type: "n8n-nodes-base.webhook", typeVersion: 2, position: [0, 0], parameters: { path: "leads" }, webhookId: "w-1" },
      { id: "2", name: "Call CRM", type: "n8n-nodes-base.pipedrive", typeVersion: 1, position: [200, 0], credentials: { pipedriveApi: { id: "77", name: "My Pipedrive" } },
        parameters: { resource: "person", headers: { Authorization: "Bearer abcdefghijklmnopqrstuvwxyz0123" }, apiKey: "sk-live-secret-value-123" }, onError: "continueRegularOutput" },
      { id: "3", name: "Poll", type: "n8n-nodes-base.pipedriveTrigger", typeVersion: 1.1, position: [0, 200], parameters: {} },
    ],
    connections: { Hook: { main: [[{ node: "Call CRM", type: "main", index: 0 }]] } },
    settings: {},
  };

  it("removes credential ids and anything that looks like a secret", () => {
    const e = sanitizeExample(remote, "2026-11-12T00:00:00.000Z");
    const text = JSON.stringify(e);
    expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz0123");
    expect(text).not.toContain("sk-live-secret-value-123");
    expect(text).not.toContain("My Pipedrive");
    expect(text).not.toContain('"77"');
    expect(e.nodes[1]).toMatchObject({ credentialTypes: ["pipedriveApi"], onError: "continueRegularOutput" });
    expect(e.nodes[1].parameters).toMatchObject({ resource: "person", apiKey: "REDACTED", headers: { Authorization: "REDACTED" } });
    expect(e.redacted).toHaveLength(2);
    expect(e.source).toMatchObject({ workflowId: "abc123", name: "Leads to CRM" });
  });

  it("adds new node types to the catalog and keeps known ones", () => {
    const e = sanitizeExample(remote, "2026-11-12T00:00:00.000Z");
    const m = mergeIntoCatalog(catalog, e);
    expect(m.added.sort()).toEqual(["n8n-nodes-base.pipedrive", "n8n-nodes-base.pipedriveTrigger"]);
    expect(m.catalog.find((n) => n.type === "n8n-nodes-base.pipedrive")).toMatchObject({ typeVersion: 1, isTrigger: false, displayName: "Pipedrive" });
    expect(m.catalog.find((n) => n.type === "n8n-nodes-base.pipedriveTrigger")).toMatchObject({ isTrigger: true });
    // the example uses an older webhook version: the catalog keeps the newer one
    expect(m.catalog.find((n) => n.type === "n8n-nodes-base.webhook")!.typeVersion).toBe(2.2);
    expect(m.bumped).toEqual([]);
    expect(m.catalog).toHaveLength(catalog.length + 2);
    // importing the same example twice adds nothing
    expect(mergeIntoCatalog(m.catalog, e).added).toEqual([]);
  });
});
