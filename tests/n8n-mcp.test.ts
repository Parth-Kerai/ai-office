import { describe, expect, it } from "vitest";
import { MCP_TOOLS, N8nMcpError, createN8nMcp, mcpFromEnv, mcpTokenSet, pinShapes, readRpcReply, startTestRun, testWithPins, type McpToolName } from "@/lib/n8n-mcp";
import type { N8nWorkflow } from "@/lib/n8n-client";

type Call = { url: string; headers: Record<string, string>; body: { id?: number; method: string; params?: Record<string, unknown> } };
type Reply = { status?: number; result?: unknown; error?: { message: string }; sse?: boolean; session?: string } | Error;

const TOKEN = "secret-token-value";

/** A fake n8n MCP address: answers each request from `answer`, records every call. */
function fakeMcp(answer: (c: Call) => Reply) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: JSON.parse(String(init?.body)) };
    calls.push(call);
    if (call.body.id === undefined) return new Response("", { status: 202 }); // a notification
    const r = answer(call);
    if (r instanceof Error) throw r;
    if ((r.status ?? 200) >= 400) return new Response("no", { status: r.status });
    const message = JSON.stringify({ jsonrpc: "2.0", id: call.body.id, ...(r.error ? { error: r.error } : { result: r.result ?? {} }) });
    const headers: Record<string, string> = { "content-type": r.sse ? "text/event-stream" : "application/json" };
    if (r.session) headers["mcp-session-id"] = r.session;
    return new Response(r.sse ? `event: message\ndata: ${message}\n\n` : message, { status: 200, headers });
  }) as typeof fetch;
  return { impl, calls };
}

const hello = { protocolVersion: "2025-06-18", serverInfo: { name: "n8n", version: "2.40.0" } };
const toolReply = (data: unknown) => ({ result: { content: [{ type: "text", text: JSON.stringify(data) }] } });
const make = (f: ReturnType<typeof fakeMcp>) => createN8nMcp({ baseUrl: "https://n8n.example.test/", token: TOKEN, fetchImpl: f.impl });

describe("n8n MCP client", () => {
  it("says hello once, then calls the tool, at /mcp-server/http with the token as a bearer header", async () => {
    const f = fakeMcp((c) => (c.body.method === "initialize" ? { result: hello, session: "s-1" } : toolReply({ data: [{ id: "c1", name: "Slack account", type: "slackOAuth2Api", secret: "x" }] })));
    const mcp = make(f);
    expect(await mcp.listCredentials()).toEqual([{ id: "c1", name: "Slack account", type: "slackOAuth2Api" }]);
    await mcp.listCredentials();

    expect(f.calls.map((c) => c.body.method)).toEqual(["initialize", "notifications/initialized", "tools/call", "tools/call"]);
    expect(f.calls.every((c) => c.url === "https://n8n.example.test/mcp-server/http")).toBe(true);
    expect(f.calls[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(f.calls[0].headers.accept).toContain("text/event-stream");
    // The session and the agreed version are sent on every later request.
    expect(f.calls[2].headers["mcp-session-id"]).toBe("s-1");
    expect(f.calls[2].headers["mcp-protocol-version"]).toBe("2025-06-18");
    expect(f.calls[2].body.params).toEqual({ name: "list_credentials", arguments: { limit: 200 } });
  });

  it("reads an answer that arrives as an event stream", async () => {
    const f = fakeMcp((c) => (c.body.method === "initialize" ? { result: hello, sse: true } : { ...toolReply({ results: [{ name: "all-new-leads", value: "C1" }] }), sse: true }));
    const found = await make(f).lookup({ nodeType: "n8n-nodes-base.slack", version: 2.7, methodName: "getChannels", methodType: "listSearch", credentialType: "slackOAuth2Api", credentialId: "c1" });
    expect(found).toEqual([{ name: "all-new-leads", value: "C1" }]);
  });

  it("picks the right answer out of a stream with other messages in it", () => {
    const stream = `data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n`;
    expect(readRpcReply("text/event-stream; charset=utf-8", stream, 7)?.result).toEqual({ ok: true });
    expect(readRpcReply("text/event-stream", stream, 8)).toBeNull();
    expect(readRpcReply("application/json", "not json", 1)).toBeNull();
  });

  it("only knows reads, one check and test runs: nothing that publishes, updates, creates or deletes", () => {
    // prepare_workflow_pin_data and test_workflow: the owner's yes of 2026-11-15, "only for switched-off [TEST] copies".
    expect([...MCP_TOOLS].sort()).toEqual(["execute_workflow", "explore_node_resources", "get_node_types", "list_credentials", "prepare_workflow_pin_data", "search_nodes", "test_workflow", "validate_node_config"]);
    expect(MCP_TOOLS.some((t) => /publish|update|archive|delete|create|restore|install|mutate/i.test(t))).toBe(false);
  });

  it("refuses any other n8n tool before a single request is sent", async () => {
    const f = fakeMcp(() => ({ result: hello }));
    for (const tool of ["publish_workflow", "update_workflow", "archive_workflow", "create_workflow_from_code", "restore_workflow_version"]) {
      await expect(make(f).callTool(tool as McpToolName, { workflowId: "w1" })).rejects.toThrow(/may not use/);
    }
    expect(f.calls).toHaveLength(0);
  });

  it("never starts a live run: execute_workflow is refused unless it is a manual run", async () => {
    const f = fakeMcp(() => ({ result: hello }));
    await expect(make(f).callTool("execute_workflow", { workflowId: "w1", executionMode: "production" })).rejects.toThrow(/never starts a live/);
    await expect(make(f).callTool("execute_workflow", { workflowId: "w1" })).rejects.toThrow(/never starts a live/);
    expect(f.calls).toHaveLength(0);
  });

  it("explains a rejected token with the exact clicks, and never repeats the token", async () => {
    const f = fakeMcp(() => ({ status: 401 }));
    const err = await make(f).listTools().catch((e: unknown) => e as N8nMcpError);
    expect(err).toBeInstanceOf(N8nMcpError);
    expect((err as N8nMcpError).status).toBe(401);
    expect((err as N8nMcpError).message).toMatch(/rejected the MCP access token.*Instance-level MCP/);
    expect((err as N8nMcpError).message).not.toContain(TOKEN);
  });

  it("can try again after a failed hello", async () => {
    let first = true;
    const f = fakeMcp((c) => {
      if (c.body.method === "initialize" && first) {
        first = false;
        return { status: 500 };
      }
      return c.body.method === "initialize" ? { result: hello } : { result: { tools: [{ name: "search_nodes", description: "d", inputSchema: { properties: { queries: {} } } }] } };
    });
    const mcp = make(f);
    await expect(mcp.listTools()).rejects.toThrow(/HTTP 500/);
    expect(await mcp.listTools()).toEqual([{ name: "search_nodes", description: "d", inputs: ["queries"] }]);
  });

  it("says so in plain words when n8n does not answer in time or cannot be reached", async () => {
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    await expect(make(fakeMcp(() => timeout)).listTools()).rejects.toThrow(/did not answer within 30 seconds/);
    await expect(make(fakeMcp(() => new Error("ENOTFOUND"))).listTools()).rejects.toThrow(/Could not reach n8n/);
  });

  it("turns a tool's own error and a refused request into an error", async () => {
    const tool = fakeMcp((c) => (c.body.method === "initialize" ? { result: hello } : { result: { isError: true, content: [{ type: "text", text: "Credential not found" }] } }));
    await expect(make(tool).listCredentials()).rejects.toThrow(/could not do "list_credentials": Credential not found/);
    const rpc = fakeMcp((c) => (c.body.method === "initialize" ? { result: hello } : { error: { message: "Unknown tool" } }));
    await expect(make(rpc).listCredentials()).rejects.toThrow(/refused the request: Unknown tool/);
  });

  it("returns each step's verdict from n8n's settings check", async () => {
    const f = fakeMcp((c) =>
      c.body.method === "initialize"
        ? { result: hello }
        : toolReply({ valid: false, results: [{ index: 0, name: "A", valid: false, errors: [{ path: "", message: 'Field "parameters.text" has wrong type' }] }, { index: 1, name: "B", valid: true }] }),
    );
    const checked = await make(f).validateNodes([
      { name: "A", type: "n8n-nodes-base.slack", typeVersion: 2.7, parameters: {} },
      { name: "B", type: "n8n-nodes-base.set", typeVersion: 3.4, parameters: {} },
    ]);
    expect(checked).toEqual([{ name: "A", valid: false, errors: ['Field "parameters.text" has wrong type'] }, { name: "B", valid: true, errors: [] }]);
  });

  it("reads the token from .env, and gives the clicks when it is missing", () => {
    expect(mcpTokenSet({ N8N_MCP_TOKEN: " " })).toBe(false);
    expect(mcpTokenSet({ N8N_MCP_TOKEN: '"abc"' })).toBe(true);
    expect(() => mcpFromEnv({ N8N_BASE_URL: "https://n8n.example.test" })).toThrow(/N8N_MCP_TOKEN is not set.*Instance-level MCP/);
    expect(mcpFromEnv({ N8N_BASE_URL: "https://n8n.example.test/", N8N_MCP_TOKEN: "abc" }).url).toBe("https://n8n.example.test/mcp-server/http");
  });
});

describe("the token's line in Settings", () => {
  it("is optional, is tested with a free read, and never shows the token", async () => {
    const { checkMcp, keyStatus } = await import("@/lib/key-checks");
    expect(keyStatus({ N8N_MCP_TOKEN: TOKEN }).N8N_MCP_TOKEN).toBe(true);
    expect(keyStatus({}).N8N_MCP_TOKEN).toBe(false);

    expect(await checkMcp({})).toMatchObject({ name: "N8N_MCP_TOKEN", required: false, ok: true });
    const good = fakeMcp((c) => (c.body.method === "initialize" ? { result: hello } : { result: { tools: [{ name: "search_nodes" }, { name: "list_credentials" }] } }));
    const ok = await checkMcp({ N8N_BASE_URL: "https://n8n.example.test", N8N_MCP_TOKEN: TOKEN }, good.impl);
    expect(ok).toMatchObject({ ok: true, required: false });
    expect(ok.detail).toContain("2 tools offered");
    expect(good.calls.map((c) => c.body.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);

    const bad = await checkMcp({ N8N_BASE_URL: "https://n8n.example.test", N8N_MCP_TOKEN: TOKEN }, fakeMcp(() => ({ status: 401 })).impl);
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain("rejected the MCP access token");
    expect(JSON.stringify([ok, bad])).not.toContain(TOKEN);
  });
});

describe("starting a test run", () => {
  const wf = (over: Partial<N8nWorkflow>): N8nWorkflow => ({ id: "w1", name: "[TEST] Sample", nodes: [], connections: {}, active: false, activeVersionId: null, ...over });
  const reader = (w: N8nWorkflow) => ({ getWorkflow: async () => w });

  it("starts a manual run of a switched-off [TEST] copy with the webhook data, and returns the run's id", async () => {
    const sent: Array<{ name: string; args: Record<string, unknown> }> = [];
    const mcp = { callTool: async (name: McpToolName, args: Record<string, unknown>) => (sent.push({ name, args }), { executionId: 321 }) };
    const id = await startTestRun(mcp, reader(wf({})), "w1", { triggerNodeName: "Webhook", webhook: { method: "POST", body: { name: "Test Patient" }, query: { aiOfficeClear: "1" } } });
    expect(id).toBe("321");
    expect(sent).toEqual([{
      name: "execute_workflow",
      args: { workflowId: "w1", executionMode: "manual", triggerNodeName: "Webhook", inputs: { webhookData: { method: "POST", body: { name: "Test Patient" }, query: { aiOfficeClear: "1" } } } },
    }]);
  });

  it("refuses a workflow that is not a [TEST] copy, or that is switched on, without starting anything", async () => {
    let started = 0;
    const mcp = { callTool: async () => (started++, { executionId: 1 }) };
    await expect(startTestRun(mcp, reader(wf({ name: "Client: real workflow" })), "w1", { triggerNodeName: "Webhook" })).rejects.toThrow(/only starts runs of workflows whose name starts with \[TEST\]/);
    await expect(startTestRun(mcp, reader(wf({ active: true })), "w1", { triggerNodeName: "Webhook" })).rejects.toThrow(/switched on/);
    await expect(startTestRun(mcp, reader(wf({ activeVersionId: "v9" })), "w1", { triggerNodeName: "Webhook" })).rejects.toThrow(/switched on/);
    expect(started).toBe(0);
  });

  it("starts a form with its fields, a chat with its message, and a schedule or manual trigger with nothing", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const mcp = { callTool: async (_n: string, args: Record<string, unknown>) => (sent.push(args), { executionId: 5 }) };
    await startTestRun(mcp, reader(wf({})), "w1", { triggerNodeName: "Form", form: { Name: "[TEST] Jo", Email: "jo@example.com" } });
    await startTestRun(mcp, reader(wf({})), "w1", { triggerNodeName: "Chat", chat: "What are your opening hours?" });
    await startTestRun(mcp, reader(wf({})), "w1", { triggerNodeName: "Every Morning" });
    expect(sent[0]).toEqual({ workflowId: "w1", executionMode: "manual", triggerNodeName: "Form", inputs: { formData: { Name: "[TEST] Jo", Email: "jo@example.com" } } });
    expect(sent[1]).toEqual({ workflowId: "w1", executionMode: "manual", triggerNodeName: "Chat", inputs: { chatInput: "What are your opening hours?" } });
    expect(sent[2]).toEqual({ workflowId: "w1", executionMode: "manual", triggerNodeName: "Every Morning" });
  });

  it("n8n's test with sample data: only a switched-off [TEST] copy, with the sample data for the trigger and nothing else", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const mcp = { callTool: async (name: string, args: Record<string, unknown>) => (calls.push({ name, args }), name === "test_workflow" ? { executionId: "271", status: "success" } : { nodesWithoutSchema: ["New Email"] }) };
    const pinData = { "New Email": [{ json: { subject: "[TEST] hello" } }] };
    expect(await testWithPins(mcp, reader(wf({})), "w1", { triggerNodeName: "New Email", pinData })).toMatchObject({ runId: "271" });
    expect(await pinShapes(mcp, reader(wf({})), "w1")).toEqual({ nodesWithoutSchema: ["New Email"] });
    expect(calls).toEqual([
      { name: "test_workflow", args: { workflowId: "w1", pinData, triggerNodeName: "New Email", timeout: 120 } },
      { name: "prepare_workflow_pin_data", args: { workflowId: "w1" } },
    ]);

    // Anything that is not a switched-off [TEST] copy is refused before n8n is asked.
    calls.length = 0;
    for (const real of [wf({ name: "Client: real workflow" }), wf({ active: true }), wf({ activeVersionId: "v9" })]) {
      await expect(testWithPins(mcp, reader(real), "w1", { triggerNodeName: "New Email", pinData })).rejects.toThrow(/Refused/);
      await expect(pinShapes(mcp, reader(real), "w1")).rejects.toThrow(/Refused/);
    }
    expect(calls).toHaveLength(0);
  });

  it("the two test tools are reached only through those two guarded functions", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const path = await import("node:path");
    const files: string[] = [];
    const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = path.join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
    for (const dir of ["lib", "app", "components"]) walk(path.join(process.cwd(), dir));
    const users = files.filter((f) => /"(test_workflow|prepare_workflow_pin_data)"/.test(readFileSync(f, "utf8"))).map((f) => path.relative(process.cwd(), f).replace(/\\/g, "/"));
    expect(users).toEqual(["lib/n8n-mcp.ts"]);
  });

  it("says so when n8n does not name the run", async () => {
    const mcp = { callTool: async () => ({}) };
    await expect(startTestRun(mcp, reader(wf({})), "w1", { triggerNodeName: "Manual" })).rejects.toThrow(/did not say which run/);
  });
});
