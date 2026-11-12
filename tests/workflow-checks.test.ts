import { describe, expect, it } from "vitest";
import { catalogSummary, catalogTypes, loadCatalog, nodeTypeDocs } from "@/lib/knowledge";
import { ArchitectureSchema, BuildSchema } from "@/lib/schemas/team";
import { checkWorkflow, type Wf } from "@/lib/workflow-checks";
import { SAMPLE_ARCHITECTURE, SAMPLE_BUILD, SAMPLE_WORKFLOW } from "./fixtures";

const catalog = loadCatalog();
const wf = () => structuredClone(SAMPLE_WORKFLOW) as unknown as Wf;
const codes = (w: Wf, opts = {}) => checkWorkflow(w, catalog, opts).map((i) => i.code);

describe("node catalog", () => {
  it("has the core nodes with versions and trigger flags", () => {
    const types = catalogTypes();
    for (const t of ["n8n-nodes-base.webhook", "n8n-nodes-base.httpRequest", "n8n-nodes-base.googleSheets", "n8n-nodes-base.errorTrigger", "n8n-nodes-base.stickyNote"]) {
      expect(types.has(t), t).toBe(true);
    }
    expect(catalog.find((n) => n.type === "n8n-nodes-base.webhook")).toMatchObject({ isTrigger: true });
    expect(catalog.find((n) => n.type === "n8n-nodes-base.respondToWebhook")).toMatchObject({ isTrigger: false });
    expect(catalog.every((n) => typeof n.typeVersion === "number" && n.typeVersion > 0)).toBe(true);
    expect(catalogSummary()).toContain("n8n-nodes-base.googleSheets (typeVersion");
  });

  it("returns parameter docs for known nodes and reports the missing ones", () => {
    const r = nodeTypeDocs(["n8n-nodes-base.webhook", "n8n-nodes-base.notion"]);
    expect(r.docs).toContain("httpMethod");
    expect(r.missing).toEqual(["n8n-nodes-base.notion"]);
  });
});

describe("workflow checks", () => {
  it("passes a valid workflow", () => {
    expect(codes(wf(), { requireStickyNote: true })).toEqual([]);
  });

  it("rejects a node type that is not in the catalog", () => {
    const w = wf();
    w.nodes[1].type = "n8n-nodes-base.magicParser";
    expect(codes(w)).toContain("unknown_node_type");
  });

  it("rejects a typeVersion newer than the catalog knows", () => {
    const w = wf();
    w.nodes[2].typeVersion = 99;
    expect(codes(w)).toContain("wrong_type_version");
  });

  it("rejects duplicate node names and connections to missing nodes", () => {
    const w = wf();
    w.nodes[3].name = "Parse Order";
    expect(codes(w)).toEqual(expect.arrayContaining(["duplicate_node_name", "bad_connection"]));
    const w2 = wf();
    w2.connections["Ghost"] = { main: [[{ node: "Parse Order", type: "main", index: 0 }]] };
    expect(codes(w2)).toContain("bad_connection");
  });

  it("requires a trigger, and a sticky note when asked", () => {
    const w = wf();
    w.nodes = w.nodes.filter((n) => n.type !== "n8n-nodes-base.gmailTrigger");
    delete w.connections["New Order Email"];
    expect(codes(w)).toContain("no_trigger");
    const w2 = wf();
    w2.nodes = w2.nodes.filter((n) => n.type !== "n8n-nodes-base.stickyNote");
    expect(codes(w2, { requireStickyNote: true })).toContain("no_sticky_note");
    expect(codes(w2)).not.toContain("no_sticky_note");
  });

  it("flags hardcoded secrets but allows expressions and placeholders", () => {
    const w = wf();
    w.nodes[1].parameters = { headers: { Authorization: "Bearer abcdefghijklmnopqrstuvwxyz123456" } };
    expect(codes(w)).toContain("possible_secret");
    const w2 = wf();
    w2.nodes[1].parameters = { apiKey: "supersecretvalue123" };
    expect(codes(w2)).toContain("possible_secret");
    const ok = wf();
    ok.nodes[1].parameters = { apiKey: "={{ $env.KEY }}", token: "REPLACE_WITH_TOKEN", sheetId: "REPLACE_WITH_SHEET_ID" };
    expect(codes(ok)).toEqual([]);
  });
});

describe("agent schemas use the catalog", () => {
  it("accepts the sample architecture and build", () => {
    expect(ArchitectureSchema.safeParse(SAMPLE_ARCHITECTURE).success).toBe(true);
    expect(BuildSchema.safeParse(SAMPLE_BUILD).success).toBe(true);
  });

  it("rejects a plan with an invented node type, and one without a trigger", () => {
    const a = structuredClone(SAMPLE_ARCHITECTURE);
    a.steps[1].nodeType = "n8n-nodes-base.orderParser";
    const r = ArchitectureSchema.safeParse(a);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain("not in the node catalog");
    const b = structuredClone(SAMPLE_ARCHITECTURE);
    b.steps = b.steps.slice(1);
    expect(ArchitectureSchema.safeParse(b).success).toBe(false);
  });

  it("rejects a build whose workflow breaks a check, with a message Kai can act on", () => {
    const b = structuredClone(SAMPLE_BUILD);
    b.workflow.nodes = b.workflow.nodes.filter((n) => n.type !== "n8n-nodes-base.stickyNote");
    b.workflow.connections["Append Order"].main[0][0].node = "Nowhere";
    const r = BuildSchema.safeParse(b);
    expect(r.success).toBe(false);
    const text = JSON.stringify(r.error?.issues);
    expect(text).toContain("sticky notes");
    expect(text).toContain("Nowhere");
  });
});
