import { describe, expect, it } from "vitest";
import { N8nError, createN8nClient, n8nFromEnv, pushAndVerify, toCreateBody } from "@/lib/n8n-client";
import { SAMPLE_WORKFLOW } from "./fixtures";

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

/** Fake fetch: replies from a queue (or a function), records every call. */
function fakeFetch(replies: Array<{ status: number; json?: unknown; text?: string } | Error | ((c: Call) => { status: number; json?: unknown })>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET", url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const r = replies.shift();
    if (!r) throw new Error("fake fetch: no reply queued");
    if (r instanceof Error) throw r;
    const res = typeof r === "function" ? r(call) : r;
    return new Response(res.json !== undefined ? JSON.stringify(res.json) : ((res as { text?: string }).text ?? ""), { status: res.status });
  }) as typeof fetch;
  return { impl, calls };
}

const client = (f: ReturnType<typeof fakeFetch>) =>
  createN8nClient({ baseUrl: "https://n8n.example.test/", apiKey: "test-key", fetchImpl: f.impl, sleep: async () => {} });

describe("n8n client", () => {
  it("sends the API key header and calls /api/v1 on the configured base URL", async () => {
    const f = fakeFetch([{ status: 200, json: { data: [], nextCursor: null } }]);
    await client(f).listWorkflows({ limit: 10 });
    expect(f.calls[0].url).toBe("https://n8n.example.test/api/v1/workflows?limit=10&excludePinnedData=true");
    expect(f.calls[0].headers["X-N8N-API-KEY"]).toBe("test-key");
    expect(f.calls[0].method).toBe("GET");
  });

  it("creates a workflow with only the fields the API accepts, and never 'active'", async () => {
    const f = fakeFetch([{ status: 200, json: { id: "wf1" } }]);
    const dirty = {
      ...structuredClone(SAMPLE_WORKFLOW), id: "local", active: true, tags: ["x"], pinData: { a: 1 }, meta: {},
      settings: { executionOrder: "v1", somethingElse: true, errorWorkflow: "e1" },
    };
    (dirty.nodes[0] as Record<string, unknown>).madeUpField = 1;
    (dirty.nodes[0] as Record<string, unknown>).credentials = { gmailOAuth2: { id: "REPLACE_ME", name: "Gmail (client)" } };
    await client(f).createWorkflow(dirty, { stripCredentials: true });

    const body = f.calls[0].body as Record<string, unknown>;
    expect(f.calls[0].method).toBe("POST");
    expect(f.calls[0].url).toBe("https://n8n.example.test/api/v1/workflows");
    expect(Object.keys(body).sort()).toEqual(["connections", "name", "nodes", "settings"]);
    expect(body.settings).toEqual({ executionOrder: "v1", errorWorkflow: "e1" });
    const node0 = (body.nodes as Array<Record<string, unknown>>)[0];
    expect(node0).not.toHaveProperty("madeUpField");
    expect(node0).not.toHaveProperty("credentials");
    expect(node0).toMatchObject({ name: "New Order Email", type: "n8n-nodes-base.gmailTrigger", typeVersion: 1.4 });
    // onError / retry flags are real node fields and must survive
    expect((body.nodes as Array<Record<string, unknown>>)[2]).toMatchObject({ onError: "continueRegularOutput", retryOnFail: true });
  });

  it("keeps credentials when not asked to strip them", () => {
    const wf = structuredClone(SAMPLE_WORKFLOW);
    (wf.nodes[0] as Record<string, unknown>).credentials = { gmailOAuth2: { name: "Gmail" } };
    expect(toCreateBody(wf).nodes[0]).toHaveProperty("credentials");
  });

  it("pushAndVerify creates, reads back, and never calls activate or publish", async () => {
    const f = fakeFetch([
      { status: 200, json: { id: "wf9" } },
      { status: 200, json: { id: "wf9", name: SAMPLE_WORKFLOW.name, active: false, nodes: SAMPLE_WORKFLOW.nodes, connections: {} } },
    ]);
    const r = await pushAndVerify(client(f), structuredClone(SAMPLE_WORKFLOW));
    expect(r).toEqual({ id: "wf9", url: "https://n8n.example.test/workflow/wf9", verified: true, nodeCount: 5 });
    expect(f.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(["POST /api/v1/workflows", "GET /api/v1/workflows/wf9"]);
    expect(f.calls.some((c) => /activate|publish/.test(c.url))).toBe(false);
  });

  it("has no way to activate or publish; one guarded delete, one update for approved fixes and one update for [TEST] copies exist", () => {
    const c = client(fakeFetch([]));
    // updateTestWorkflow was added on 2026-11-15 with the owner's yes: the self-fix loop updates its own [TEST] copy in place.
    expect(Object.keys(c).filter((k) => /activ|publish|delete|update|credential/i.test(k)).sort()).toEqual(["deleteTestWorkflow", "listCredentials", "updateTestWorkflow", "updateWorkflow"]);
  });

  it("updateTestWorkflow changes only a switched-off workflow named [TEST], in place, and never publishes", async () => {
    const copy = { name: "[TEST] Orders", nodes: [{ id: "n1", name: "Hook", type: "n8n-nodes-base.webhook", typeVersion: 2.2, position: [0, 0], parameters: {}, credentials: { a: { id: "c1", name: "A" } }, madeUp: 1 }], connections: {}, settings: { executionOrder: "v1", availableInMCP: true, notAField: 1 } };
    const ok = fakeFetch([{ status: 200, json: { id: "t1", name: "[TEST] Orders", active: false, activeVersionId: null } }, { status: 200, json: { id: "t1", name: "[TEST] Orders" } }]);
    await client(ok).updateTestWorkflow("t1", copy as any);
    expect(ok.calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(ok.calls[1].url).toBe("https://n8n.example.test/api/v1/workflows/t1?publishIfActive=false");
    const body = ok.calls[1].body as { nodes: Array<Record<string, unknown>>; settings: Record<string, unknown>; active?: unknown };
    expect(body.nodes[0].credentials).toEqual({ a: { id: "c1", name: "A" } }); // the copy's logins are kept
    expect(body.nodes[0].madeUp).toBeUndefined();
    expect(body.settings).toEqual({ executionOrder: "v1", availableInMCP: true });
    expect(body.active).toBeUndefined();

    // A real workflow, a [TEST] copy that someone switched on, and a new version that would lose the [TEST] name are all refused before any change.
    for (const current of [{ id: "w1", name: "Orders", active: false }, { id: "t1", name: "[TEST] Orders", active: true }, { id: "t1", name: "[TEST] Orders", activeVersionId: "v2" }]) {
      const f = fakeFetch([{ status: 200, json: current }]);
      await expect(client(f).updateTestWorkflow(current.id, copy as any)).rejects.toThrow(/Refused to change/);
      expect(f.calls.map((c) => c.method)).toEqual(["GET"]);
    }
    const renamed = fakeFetch([{ status: 200, json: { id: "t1", name: "[TEST] Orders", active: false } }]);
    await expect(client(renamed).updateTestWorkflow("t1", { ...copy, name: "Orders" } as any)).rejects.toThrow(/Refused to change/);
    expect(renamed.calls).toHaveLength(1);
  });

  it("updateWorkflow saves with PUT, says explicitly whether a published workflow goes live, and loses nothing", async () => {
    const live = {
      id: "w1", name: "Orders", active: true, activeVersionId: "v9", versionId: "v9", updatedAt: "2026-11-01T00:00:00.000Z", isArchived: false,
      tags: [{ id: "t", name: "x" }], shared: [], meta: {}, pinData: { a: 1 }, staticData: { lastId: 7 },
      nodes: [{ id: "n1", name: "Sheet", type: "n8n-nodes-base.googleSheets", typeVersion: 4.7, position: [0, 0], parameters: { operation: "append" }, credentials: { googleSheetsOAuth2Api: { id: "c1", name: "Google Sheets account" } }, onError: "continueRegularOutput", madeUp: 1 }],
      connections: {}, settings: { executionOrder: "v1", binaryMode: "separate", timezone: "Australia/Sydney", notAField: true },
    };
    const f = fakeFetch([{ status: 200, json: live }, { status: 200, json: live }]);
    await client(f).updateWorkflow("w1", live as any, { publishIfActive: true });
    await client(f).updateWorkflow("w1", live as any, { publishIfActive: false });
    expect(f.calls[0].method).toBe("PUT");
    expect(f.calls[0].url).toBe("https://n8n.example.test/api/v1/workflows/w1?publishIfActive=true");
    expect(f.calls[1].url).toBe("https://n8n.example.test/api/v1/workflows/w1?publishIfActive=false");
    const body = f.calls[0].body as Record<string, any>;
    expect(Object.keys(body).sort()).toEqual(["connections", "name", "nodes", "settings", "staticData"]);
    expect(body.staticData).toEqual({ lastId: 7 });
    expect(body.settings).toEqual({ executionOrder: "v1", binaryMode: "separate", timezone: "Australia/Sydney" });
    expect(body.nodes[0].credentials).toEqual({ googleSheetsOAuth2Api: { id: "c1", name: "Google Sheets account" } });
    expect(body.nodes[0]).not.toHaveProperty("madeUp");
    expect(f.calls.some((c) => /\/(activate|publish|unpublish|deactivate)/.test(c.url))).toBe(false);
  });

  it("does not retry a failed update, and lists executions across all workflows by status", async () => {
    const f = fakeFetch([{ status: 500, text: "boom" }]);
    await expect(client(f).updateWorkflow("w1", { id: "w1", name: "x", nodes: [], connections: {} }, { publishIfActive: false })).rejects.toThrow(N8nError);
    expect(f.calls).toHaveLength(1);
    const g = fakeFetch([{ status: 200, json: { data: [] } }]);
    await client(g).listExecutions({ status: "error", limit: 50 });
    expect(g.calls[0].url).toBe("https://n8n.example.test/api/v1/executions?limit=50&includeData=false&status=error");
  });

  it("deletes a workflow only if its name starts with [TEST] and it is switched off", async () => {
    const ok = fakeFetch([{ status: 200, json: { id: "t1", name: "[TEST] Clinic", active: false, nodes: [], connections: {} } }, { status: 200, json: {} }]);
    expect(await client(ok).deleteTestWorkflow("t1")).toBe(true);
    expect(ok.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(["GET /api/v1/workflows/t1", "DELETE /api/v1/workflows/t1"]);

    const real = fakeFetch([{ status: 200, json: { id: "p1", name: "Clinic: enquiries", active: false, nodes: [], connections: {} } }]);
    await expect(client(real).deleteTestWorkflow("p1")).rejects.toThrow(/only workflows whose name starts with \[TEST\]/);
    expect(real.calls).toHaveLength(1); // no DELETE was sent

    const sneaky = fakeFetch([{ status: 200, json: { id: "p2", name: "My [TEST] flow", active: false, nodes: [], connections: {} } }]);
    await expect(client(sneaky).deleteTestWorkflow("p2")).rejects.toThrow(/Refused/);
    expect(sneaky.calls).toHaveLength(1);

    const live = fakeFetch([{ status: 200, json: { id: "t2", name: "[TEST] Clinic", active: true, nodes: [], connections: {} } }]);
    await expect(client(live).deleteTestWorkflow("t2")).rejects.toThrow(/switched on/);
    expect(live.calls).toHaveLength(1);

    const gone = fakeFetch([{ status: 404, json: { message: "Not Found" } }]);
    expect(await client(gone).deleteTestWorkflow("t3")).toBe(false);
  });

  it("lists credentials read-only (id, name, type) across pages", async () => {
    const f = fakeFetch([
      { status: 200, json: { data: [{ id: 1, name: "Google Sheets account", type: "googleSheetsOAuth2Api", createdAt: "x", shared: [] }], nextCursor: "c2" } },
      { status: 200, json: { data: [{ id: "2", name: "Spot Gmail", type: "gmailOAuth2" }], nextCursor: null } },
    ]);
    expect(await client(f).listCredentials()).toEqual([
      { id: "1", name: "Google Sheets account", type: "googleSheetsOAuth2Api" },
      { id: "2", name: "Spot Gmail", type: "gmailOAuth2" },
    ]);
    expect(f.calls.every((c) => c.method === "GET")).toBe(true);
    expect(f.calls[1].url).toContain("cursor=c2");
  });

  it("reports an unverified push when n8n saved different nodes, and refuses an active one", async () => {
    const f = fakeFetch([
      { status: 200, json: { id: "wf9" } },
      { status: 200, json: { id: "wf9", name: SAMPLE_WORKFLOW.name, nodes: SAMPLE_WORKFLOW.nodes.slice(1), connections: {} } },
    ]);
    expect((await pushAndVerify(client(f), structuredClone(SAMPLE_WORKFLOW))).verified).toBe(false);
    const g = fakeFetch([
      { status: 200, json: { id: "wf9" } },
      { status: 200, json: { id: "wf9", name: SAMPLE_WORKFLOW.name, active: true, nodes: SAMPLE_WORKFLOW.nodes, connections: {} } },
    ]);
    await expect(pushAndVerify(client(g), structuredClone(SAMPLE_WORKFLOW))).rejects.toThrow(/active/);
  });

  it("retries GETs on 5xx, 429 and network errors with backoff", async () => {
    const f = fakeFetch([{ status: 503, text: "busy" }, new Error("socket hang up"), { status: 200, json: { id: "a", name: "x", nodes: [], connections: {} } }]);
    const waits: number[] = [];
    const c = createN8nClient({ baseUrl: "https://n8n.example.test", apiKey: "k", fetchImpl: f.impl, sleep: async (ms) => void waits.push(ms) });
    expect((await c.getWorkflow("a")).id).toBe("a");
    expect(f.calls).toHaveLength(3);
    expect(waits).toEqual([500, 1000]);
  });

  it("does not retry a create (no duplicate workflows) and does not retry a 4xx", async () => {
    const f = fakeFetch([{ status: 500, text: "boom" }]);
    await expect(client(f).createWorkflow(structuredClone(SAMPLE_WORKFLOW))).rejects.toThrow(N8nError);
    expect(f.calls).toHaveLength(1);
    const g = fakeFetch([{ status: 404, json: { message: "Not Found" } }]);
    await expect(client(g).getWorkflow("nope")).rejects.toThrow(/404/);
    expect(g.calls).toHaveLength(1);
  });

  it("explains failures in plain words without leaking the key", async () => {
    const cases: Array<[number, RegExp]> = [[401, /rejected the API key/], [400, /rejected the request.*must NOT have additional properties/], [429, /rate-limiting/]];
    for (const [status, re] of cases) {
      const f = fakeFetch([{ status, json: { message: "request/body must NOT have additional properties" } }]);
      const err = await client(f).createWorkflow(structuredClone(SAMPLE_WORKFLOW)).catch((e: Error) => e);
      expect(err).toBeInstanceOf(N8nError);
      expect((err as Error).message).toMatch(re);
      expect((err as Error).message).not.toContain("test-key");
    }
    const down = fakeFetch([new Error("ENOTFOUND"), new Error("ENOTFOUND"), new Error("ENOTFOUND")]);
    await expect(client(down).listWorkflows()).rejects.toThrow(/Could not reach n8n/);
  });

  it("reads executions with data", async () => {
    const f = fakeFetch([{ status: 200, json: { data: [{ id: "5" }] } }, { status: 200, json: { id: "5", status: "success" } }]);
    const c = client(f);
    await c.listExecutions({ workflowId: "wf1", limit: 3 });
    await c.getExecution("5");
    expect(f.calls[0].url).toBe("https://n8n.example.test/api/v1/executions?workflowId=wf1&limit=3&includeData=false");
    expect(f.calls[1].url).toBe("https://n8n.example.test/api/v1/executions/5?includeData=true");
  });

  it("needs N8N_API_KEY from the environment", () => {
    expect(() => n8nFromEnv({ N8N_BASE_URL: "https://x.test" })).toThrow(/N8N_API_KEY/);
    expect(n8nFromEnv({ N8N_BASE_URL: "https://x.test/", N8N_API_KEY: " k " }).baseUrl).toBe("https://x.test");
  });
});
