import { cleanValue, n8nBaseUrl } from "./key-checks";
import { isLive, type N8nClient } from "./n8n-client";

/**
 * The office's second line to the owner's n8n: n8n's own "Instance-level MCP"
 * address ({N8N_BASE_URL}/mcp-server/http, header "Authorization: Bearer
 * <N8N_MCP_TOKEN>"). n8n's public API (lib/n8n-client.ts) cannot do three
 * things the office needs, and this address can:
 *
 *  - read the exact definition of any step type (get_node_types)
 *  - look up what really exists in a connected account: channels, databases,
 *    sheets, fields (explore_node_resources), and check a step's settings
 *    (validate_node_config)
 *  - start a run of a [TEST] copy without the owner clicking "Execute
 *    workflow" (execute_workflow, manual mode only)
 *
 * Safety, enforced here:
 *  - Only the tools in MCP_TOOLS can be called. n8n offers many more (publish,
 *    update, archive, create...); none of them is reachable from this file.
 *  - execute_workflow is only ever sent with executionMode "manual", and
 *    startTestRun refuses any workflow whose name does not start with [TEST]
 *    or that is switched on. The same refusal guards n8n's test with sample
 *    data (prepare_workflow_pin_data, test_workflow).
 *  - The token is read from .env and is never put in a message, a log or an
 *    error.
 */

export class N8nMcpError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

/**
 * The only n8n MCP tools the office may call. Reads, one check, and test runs.
 * The last two (the owner's yes of 2026-11-15) are n8n's test with sample data
 * standing in for steps: they are only reached through `pinShapes` and
 * `testWithPins` below, which refuse anything but a switched-off [TEST] copy.
 */
export const MCP_TOOLS = ["search_nodes", "get_node_types", "validate_node_config", "list_credentials", "explore_node_resources", "execute_workflow", "prepare_workflow_pin_data", "test_workflow"] as const;
export type McpToolName = (typeof MCP_TOOLS)[number];

/** The exact clicks to get the token, shown wherever it is missing or rejected. */
export const MCP_TOKEN_HELP =
  'In n8n: Settings > Instance-level MCP > "Enable MCP access" (once). Then "Connect" under "Connection details" > the "API key" tab > copy the token. ' +
  "Put it in .env after N8N_MCP_TOKEN= (run: notepad .env). n8n shows the full token only once.";

/** The version of the MCP rules this client speaks; n8n answers with the one it will use. */
const PROTOCOL_VERSION = "2025-06-18";

interface RpcReply {
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
}

/**
 * Finds the answer to request `id` in what n8n sent back. An MCP server may
 * answer with plain JSON, or with an event stream ("data: {...}" lines).
 */
export function readRpcReply(contentType: string, text: string, id: number): RpcReply | null {
  const pick = (v: unknown): RpcReply | null => {
    const list = Array.isArray(v) ? v : [v];
    return (list.find((m) => m && typeof m === "object" && (m as RpcReply).id === id) as RpcReply | undefined) ?? null;
  };
  const parse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  if (!/text\/event-stream/i.test(contentType)) return pick(parse(text));
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    const found = data ? pick(parse(data)) : null;
    if (found) return found;
  }
  return null;
}

export interface N8nMcpOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface McpToolInfo {
  name: string;
  description: string;
  /** Names of the tool's inputs, as n8n describes them. */
  inputs: string[];
}

export function createN8nMcp(o: N8nMcpOptions) {
  const url = `${o.baseUrl.replace(/\/+$/, "")}/mcp-server/http`;
  const doFetch = o.fetchImpl ?? fetch;
  const timeoutMs = o.timeoutMs ?? 30_000;
  let nextId = 1;
  let sessionId: string | null = null;
  let negotiated: string | null = null;
  let connected: Promise<{ serverName: string; serverVersion: string; protocolVersion: string }> | null = null;

  function explain(status: number): string {
    if (status === 401 || status === 403) return `n8n rejected the MCP access token (HTTP ${status}). ${MCP_TOKEN_HELP}`;
    if (status === 404) return `n8n has no MCP address at ${url} (HTTP 404). Check N8N_BASE_URL, and that MCP access is enabled. ${MCP_TOKEN_HELP}`;
    if (status === 429) return "n8n is rate-limiting requests (HTTP 429). Wait a minute and try again.";
    return `n8n's MCP address returned HTTP ${status}.`;
  }

  async function send(method: string, params: unknown, opts: { notification?: boolean; toolName?: string; timeoutMs?: number } = {}): Promise<unknown> {
    const id = opts.notification ? undefined : nextId++;
    const headers: Record<string, string> = {
      authorization: `Bearer ${o.token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      // Newer MCP rules repeat the request's method (and tool name) as headers; older servers ignore them.
      "mcp-method": method,
    };
    if (opts.toolName) headers["mcp-name"] = opts.toolName;
    if (sessionId) headers["mcp-session-id"] = sessionId;
    if (negotiated) headers["mcp-protocol-version"] = negotiated;

    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params === undefined ? {} : { params }) }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new N8nMcpError(timedOut ? `n8n did not answer within ${Math.round((opts.timeoutMs ?? timeoutMs) / 1000)} seconds.` : `Could not reach n8n at ${o.baseUrl}. Check N8N_BASE_URL and your internet connection.`);
    }
    const text = await res.text();
    if (!res.ok) throw new N8nMcpError(explain(res.status), res.status);
    const session = res.headers.get("mcp-session-id");
    if (session) sessionId = session;
    if (id === undefined) return undefined;

    const reply = readRpcReply(res.headers.get("content-type") ?? "", text, id);
    if (!reply) throw new N8nMcpError("n8n sent a reply the office could not read.", res.status);
    if (reply.error) throw new N8nMcpError(`n8n refused the request: ${String(reply.error.message ?? "no details").slice(0, 400)}`);
    return reply.result;
  }

  /** Says hello once; every other call waits for it. */
  function connect() {
    connected ??= (async () => {
      const r = (await send("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "office-app", version: "1.0.0" },
      })) as { protocolVersion?: string; serverInfo?: { name?: string; version?: string } } | undefined;
      negotiated = r?.protocolVersion ?? PROTOCOL_VERSION;
      await send("notifications/initialized", undefined, { notification: true });
      return { serverName: r?.serverInfo?.name ?? "unknown", serverVersion: r?.serverInfo?.version ?? "unknown", protocolVersion: negotiated };
    })().catch((err) => {
      connected = null; // a failed hello may be tried again
      throw err;
    });
    return connected;
  }

  /** `waitMs`: how long to wait for the answer, for the one tool that waits for a whole run (test_workflow). */
  async function callTool(name: McpToolName, args: Record<string, unknown>, waitMs?: number): Promise<unknown> {
    if (!(MCP_TOOLS as readonly string[]).includes(name)) throw new N8nMcpError(`The office may not use n8n's "${name}" tool.`);
    if (name === "execute_workflow" && args.executionMode !== "manual") {
      throw new N8nMcpError("The office only starts manual test runs. It never starts a live (production) run.");
    }
    await connect();
    const r = (await send("tools/call", { name, arguments: args }, { toolName: name, timeoutMs: waitMs })) as
      | { content?: Array<{ type?: string; text?: string }>; isError?: boolean; structuredContent?: unknown }
      | undefined;
    const text = (r?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
    if (r?.isError) throw new N8nMcpError(`n8n could not do "${name}": ${text.slice(0, 500) || "no details given"}`);
    if (r?.structuredContent !== undefined && r.structuredContent !== null) return r.structuredContent;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  return {
    url,
    connect,
    callTool,

    /** Every tool this token offers (the office uses only those in MCP_TOOLS). */
    async listTools(): Promise<McpToolInfo[]> {
      await connect();
      const out: McpToolInfo[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const r = (await send("tools/list", cursor ? { cursor } : {})) as
          | { tools?: Array<{ name?: string; description?: string; inputSchema?: { properties?: Record<string, unknown> } }>; nextCursor?: string }
          | undefined;
        for (const t of r?.tools ?? []) out.push({ name: String(t.name ?? ""), description: String(t.description ?? ""), inputs: Object.keys(t.inputSchema?.properties ?? {}) });
        if (!r?.nextCursor) break;
        cursor = r.nextCursor;
      }
      return out;
    },

    /** The owner's saved logins: id, name and type. n8n never returns a login's secret. */
    async listCredentials(): Promise<Array<{ id: string; name: string; type: string }>> {
      const r = (await callTool("list_credentials", { limit: 200 })) as { data?: Array<{ id?: unknown; name?: unknown; type?: unknown }> } | undefined;
      return (r?.data ?? []).map((c) => ({ id: String(c.id ?? ""), name: String(c.name ?? ""), type: String(c.type ?? "") }));
    },

    /** The exact definition of one or more step types, as text (parameter names, choosers, login types). */
    async nodeDefinitions(nodeIds: Array<{ nodeId: string; resource?: string; operation?: string; mode?: string; version?: string }>): Promise<string> {
      const r = (await callTool("get_node_types", { nodeIds })) as { definitions?: unknown } | string | undefined;
      return typeof r === "string" ? r : String(r?.definitions ?? "");
    },

    /** n8n's own check of each step's settings. It reads the settings only; nothing is run. */
    async validateNodes(nodes: Array<{ name?: string; type: string; typeVersion: number; parameters: Record<string, unknown> }>) {
      const r = (await callTool("validate_node_config", { nodes })) as
        | { results?: Array<{ name?: string; valid?: boolean; errors?: Array<{ path?: string; message?: string }> }> }
        | undefined;
      return (r?.results ?? []).map((x, i) => ({
        name: String(x.name ?? nodes[i]?.name ?? ""),
        valid: x.valid === true,
        errors: (x.errors ?? []).map((e) => String(e.message ?? "")).filter(Boolean),
      }));
    },

    /** What really exists in the connected account for one chooser of a step (channels, databases, fields...). A read. */
    async lookup(q: {
      nodeType: string; version: number; methodName: string; methodType: "listSearch" | "loadOptions";
      credentialType: string; credentialId: string; currentNodeParameters?: Record<string, unknown>; filter?: string;
    }): Promise<Array<{ name: string; value: string }>> {
      const r = (await callTool("explore_node_resources", { ...q })) as { results?: Array<{ name?: unknown; value?: unknown }> } | undefined;
      return (r?.results ?? []).map((x) => ({ name: String(x.name ?? ""), value: String(x.value ?? "") }));
    },
  };
}

export type N8nMcp = ReturnType<typeof createN8nMcp>;

/** True when the token is in .env. Never returns the value. */
export function mcpTokenSet(env: Record<string, string | undefined> = process.env): boolean {
  return cleanValue(env.N8N_MCP_TOKEN).length > 0;
}

/** Client from .env. Throws a plain-English error with the exact clicks if the token is missing. */
export function mcpFromEnv(env: Record<string, string | undefined> = process.env, fetchImpl?: typeof fetch): N8nMcp {
  const token = cleanValue(env.N8N_MCP_TOKEN);
  if (!token) throw new N8nMcpError(`N8N_MCP_TOKEN is not set. ${MCP_TOKEN_HELP}`);
  return createN8nMcp({ baseUrl: n8nBaseUrl(env), token, fetchImpl });
}

/** What starts a run: nothing (Manual, Schedule), a web request, a filled-in form, or a chat message. */
export interface RunStart {
  webhook?: { method: string; body: Record<string, unknown>; query?: Record<string, string>; headers?: Record<string, string> };
  form?: Record<string, unknown>;
  chat?: string;
}

/** Reads the workflow (public API) and refuses it unless its name starts with [TEST] and it is switched off. */
async function onlyTestCopy(client: Pick<N8nClient, "getWorkflow">, workflowId: string, doing: string): Promise<void> {
  const wf = await client.getWorkflow(workflowId);
  if (typeof wf.name !== "string" || !wf.name.startsWith("[TEST]")) {
    throw new N8nMcpError(`Refused to ${doing} "${wf.name}": the office only starts runs of workflows whose name starts with [TEST].`);
  }
  if (isLive(wf)) throw new N8nMcpError(`Refused to ${doing} "${wf.name}": it is switched on in n8n.`);
}

const runIdOf = (r: unknown): string | null => {
  const o = typeof r === "object" && r ? (r as { executionId?: unknown; id?: unknown; execution?: { id?: unknown } }) : null;
  const id = o ? (o.executionId ?? o.execution?.id ?? o.id) : undefined;
  return id === undefined || id === null || String(id) === "" ? null : String(id);
};

/**
 * Starts one manual run of a [TEST] copy and returns the run's id. A Webhook
 * gets the request, a Form Trigger the filled-in fields, a Chat Trigger the
 * message; a Manual or Schedule trigger is started with nothing. The workflow
 * is read first (public API) and refused unless its name starts with [TEST]
 * and it is switched off.
 */
export async function startTestRun(
  mcp: Pick<N8nMcp, "callTool">,
  client: Pick<N8nClient, "getWorkflow">,
  workflowId: string,
  input: { triggerNodeName: string } & RunStart,
): Promise<string> {
  await onlyTestCopy(client, workflowId, "run");
  const web = input.webhook ?? null;
  const inputs =
    web ? {
      webhookData: {
        method: web.method, body: web.body,
        ...(web.query && Object.keys(web.query).length ? { query: web.query } : {}),
        ...(web.headers && Object.keys(web.headers).length ? { headers: web.headers } : {}),
      },
    }
    : input.form ? { formData: input.form }
    : input.chat !== undefined ? { chatInput: input.chat }
    : null;
  const r = await mcp.callTool("execute_workflow", { workflowId, executionMode: "manual", triggerNodeName: input.triggerNodeName, ...(inputs ? { inputs } : {}) });
  const id = runIdOf(r);
  if (!id) throw new N8nMcpError("n8n started the run but did not say which run it is.");
  return id;
}

/**
 * What n8n says each step of a [TEST] copy would need as sample data (the
 * shape of its output), for the steps n8n can stand in for. A read: nothing
 * is run, and n8n returns shapes only, never the owner's data.
 */
export async function pinShapes(mcp: Pick<N8nMcp, "callTool">, client: Pick<N8nClient, "getWorkflow">, workflowId: string): Promise<unknown> {
  await onlyTestCopy(client, workflowId, "prepare a test of");
  return mcp.callTool("prepare_workflow_pin_data", { workflowId });
}

/**
 * n8n's test of a [TEST] copy with sample data standing in for the named
 * steps (the trigger, usually). n8n waits for the run and answers when it has
 * ended. Refused unless the workflow's name starts with [TEST] and it is
 * switched off.
 */
export async function testWithPins(
  mcp: Pick<N8nMcp, "callTool">,
  client: Pick<N8nClient, "getWorkflow">,
  workflowId: string,
  input: { triggerNodeName: string; pinData: Record<string, Array<{ json: Record<string, unknown> }>>; timeoutSeconds?: number },
): Promise<{ runId: string | null; raw: unknown }> {
  await onlyTestCopy(client, workflowId, "test");
  const seconds = input.timeoutSeconds ?? 120;
  const raw = await mcp.callTool("test_workflow", { workflowId, pinData: input.pinData, triggerNodeName: input.triggerNodeName, timeout: seconds }, (seconds + 20) * 1000);
  return { runId: runIdOf(raw), raw };
}