import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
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

  it("has no way to activate or publish; one guarded delete, one guarded archive, one update for approved fixes and one update for [TEST] copies exist", () => {
    const c = client(fakeFetch([]));
    // updateTestWorkflow was added on 2026-11-15 with the owner's yes: the self-fix loop updates its own [TEST] copy in place.
    // archiveWorkflow was added on 2026-11-15 with the owner's yes ("Archive real workflows in n8n, don't delete for good"), for "Delete from the office AND n8n".
    expect(Object.keys(c).filter((k) => /activ|publish|delete|remov|archiv|update|credential/i.test(k)).sort()).toEqual(["archiveWorkflow", "deleteTestWorkflow", "listCredentials", "updateTestWorkflow", "updateWorkflow"]);
    // Every function that changes anything in n8n, by what it sends: nothing else may be added without the owner's yes.
    const source = readFileSync(path.join(process.cwd(), "lib/n8n-client.ts"), "utf8");
    expect([...source.matchAll(/request<[^>]+>\("(POST|PUT|DELETE|PATCH)", ["`]([^"`]*)["`]/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual([
      "POST /workflows", "DELETE /workflows/${encodeURIComponent(id)}", "POST /workflows/${encodeURIComponent(id)}/archive", "PUT /workflows/${encodeURIComponent(id)}", "PUT /workflows/${encodeURIComponent(id)}",
      // The owner's yes of 2026-12-08 ("Create a data table with its first rows. Never change, rename or delete a table, a column or an existing row."):
      "POST /data-tables",
      // The owner's yes of 2026-12-08 to test tables (each [TEST] copy gets its own "[TEST] ..." tables, "emptied before a test pass"):
      // the rows of the office's OWN test table are cleared, never those of any other table (emptyTestTable, tested below).
      "DELETE /data-tables/${encodeURIComponent(id)}/rows/clear",
      // Rows are only written into a table the office has just made or has just emptied.
      "POST /data-tables/${encodeURIComponent(id)}/rows",
    ]);
    // Everything the client can do with a data table, by name: two reads, making a new one, and emptying one of the office's own test tables.
    expect(Object.keys(c).filter((k) => /table|row|column/i.test(k)).sort()).toEqual(["createDataTable", "dataTableUsers", "emptyTestTable", "listDataTables"]);
    // No changing call is written in a way the list above could miss (the list reads `request<Type>("METHOD", "address"`).
    expect(source.match(/"(POST|PUT|DELETE|PATCH)", ["`]/g)?.length).toBe(8);
    // Nothing changes, renames or deletes a table or a column, and nothing deletes a table ("Never delete a table yourself").
    // The one call that removes rows is the clear of the office's own test table.
    expect([...source.matchAll(/"(PUT|PATCH|DELETE)", ["`](\/data-tables[^"`]*)["`]/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["DELETE /data-tables/${encodeURIComponent(id)}/rows/clear"]);
    expect(source).not.toMatch(/\/columns|rows\/(upsert|update|delete)/);
    expect(source.match(/rows\/clear/g)).toHaveLength(1);
    expect(source).not.toMatch(/"PATCH"/);
    // And there is still no way to read a row.
    expect(source).not.toMatch(/"GET", ["`][^"`]*\/rows/);
  });

  it("emptyTestTable empties only the office's own [TEST] table, which it reads first, and has one caller", async () => {
    const ID = "abcDEF1234567890";
    const table = (name: string, id = ID) => ({ id, name, columns: [{ name: "setting", type: "string", index: 0 }] });
    const paths = (f: ReturnType<typeof fakeFetch>) => f.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);

    const ok = fakeFetch([{ status: 200, json: table("[TEST] Cafe Orders") }, { status: 200, json: { deletedCount: 3 } }, { status: 200, json: { insertedRows: 1 } }]);
    expect(await client(ok).emptyTestTable(ID, "[TEST] Cafe Orders", [{ setting: "open" }])).toEqual({ removed: 3, rowsAdded: 1, rowsProblem: null });
    expect(paths(ok)).toEqual([`GET /api/v1/data-tables/${ID}`, `DELETE /api/v1/data-tables/${ID}/rows/clear`, `POST /api/v1/data-tables/${ID}/rows`]);
    expect(ok.calls[1].body).toBeUndefined();
    expect(ok.calls[2].body).toEqual({ data: [{ setting: "open" }], returnType: "count" });
    // Without first rows: read, clear, and nothing more.
    const bare = fakeFetch([{ status: 200, json: table("[TEST] Cafe Orders") }, { status: 200, json: { deletedCount: 0 } }]);
    expect(await client(bare).emptyTestTable(ID, "[TEST] Cafe Orders")).toEqual({ removed: 0, rowsAdded: 0, rowsProblem: null });
    expect(bare.calls).toHaveLength(2);

    // Refused before anything is sent: a real table (also one whose name only looks like a test), a table renamed since,
    // a name on record that is not a test name, and an answer for another table.
    const refused: Array<[inN8n: string, onRecord: string, id?: string]> = [
      ["Cafe Orders", "Cafe Orders"],
      ["TEST Timesheet Settings", "TEST Timesheet Settings"],
      ["[TEST]Cafe Orders", "[TEST]Cafe Orders"],
      ["[test] Cafe Orders", "[test] Cafe Orders"],
      ["[TEST] Cafe Orders v2", "[TEST] Cafe Orders"],
      ["Cafe Orders", "[TEST] Cafe Orders"],
      ["[TEST] Cafe Orders", "[TEST] Cafe Orders", "zzzzZZZZ99999999"],
    ];
    for (const [inN8n, onRecord, otherId] of refused) {
      const f = fakeFetch([{ status: 200, json: table(inN8n, otherId ?? ID) }]);
      await expect(client(f).emptyTestTable(ID, onRecord, [{ setting: "open" }]), `${inN8n} / ${onRecord}`).rejects.toThrow(/Refused to empty/);
      expect(f.calls.map((c) => c.method)).toEqual(["GET"]);
    }

    // The table is gone from n8n: said, and nothing is sent. A failed clear is not repeated, and no row is written after it.
    const gone = fakeFetch([{ status: 404, json: { message: "Not Found" } }]);
    await expect(client(gone).emptyTestTable(ID, "[TEST] Cafe Orders")).rejects.toMatchObject({ status: 404 });
    expect(gone.calls).toHaveLength(1);
    const notAllowed = fakeFetch([{ status: 200, json: table("[TEST] Cafe Orders") }, { status: 403, json: { message: "Forbidden" } }]);
    await expect(client(notAllowed).emptyTestTable(ID, "[TEST] Cafe Orders", [{ setting: "open" }])).rejects.toMatchObject({ status: 403 });
    expect(notAllowed.calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
    // Emptied, but the first rows were refused: told, not thrown, and not sent again.
    const half = fakeFetch([{ status: 200, json: table("[TEST] Cafe Orders") }, { status: 200, json: { deletedCount: 2 } }, { status: 500, text: "boom" }]);
    const r = await client(half).emptyTestTable(ID, "[TEST] Cafe Orders", [{ setting: "open" }]);
    expect(r).toMatchObject({ removed: 2, rowsAdded: 0 });
    expect(r.rowsProblem).toContain("HTTP 500");
    expect(half.calls).toHaveLength(3);

    // Only the keeper of a job's test tables calls it: no screen, route, agent or script.
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|mts)$/.test(e.name) && /\.emptyTestTable\(/.test(readFileSync(p, "utf8"))) callers.push(path.relative(process.cwd(), p).replace(/\\/g, "/"));
      }
    };
    for (const dir of ["lib", "app", "components", "scripts"]) walk(path.join(process.cwd(), dir));
    expect(callers).toEqual(["lib/handover/setup.ts"]);
  });

  it("archiveWorkflow archives only the workflow the owner was shown, never deletes, and has one caller: the job delete", async () => {
    const shown = { name: "Clinic: enquiries", live: false };
    const ok = fakeFetch([{ status: 200, json: { id: "p1", name: "Clinic: enquiries", active: false, activeVersionId: null, isArchived: false } }, { status: 200, json: { id: "p1", name: "Clinic: enquiries", isArchived: true } }]);
    expect(await client(ok).archiveWorkflow("p1", shown)).toBe(true);
    expect(ok.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(["GET /api/v1/workflows/p1", "POST /api/v1/workflows/p1/archive"]);
    expect(ok.calls[1].body).toBeUndefined();

    // Renamed since the list was shown, or switched on (or off) since: refused before anything is sent.
    for (const current of [{ id: "p1", name: "Clinic: enquiries v2", active: false }, { id: "p1", name: "Clinic: enquiries", activeVersionId: "v3" }]) {
      const f = fakeFetch([{ status: 200, json: current }]);
      await expect(client(f).archiveWorkflow("p1", shown)).rejects.toThrow(/Refused to archive/);
      expect(f.calls.map((c) => c.method)).toEqual(["GET"]);
    }
    const wasOn = fakeFetch([{ status: 200, json: { id: "p1", name: "Clinic: enquiries", active: false, activeVersionId: null } }]);
    await expect(client(wasOn).archiveWorkflow("p1", { ...shown, live: true })).rejects.toThrow(/switched off in n8n after the list was shown/);

    // A switched-on workflow the owner was warned about is archived; one already archived or already gone needs nothing.
    const live = fakeFetch([{ status: 200, json: { id: "p1", name: "Clinic: enquiries", activeVersionId: "v3" } }, { status: 200, json: { id: "p1", name: "Clinic: enquiries", isArchived: true } }]);
    expect(await client(live).archiveWorkflow("p1", { ...shown, live: true })).toBe(true);
    const already = fakeFetch([{ status: 200, json: { id: "p1", name: "Clinic: enquiries", isArchived: true } }]);
    expect(await client(already).archiveWorkflow("p1", shown)).toBe(true);
    expect(already.calls).toHaveLength(1);
    const gone = fakeFetch([{ status: 404, json: { message: "Not Found" } }]);
    expect(await client(gone).archiveWorkflow("p1", shown)).toBe(false);
    // n8n must say it is archived, and a failed archive is not retried.
    const notDone = fakeFetch([{ status: 200, json: { id: "p1", name: "Clinic: enquiries" } }, { status: 200, json: { id: "p1", name: "Clinic: enquiries", isArchived: false } }]);
    await expect(client(notDone).archiveWorkflow("p1", shown)).rejects.toThrow(/did not report/);
    const boom = fakeFetch([{ status: 200, json: { id: "p1", name: "Clinic: enquiries" } }, { status: 500, text: "boom" }]);
    await expect(client(boom).archiveWorkflow("p1", shown)).rejects.toThrow(N8nError);
    expect(boom.calls).toHaveLength(2);

    // Only lib/job-delete.ts archives, and only it deletes a [TEST] copy for a job delete: no screen, route or agent calls the client's archive.
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && /\.archiveWorkflow\(/.test(readFileSync(p, "utf8"))) callers.push(path.relative(process.cwd(), p).replace(/\\/g, "/"));
      }
    };
    for (const dir of ["lib", "app", "components", "scripts"]) walk(path.join(process.cwd(), dir));
    expect(callers).toEqual(["lib/job-delete.ts"]);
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
