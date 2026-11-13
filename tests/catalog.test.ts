import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { catalogSummary, loadCatalog, nodeTypeDocs } from "@/lib/knowledge";
import { ArchitectureSchema } from "@/lib/schemas/team";
import { validateWorkflows } from "@/lib/validator";
import { SAMPLE_ARCHITECTURE } from "./fixtures";

/**
 * The node catalog: the node types Lena may plan with and Kai may build with.
 * Entries and parameter definitions come from the owner's n8n (MCP
 * search_nodes / get_node_types), never from memory.
 *
 * Added 2026-11-13: the Chat Trigger, and the parts an AI Agent needs to be
 * useful (memory and tools). The AI Agent itself was already in the catalog.
 */

const L = "@n8n/n8n-nodes-langchain.";
const catalog = () => Object.fromEntries(loadCatalog().map((n) => [n.type, n]));

describe("node catalog: Chat Trigger and AI Agent with tools", () => {
  it("has the Chat Trigger as a trigger, with the version the owner's n8n reports", () => {
    expect(catalog()[`${L}chatTrigger`]).toMatchObject({ displayName: "Chat Trigger", typeVersion: 1.5, isTrigger: true, description: "Runs the workflow when an n8n generated webchat is submitted" });
  });

  it("has the AI Agent (not a trigger) and the parts that plug into it: chat models, memory and tools", () => {
    const c = catalog();
    expect(c[`${L}agent`]).toMatchObject({ displayName: "AI Agent", typeVersion: 3.1, isTrigger: false });
    expect(c[`${L}agent`].hint).toContain("ai_tool");
    expect(c[`${L}memoryBufferWindow`]).toMatchObject({ displayName: "Simple Memory", typeVersion: 1.4, isTrigger: false });
    expect(c[`${L}toolWorkflow`]).toMatchObject({ displayName: "Call n8n Workflow Tool", typeVersion: 2.2, isTrigger: false });
    expect(c[`${L}toolCode`]).toMatchObject({ displayName: "Code Tool", typeVersion: 1.3, isTrigger: false });
    expect(c[`${L}toolThink`]).toMatchObject({ displayName: "Think Tool", typeVersion: 1.1, isTrigger: false });
    for (const model of ["lmChatGoogleGemini", "lmChatAnthropic", "lmChatOpenAi"]) expect(c[`${L}${model}`], model).toBeTruthy();
  });

  it("every node type is listed once, and Lena's and Kai's listing shows the new ones", () => {
    const types = loadCatalog().map((n) => n.type);
    expect(new Set(types).size).toBe(types.length);
    const listing = catalogSummary();
    expect(listing).toContain(`- ${L}chatTrigger (typeVersion 1.5) [trigger]: Runs the workflow when an n8n generated webchat is submitted`);
    expect(listing).toContain(`- ${L}toolWorkflow (typeVersion 2.2): Uses another n8n workflow as a tool.`);
  });

  it("has the real parameter definition for each of them, which is what Kai is given", () => {
    const types = ["chatTrigger", "agent", "memoryBufferWindow", "toolWorkflow", "toolCode", "toolThink"].map((t) => `${L}${t}`);
    const { docs, missing } = nodeTypeDocs(types);
    expect(missing).toEqual([]);
    for (const [name, marker] of [
      ["chatTrigger", "export interface LcChatTriggerV15Params"],
      ["agent", "export interface LcAgentV31Params"],
      ["memoryBufferWindow", "export interface LcMemoryBufferWindowV14Params"],
      ["toolWorkflow", "export interface LcToolWorkflowV22Params"],
      ["toolCode", "export interface LcToolCodeV13Params"],
      ["toolThink", "export interface LcToolThinkV11Params"],
    ]) {
      const file = fs.readFileSync(path.join(process.cwd(), "knowledge", "node-types", `n8n-nodes-langchain.${name}.md`), "utf8");
      expect(file, name).toContain(marker);
      expect(file, name).toContain("as reported by the owner's n8n instance");
      expect(file, name).not.toMatch(/&lt;|&gt;/); // readable text, not escaped HTML
      expect(docs).toContain(marker);
    }
    // Parameters Kai will need most, by their real names.
    expect(docs).toContain("responseMode?:");
    expect(docs).toContain("systemMessage?: string | Expression<string>;");
    expect(docs).toContain("sessionIdType?: 'fromInput' | 'customKey' | Expression<string>;");
    expect(docs).toContain("tools?: ToolInstance[];");
  });

  it("Lena can plan a chat workflow that starts with the Chat Trigger", () => {
    const step = (order: number, name: string, nodeType: string) => ({ ...SAMPLE_ARCHITECTURE.steps[0], order, name, nodeType });
    const plan = {
      ...SAMPLE_ARCHITECTURE,
      steps: [step(1, "Chat With Owner", `${L}chatTrigger`), step(2, "Research Agent", `${L}agent`), step(3, "Gemini Chat Model", `${L}lmChatGoogleGemini`), step(4, "Chat Memory", `${L}memoryBufferWindow`), step(5, "Think", `${L}toolThink`)],
    };
    const ok = ArchitectureSchema.safeParse(plan);
    expect(ok.success, JSON.stringify(ok.error?.issues)).toBe(true);
    // A plan with only the agent has no trigger and is still refused.
    expect(ArchitectureSchema.safeParse({ ...plan, steps: plan.steps.slice(1) }).success).toBe(false);
  });

  it("a chat workflow built from them passes Rosa's automatic checks: the model, memory and tools are parts of the agent, not unconnected nodes", () => {
    const node = (name: string, type: string, typeVersion: number, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ id: name, name, type, typeVersion, position: [0, 0] as [number, number], parameters, ...extra });
    const into = (kind: string) => ({ [kind]: [[{ node: "Research Agent", type: kind, index: 0 }]] });
    const workflow = {
      name: "Daily AI news: chat",
      nodes: [
        node("Chat With Owner", `${L}chatTrigger`, 1.5, { public: false, options: { responseMode: "lastNode" } }),
        node("Research Agent", `${L}agent`, 3.1, { promptType: "auto", options: { systemMessage: "You research AI news. Use the Think tool before you answer." } }, { onError: "continueRegularOutput" }),
        node("Gemini Chat Model", `${L}lmChatGoogleGemini`, 1.2, { modelName: "models/gemini-3.8-flash" }, { credentials: { googlePalmApi: { id: "REPLACE_ME", name: "Google Gemini(PaLM) Api account" } } }),
        node("Chat Memory", `${L}memoryBufferWindow`, 1.4, { sessionIdType: "fromInput", contextWindowLength: 5 }),
        node("Think", `${L}toolThink`, 1.1, {}),
        node("Find Videos", `${L}toolWorkflow`, 2.2, { description: "Finds new videos about a topic.", source: "database", workflowId: { __rl: true, mode: "id", value: "REPLACE_WITH_WORKFLOW_ID" } }),
        node("Note", "n8n-nodes-base.stickyNote", 1, { content: "## Chat\nAsk for a topic and the agent researches it." }),
      ],
      connections: {
        "Chat With Owner": { main: [[{ node: "Research Agent", type: "main", index: 0 }]] },
        "Gemini Chat Model": into("ai_languageModel"),
        "Chat Memory": into("ai_memory"),
        Think: into("ai_tool"),
        "Find Videos": into("ai_tool"),
      },
      settings: { executionOrder: "v1" },
    };
    const report = validateWorkflows({ workflow }, loadCatalog());
    expect(report.checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.details.join(" ")}`)).toEqual([]);
    // A newer version than the owner's n8n has is still refused.
    const tooNew = { ...workflow, nodes: workflow.nodes.map((n) => (n.name === "Chat With Owner" ? { ...n, typeVersion: 9 } : n)) };
    expect(validateWorkflows({ workflow: tooNew }, loadCatalog()).checks.find((c) => c.id === "node_types")!.passed).toBe(false);
  });
});
