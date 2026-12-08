import { cleanValue, n8nBaseUrl } from "./key-checks";

/**
 * Client for the n8n public API ({N8N_BASE_URL}/api/v1, header X-N8N-API-KEY).
 * Endpoints and accepted fields were taken from the owner's instance
 * (knowledge/n8n-openapi.yml, `npm run n8n:openapi`).
 *
 * On purpose there is NO publish/activate function here. The app can:
 * create and read workflows, read executions, list credentials (names and
 * types only; it never creates or changes one), and delete a workflow ONLY
 * when its name starts with "[TEST]" (its own test copies).
 *
 * `updateWorkflow` exists for exactly two callers in lib/hana/fix.ts: applying
 * a fix the owner approved, and rolling it back. Both keep a backup first.
 * Nothing else may call it.
 *
 * `updateTestWorkflow` (the owner's yes of 2026-11-15) changes a workflow
 * ONLY when its name starts with "[TEST]" and it is switched off: the
 * self-fix loop's own test copy, updated in place after Kai fixed the build.
 *
 * `archiveWorkflow` (the owner's yes of 2026-11-15) archives a workflow, never
 * deletes it for good. Its one caller is lib/job-delete.ts ("Delete from the
 * office AND n8n"): only workflows on the deleted job's own record, only
 * after the owner saw the exact list.
 *
 * Data tables (the owner's yes of 2026-12-08): `listDataTables` and
 * `dataTableUsers` read a table's name, its columns and what uses it.
 * NEVER a row: there is no function here that reads rows, and none may be
 * added. `createDataTable` makes a NEW table and writes its first rows; its
 * one caller is lib/handover/setup.ts, on the owner's click. Nothing here
 * changes, renames or deletes a table or a column, and nothing deletes a
 * table (the owner: "Never delete a table yourself"). No such function may
 * be added.
 *
 * The ONE thing that removes rows is `emptyTestTable` (the owner's yes of
 * 2026-12-08: each [TEST] copy gets its own "[TEST] ..." tables, emptied
 * before a test pass, so a test never writes into a real table). It reads the
 * table first and refuses anything whose name does not start with "[TEST] "
 * or is not exactly the name its caller has on record. Its one caller is
 * lib/handover/setup.ts, for tables on a job's own list of test tables.
 */

/** How the office names the tables of its own test copies (the same words as TEST_TABLE_PREFIX in lib/handover/tables.ts). */
const TEST_TABLE_NAME = "[TEST] ";

export class N8nError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

/** Fields the API accepts on a node (additionalProperties: false). */
const NODE_FIELDS = [
  "id", "name", "webhookId", "disabled", "notesInFlow", "notes", "type", "typeVersion", "executeOnce", "alwaysOutputData",
  "retryOnFail", "maxTries", "waitBetweenTries", "continueOnFail", "onError", "position", "parameters", "credentials",
] as const;

/** Workflow settings the API accepts (additionalProperties: false). */
const SETTINGS_FIELDS = [
  "saveExecutionProgress", "saveManualExecutions", "saveDataErrorExecution", "saveDataSuccessExecution", "executionTimeout",
  "errorWorkflow", "timezone", "executionOrder", "callerPolicy", "callerIds", "timeSavedPerExecution", "availableInMCP",
] as const;

/** Every node/settings field the API accepts: used when saving an EXISTING workflow, so nothing it had is lost. */
const NODE_FIELDS_ALL = [...NODE_FIELDS, "customTelemetryTags", "extendsCredential"] as const;
const SETTINGS_FIELDS_ALL = [
  ...SETTINGS_FIELDS, "binaryMode", "engineType", "timeSavedMode", "redactionPolicy", "redactCallerExecutions", "customTelemetryTags", "credentialResolverId",
] as const;

export interface N8nWorkflowInput {
  name: string;
  nodes: Array<Record<string, unknown>>;
  connections: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

export interface N8nWorkflow extends N8nWorkflowInput {
  id: string;
  active?: boolean;
  /** Not null when the workflow is published (live). */
  activeVersionId?: string | null;
  versionId?: string;
  updatedAt?: string;
  isArchived?: boolean;
  staticData?: unknown;
}

/** True when the workflow is published, i.e. its triggers are live. */
export function isLive(wf: Pick<N8nWorkflow, "active" | "activeVersionId">): boolean {
  return wf.activeVersionId != null || wf.active === true;
}

/**
 * The body for PUT /workflows/{id}: the workflow as n8n returned it, reduced
 * to the fields the API accepts. Credentials and static data are kept.
 */
export function toUpdateBody(wf: N8nWorkflow): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: wf.name,
    nodes: wf.nodes.map((n) => pick(n, NODE_FIELDS_ALL)),
    connections: wf.connections,
    settings: pick(wf.settings ?? {}, SETTINGS_FIELDS_ALL),
  };
  if (wf.staticData != null) body.staticData = wf.staticData;
  return body;
}

/** What GET /credentials returns per credential. Secret values are never returned by n8n. */
export interface N8nCredential {
  id: string;
  name: string;
  type: string;
}

/** One of n8n's own data tables: its name and its columns. The office never reads a row. */
export interface N8nDataTable {
  id: string;
  name: string;
  columns: Array<{ name: string; type: string }>;
  createdAt?: string;
}

/** Who uses a data table, by n8n's own answer. `hidden`: users this API key is not allowed to see. */
export interface N8nTableUsers {
  users: Array<{ id: string; name: string; type: string }>;
  hidden: number;
}

/** A data table the office is about to make. */
export interface N8nNewTable {
  name: string;
  columns: Array<{ name: string; type: string }>;
  /** Its first rows: column name to value. */
  rows?: Array<Record<string, unknown>>;
}

/** What n8n answers when a table is made or read, when rows are added to it, and when its rows are cleared. */
type TableReply = Record<string, unknown>;
type RowsReply = { insertedRows?: number };
type ClearReply = { deletedCount?: number };

export interface N8nExecution {
  id: string;
  finished?: boolean;
  mode?: string;
  status?: string;
  startedAt?: string;
  stoppedAt?: string;
  workflowId?: string;
  data?: {
    resultData?: {
      error?: { message?: string; description?: string; node?: { name?: string } };
      lastNodeExecuted?: string;
      runData?: Record<
        string,
        Array<{
          executionStatus?: string;
          error?: { message?: string; description?: string };
          /** Output items per output branch (null for a branch that produced nothing). */
          data?: { main?: Array<Array<{ json?: Record<string, unknown> }> | null> };
        }>
      >;
    };
  };
}

const pick = (obj: Record<string, unknown>, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(obj).filter(([k, v]) => keys.includes(k) && v !== undefined));

/**
 * The exact body for POST /workflows: only fields the API accepts. Anything
 * else (id, active, tags, pinData, meta, unknown node fields) is dropped, so
 * a workflow can never be created active.
 */
export function toCreateBody(wf: N8nWorkflowInput, opts: { stripCredentials?: boolean } = {}): N8nWorkflowInput {
  return {
    name: wf.name,
    nodes: wf.nodes.map((n) => {
      const node = pick(n, NODE_FIELDS);
      if (opts.stripCredentials) delete node.credentials;
      return node;
    }),
    connections: wf.connections,
    settings: pick(wf.settings ?? {}, SETTINGS_FIELDS),
  };
}

export interface N8nClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Extra attempts for safe (GET) requests. */
  retries?: number;
  /** Test hook: wait between retries. */
  sleep?: (ms: number) => Promise<void>;
}

export function createN8nClient(o: N8nClientOptions) {
  const base = o.baseUrl.replace(/\/+$/, "");
  const doFetch = o.fetchImpl ?? fetch;
  const timeoutMs = o.timeoutMs ?? 20_000;
  const retries = o.retries ?? 2;
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  function explain(status: number, body: string): string {
    let detail = "";
    try {
      detail = (JSON.parse(body) as { message?: string }).message ?? "";
    } catch {
      detail = body.slice(0, 200);
    }
    if (status === 401 || status === 403) return `n8n rejected the API key (HTTP ${status}). Create a new key in n8n: Settings → n8n API. ${detail}`.trim();
    if (status === 404) return `n8n could not find that (HTTP 404). ${detail}`.trim();
    if (status === 400) return `n8n rejected the request (HTTP 400): ${detail || "invalid data"}`;
    if (status === 429) return "n8n is rate-limiting requests (HTTP 429). Wait a minute and try again.";
    return `n8n returned HTTP ${status}. ${detail}`.trim();
  }

  async function request<T>(method: "GET" | "POST" | "DELETE" | "PUT", path: string, opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {}): Promise<T> {
    const url = new URL(`${base}/api/v1${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    // Only GETs are retried: repeating a create could make duplicate workflows.
    const attempts = method === "GET" ? retries + 1 : 1;
    let last: N8nError = new N8nError("n8n request failed.");

    for (let i = 0; i < attempts; i++) {
      if (i > 0) await sleep(500 * 2 ** (i - 1));
      let res: Response;
      try {
        res = await doFetch(url, {
          method,
          headers: { "X-N8N-API-KEY": o.apiKey, accept: "application/json", ...(opts.body ? { "content-type": "application/json" } : {}) },
          body: opts.body ? JSON.stringify(opts.body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        last = new N8nError(timedOut ? `n8n did not answer within ${Math.round(timeoutMs / 1000)} seconds.` : `Could not reach n8n at ${base}. Check N8N_BASE_URL and your internet connection.`);
        continue;
      }
      const text = await res.text();
      if (res.ok) {
        try {
          return (text ? JSON.parse(text) : {}) as T;
        } catch {
          throw new N8nError("n8n sent a reply that is not JSON.", res.status);
        }
      }
      last = new N8nError(explain(res.status, text), res.status);
      if (res.status !== 429 && res.status < 500) break; // retrying won't help
    }
    throw last;
  }

  return {
    baseUrl: base,

    /** Link that opens the workflow in the n8n editor. */
    workflowUrl: (id: string) => `${base}/workflow/${encodeURIComponent(id)}`,

    listWorkflows(q: { limit?: number; cursor?: string; name?: string } = {}) {
      return request<{ data: N8nWorkflow[]; nextCursor?: string | null }>("GET", "/workflows", {
        query: { limit: q.limit ?? 50, cursor: q.cursor, name: q.name, excludePinnedData: "true" },
      });
    },

    getWorkflow(id: string) {
      return request<N8nWorkflow>("GET", `/workflows/${encodeURIComponent(id)}`);
    },

    /** Creates the workflow (always inactive: the API has no "active" field on create). */
    createWorkflow(wf: N8nWorkflowInput, opts: { stripCredentials?: boolean } = {}) {
      return request<N8nWorkflow>("POST", "/workflows", { body: toCreateBody(wf, opts) });
    },

    /** Existing credentials: id, name and type only. Read-only. */
    async listCredentials(): Promise<N8nCredential[]> {
      const out: N8nCredential[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await request<{ data: N8nCredential[]; nextCursor?: string | null }>("GET", "/credentials", { query: { limit: 100, cursor } });
        for (const c of res.data ?? []) out.push({ id: String(c.id), name: c.name, type: c.type });
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return out;
    },

    /**
     * Deletes one of the app's own test copies. Reads the workflow first and
     * refuses unless its name starts with "[TEST]" and it is not active.
     * Returns false if it was already gone.
     */
    async deleteTestWorkflow(id: string): Promise<boolean> {
      let wf: N8nWorkflow;
      try {
        wf = await request<N8nWorkflow>("GET", `/workflows/${encodeURIComponent(id)}`);
      } catch (err) {
        if (err instanceof N8nError && err.status === 404) return false;
        throw err;
      }
      if (typeof wf.name !== "string" || !wf.name.startsWith("[TEST]")) {
        throw new N8nError(`Refused to delete "${wf.name}": only workflows whose name starts with [TEST] may be deleted.`);
      }
      if (wf.active === true) throw new N8nError(`Refused to delete "${wf.name}": it is switched on in n8n.`);
      await request<unknown>("DELETE", `/workflows/${encodeURIComponent(id)}`);
      return true;
    },

    /**
     * Archives a workflow: n8n's soft delete (it leaves the list and stops
     * running; "Unarchive" in n8n brings it back with its address and history).
     * The owner's yes of 2026-11-15, for "Delete from the office AND n8n" only.
     * The one caller is lib/job-delete.ts, which names only workflows on the
     * deleted job's own record, after the owner saw the exact list. Reads the
     * workflow first and refuses unless it is still what the owner was shown
     * (same name, switched on or off as shown). Returns false if it was
     * already gone. Never deletes for good.
     */
    async archiveWorkflow(id: string, shown: { name: string; live: boolean }): Promise<boolean> {
      let wf: N8nWorkflow;
      try {
        wf = await request<N8nWorkflow>("GET", `/workflows/${encodeURIComponent(id)}`);
      } catch (err) {
        if (err instanceof N8nError && err.status === 404) return false;
        throw err;
      }
      if (wf.name !== shown.name) throw new N8nError(`Refused to archive "${wf.name}": it is not the workflow you were shown ("${shown.name}").`);
      if (isLive(wf) !== shown.live) throw new N8nError(`Refused to archive "${wf.name}": it was switched ${isLive(wf) ? "on" : "off"} in n8n after the list was shown.`);
      if (wf.isArchived === true) return true;
      const after = await request<N8nWorkflow>("POST", `/workflows/${encodeURIComponent(id)}/archive`);
      if (after.isArchived !== true) throw new N8nError(`n8n did not report "${wf.name}" as archived.`);
      return true;
    },

    /**
     * Saves a new version of one of the app's own test copies, in place (same
     * id, same address). Reads the workflow first and refuses unless its name
     * starts with "[TEST]", the new version's name does too, and it is
     * switched off. Never publishes. Used by the self-fix loop after Kai
     * fixed the original build.
     */
    async updateTestWorkflow(id: string, wf: N8nWorkflowInput): Promise<N8nWorkflow> {
      const current = await request<N8nWorkflow>("GET", `/workflows/${encodeURIComponent(id)}`);
      if (typeof current.name !== "string" || !current.name.startsWith("[TEST]") || !wf.name.startsWith("[TEST]")) {
        throw new N8nError(`Refused to change "${current.name}": only workflows whose name starts with [TEST] may be changed this way.`);
      }
      if (isLive(current)) throw new N8nError(`Refused to change "${current.name}": it is switched on in n8n.`);
      return request<N8nWorkflow>("PUT", `/workflows/${encodeURIComponent(id)}`, { query: { publishIfActive: "false" }, body: toCreateBody(wf) });
    },

    listExecutions(q: { workflowId?: string; limit?: number; includeData?: boolean; status?: "error" | "success" | "crashed" | "waiting" | "running" }) {
      return request<{ data: N8nExecution[]; nextCursor?: string | null }>("GET", "/executions", {
        query: { workflowId: q.workflowId, limit: q.limit ?? 5, includeData: q.includeData ? "true" : "false", status: q.status },
      });
    },

    /**
     * Saves a changed version of an existing workflow. ONLY for a fix the
     * owner approved, or its rollback (lib/hana/fix.ts). If the workflow is
     * published, n8n puts the saved version live (`publishIfActive`); a
     * workflow that is switched off is never switched on by this.
     */
    updateWorkflow(id: string, wf: N8nWorkflow, opts: { publishIfActive: boolean }) {
      return request<N8nWorkflow>("PUT", `/workflows/${encodeURIComponent(id)}`, {
        query: { publishIfActive: opts.publishIfActive ? "true" : "false" },
        body: toUpdateBody(wf),
      });
    },

    getExecution(id: string) {
      return request<N8nExecution>("GET", `/executions/${encodeURIComponent(id)}`, { query: { includeData: "true" } });
    },

    /** n8n's own data tables: id, name and columns. Read-only, and never a row. */
    async listDataTables(): Promise<N8nDataTable[]> {
      const out: N8nDataTable[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await request<{ data: Array<Record<string, unknown>>; nextCursor?: string | null }>("GET", "/data-tables", { query: { limit: 100, cursor } });
        for (const t of res.data ?? []) out.push(tableOf(t));
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return out;
    },

    /**
     * The workflows (and anything else) that use a data table, as n8n itself
     * lists them. n8n also names archived workflows here and does not say
     * whether one is switched on. Read-only.
     */
    async dataTableUsers(id: string): Promise<N8nTableUsers> {
      const users: N8nTableUsers["users"] = [];
      let hidden = 0;
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await request<{ data?: Array<Record<string, unknown>>; nextCursor?: string | null; inaccessibleCount?: number }>(
          "GET", `/data-tables/${encodeURIComponent(id)}/dependencies`, { query: { limit: 100, cursor } },
        );
        for (const d of res.data ?? []) users.push({ id: String(d.id ?? ""), name: String(d.name ?? ""), type: String(d.type ?? "") });
        hidden = Math.max(hidden, Number(res.inaccessibleCount ?? 0) || 0);
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return { users, hidden };
    },

    /**
     * Makes a NEW data table with its columns, then writes its first rows
     * (the owner's yes of 2026-12-08: "create a data table with its first
     * rows"). n8n refuses a name that is already taken, so this can never
     * replace a table. If the rows cannot be written the table still exists:
     * `rowsProblem` says so, and the caller tells the owner. Not retried: a
     * second try could make a second table.
     */
    async createDataTable(t: N8nNewTable): Promise<{ table: N8nDataTable; rowsAdded: number; rowsProblem: string | null }> {
      const made = await request<TableReply>("POST", "/data-tables", { body: { name: t.name, columns: t.columns.map((c) => ({ name: c.name, type: c.type })) } });
      const table = tableOf(made);
      if (!table.id) throw new N8nError("n8n did not return an id for the new data table.");
      if (table.columns.length === 0) table.columns = t.columns.map((c) => ({ name: c.name, type: c.type }));
      return { table, ...(await addRows(table.id, t.rows ?? [])) };
    },

    /**
     * Empties one of the office's OWN test tables and writes its first rows
     * again (the owner's yes of 2026-12-08: "[TEST]" tables, "emptied before a
     * test pass"). The table is read first: one whose name does not start with
     * "[TEST] ", or is not exactly the name the caller has on record for this
     * id, is refused before anything is sent. The table itself, its name and
     * its columns are never changed, and no table is ever deleted. Not
     * retried. If the rows cannot be written the table is empty:
     * `rowsProblem` says so.
     */
    async emptyTestTable(id: string, name: string, rows: Array<Record<string, unknown>> = []): Promise<{ removed: number; rowsAdded: number; rowsProblem: string | null }> {
      const current = tableOf(await request<TableReply>("GET", `/data-tables/${encodeURIComponent(id)}`));
      if (!name.startsWith(TEST_TABLE_NAME) || current.id !== id || current.name !== name) {
        throw new N8nError(`Refused to empty the data table ${id}: it is not the office's own test table "${name}" (its name in n8n is "${current.name}"). The office only ever empties a table it made for its tests, named "[TEST] ...".`);
      }
      const res = await request<ClearReply>("DELETE", `/data-tables/${encodeURIComponent(id)}/rows/clear`);
      return { removed: Number(res?.deletedCount ?? 0) || 0, ...(await addRows(id, rows)) };
    },
  };

  /** Writes rows into a table the office has just made or has just emptied (never into any other). A failure is told, not thrown: the table is there either way. */
  async function addRows(id: string, rows: Array<Record<string, unknown>>): Promise<{ rowsAdded: number; rowsProblem: string | null }> {
    if (rows.length === 0) return { rowsAdded: 0, rowsProblem: null };
    try {
      const res = await request<RowsReply>("POST", `/data-tables/${encodeURIComponent(id)}/rows`, { body: { data: rows, returnType: "count" } });
      return { rowsAdded: Number(res.insertedRows ?? rows.length) || 0, rowsProblem: null };
    } catch (err) {
      return { rowsAdded: 0, rowsProblem: err instanceof Error ? err.message : "n8n did not take the rows." };
    }
  }
}

/** A data table as the office keeps it: nothing but its id, name and columns. */
function tableOf(t: Record<string, unknown>): N8nDataTable {
  const columns = Array.isArray(t.columns) ? (t.columns as Array<Record<string, unknown>>) : [];
  return {
    id: String(t.id ?? ""), name: String(t.name ?? ""),
    columns: [...columns].sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0)).map((c) => ({ name: String(c.name ?? ""), type: String(c.type ?? "string") })),
    ...(typeof t.createdAt === "string" ? { createdAt: t.createdAt } : {}),
  };
}

export type N8nClient = ReturnType<typeof createN8nClient>;

/** Client from .env. Throws a plain-English error if the key is missing. */
export function n8nFromEnv(env: Record<string, string | undefined> = process.env): N8nClient {
  const apiKey = cleanValue(env.N8N_API_KEY);
  if (!apiKey) throw new N8nError("N8N_API_KEY is not set. Add it to .env (see Settings).");
  return createN8nClient({ baseUrl: n8nBaseUrl(env), apiKey });
}

/**
 * Create, then read back to confirm it saved with every node. Never activates.
 */
export async function pushAndVerify(client: N8nClient, wf: N8nWorkflowInput, opts: { stripCredentials?: boolean } = {}) {
  const created = await client.createWorkflow(wf, opts);
  if (!created?.id) throw new N8nError("n8n did not return an id for the new workflow.");
  const saved = await client.getWorkflow(created.id);
  const want = wf.nodes.map((n) => String(n.name)).sort();
  const got = (saved.nodes ?? []).map((n) => String(n.name)).sort();
  const verified = saved.name === wf.name && JSON.stringify(want) === JSON.stringify(got);
  if (saved.active === true) throw new N8nError("n8n reports the new workflow as active. This should never happen; deactivate it in n8n.");
  return { id: created.id, url: client.workflowUrl(created.id), verified, nodeCount: got.length };
}
