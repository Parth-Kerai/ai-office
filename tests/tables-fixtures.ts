import type { HandoverTools, SavedLogin } from "@/lib/handover/check";
import type { TableMaker, TestTableKeeper } from "@/lib/handover/setup";
import { tableLists, type TableJob, type TableSource } from "@/lib/handover/tables";
import type { N8nDataTable, N8nTableUsers } from "@/lib/n8n-client";
import type { Build } from "@/lib/schemas/team";

/**
 * n8n's own description of the Data Table step, exactly as the owner's n8n
 * gives it (MCP get_node_types, read on 2026-12-08), and a stand-in for the
 * data tables of an n8n. The step takes no login: there is no
 * "interface Credentials" in any of these.
 */

const fence = "```";

const CHOOSER = `/**
 * Data table
 * @builderHint Default to mode: 'list' which is easier for users to set up
 * @searchListMethod tableSearch
 * @default {"mode":"list","value":""}
 */
    dataTableId?: { __rl: true; mode: 'list' | 'name' | 'id'; value: string; cachedResultName?: string };`;

const CONDITION = `      /** Choose from the list, or specify using an &lt;a href="https://docs.n8n.io/code/expressions/"&gt;expression&lt;/a&gt;
       * @loadOptionsMethod getDataTableColumns
       * @default id
       */
      keyName?: string | Expression<string>;
      /** Condition
       * @loadOptionsMethod getConditionsForColumn
       * @default eq
       */
      condition?: string | Expression<string>;
      /** Value
       * @displayOptions.hide { condition: ["isEmpty", "isNotEmpty", "isTrue", "isFalse"] }
       */
      keyValue?: string | Expression<string>;`;

const MAPPER_TYPES = `// Helper types for special n8n fields
type ResourceMapperField = { id?: string; displayName?: string; required?: boolean; defaultMatch?: boolean; display?: boolean; type?: string; canBeUsedToMatch?: boolean; [key: string]: unknown };
type ResourceMapperCommon = { matchingColumns?: string[]; cachedResultName?: string; [key: string]: unknown };
type ResourceMapperValue = ResourceMapperCommon & { mappingMode: string; value?: null | Record<string, unknown>; schema?: ResourceMapperField[] };
`;

const COLUMNS = `/**
 * Columns
 * @default {"mappingMode":"defineBelow","value":null}
 */
    columns?: ResourceMapperValue;`;

const def = (operation: string, Name: string, helpers: string, body: string) => `## n8n-nodes-base.dataTable (v11)

${fence}typescript
/**
 * Data table Node - Version 1.1
 * Discriminator: resource=row, operation=${operation}
 */


${helpers}/** ${Name} */
export type DataTableV11Row${Name}Params = {
  resource: 'row';
  operation: '${operation}';
${CHOOSER}
${body}
};

export type DataTableV11Row${Name}Output = {
  createdAt?: string;
  id?: number;
  updatedAt?: string;
};

export type DataTableV11Row${Name}Node = {
  type: 'n8n-nodes-base.dataTable';
  version: 1.1;
  config: NodeConfig<DataTableV11Row${Name}Params>;
  output?: Items<DataTableV11Row${Name}Output>;
};
${fence}`;

const FILTERS_REQUIRED = `/**
 * Must Match
 * @default anyCondition
 */
    matchType?: 'anyCondition' | 'allConditions' | Expression<string>;
/**
 * Filter to decide which rows get
 * @default {}
 */
    filters: {
        /** Conditions
     * @minItems 1
     */
    conditions: [{
${CONDITION}
    }, ...Array<{
${CONDITION}
    }>];
  };`;

const FILTERS_OPTIONAL = `/**
 * Must Match
 * @default anyCondition
 */
    matchType?: 'anyCondition' | 'allConditions' | Expression<string>;
/**
 * Filter to decide which rows get
 * @default {}
 */
    filters?: {
        /** Conditions
     */
    conditions?: Array<{
${CONDITION}
    }>;
  };`;

export const TABLE_GET_DEF = def("get", "Get", "", `${FILTERS_OPTIONAL}
/**
 * Whether to return all results or only up to a given limit
 * @default false
 */
    returnAll?: boolean | Expression<boolean>;
/**
 * Max number of results to return
 * @displayOptions.show { returnAll: [false] }
 * @default 50
 */
    limit?: number | Expression<number>;
/**
 * Whether to sort the results by a column
 * @default false
 */
    orderBy?: boolean | Expression<boolean>;
/**
 * Choose from the list, or specify using an &lt;a href="https://docs.n8n.io/code/expressions/"&gt;expression&lt;/a&gt;
 * @loadOptionsMethod getDataTableColumns
 * @displayOptions.show { orderBy: [true] }
 * @default createdAt
 */
    orderByColumn?: string | Expression<string>;`);

export const TABLE_INSERT_DEF = def("insert", "Insert", MAPPER_TYPES, `${COLUMNS}
/**
 * Options
 * @default {}
 */
    options?: {
    /** Whether to improve bulk insert performance 5x by not returning inserted data
     * @default false
     */
    optimizeBulk?: boolean;
  };`);

export const TABLE_UPSERT_DEF = def("upsert", "Upsert", MAPPER_TYPES, `${FILTERS_REQUIRED}
${COLUMNS}
/**
 * Options
 * @default {}
 */
    options?: {
    /** Whether the operation simulates and returns affected rows in their "before" and "after" states
     * @default false
     */
    dryRun?: boolean | Expression<boolean>;
  };`);

/** A condition of the two steps that only ask whether a row is there: a column and a value, no kind of comparison. */
const MATCH_CONDITION = `      /** Choose from the list, or specify using an &lt;a href="https://docs.n8n.io/code/expressions/"&gt;expression&lt;/a&gt;
       * @loadOptionsMethod getDataTableColumns
       * @default id
       */
      keyName?: string | Expression<string>;
      /** Value
       * @displayOptions.hide { condition: ["isEmpty", "isNotEmpty", "isTrue", "isFalse"] }
       */
      keyValue?: string | Expression<string>;`;

/** "Row exists" and "row does not exist", exactly as the owner's n8n gives them (knowledge/node-types/fetched): they have no output type. */
const matchDef = (operation: string, Name: string, says: string) => `## n8n-nodes-base.dataTable (v11)

${fence}typescript
/**
 * Data table Node - Version 1.1
 * Discriminator: resource=row, operation=${operation}
 */


/** ${says} */
export type DataTableV11Row${Name}Params = {
  resource: 'row';
  operation: '${operation}';
${CHOOSER}
/**
 * Must Match
 * @default anyCondition
 */
    matchType?: 'anyCondition' | 'allConditions' | Expression<string>;
/**
 * Filter to decide which rows get
 * @default {}
 */
    filters: {
        /** Conditions
     * @minItems 1
     */
    conditions: [{
${MATCH_CONDITION}
    }, ...Array<{
${MATCH_CONDITION}
    }>];
  };
};

export type DataTableV11Row${Name}Node = {
  type: 'n8n-nodes-base.dataTable';
  version: 1.1;
  config: NodeConfig<DataTableV11Row${Name}Params>;
};
${fence}`;

export const TABLE_ROW_EXISTS_DEF = matchDef("rowExists", "RowExists", "Match input items that are in the data table");
export const TABLE_ROW_NOT_EXISTS_DEF = matchDef("rowNotExists", "RowNotExists", "Match input items that are not in the data table");

/** What n8n answers when the step type is asked for without naming a kind. */
export const TABLE_KINDS =
  "\n\n# Errors\n\nError: Node 'n8n-nodes-base.dataTable' requires resource and operation discriminators. Available resource (operations): row (delete_rows, get, insert, row_exists, row_not_exists, update, upsert); table (clear, create, delete, list, update).";

const TABLE_DEFS: Record<string, string> = { get: TABLE_GET_DEF, insert: TABLE_INSERT_DEF, upsert: TABLE_UPSERT_DEF, rowExists: TABLE_ROW_EXISTS_DEF, rowNotExists: TABLE_ROW_NOT_EXISTS_DEF };

export const TABLES: N8nDataTable[] = [
  { id: "tblSettings00001", name: "Roster Settings", columns: [{ name: "setting", type: "string" }, { name: "value", type: "string" }] },
  { id: "tblShifts0000002", name: "Roster Shifts", columns: [{ name: "staffName", type: "string" }, { name: "weekStart", type: "date" }, { name: "hours", type: "number" }] },
  { id: "tblShared0000003", name: "Shared Entries", columns: [{ name: "name", type: "string" }] },
];

/** Who uses which table: "Shared Entries" is used by somebody else's workflow. */
export const USERS: Record<string, N8nTableUsers> = {
  tblShared0000003: { users: [{ id: "wfOther", name: "Payroll export", type: "parentWorkflow" }], hidden: 0 },
};

/** A stand-in for the two reads of lib/n8n-client.ts, counting what was asked. */
export function fakeTables(o: { tables?: N8nDataTable[] | Error; users?: Record<string, N8nTableUsers | Error> } = {}) {
  const asked = { lists: 0, users: [] as string[] };
  const source: TableSource = {
    async listDataTables() {
      asked.lists++;
      if (o.tables instanceof Error) throw o.tables;
      return structuredClone(o.tables ?? TABLES);
    },
    async dataTableUsers(id) {
      asked.users.push(id);
      const r = (o.users ?? USERS)[id];
      if (r instanceof Error) throw r;
      return r ?? { users: [], hidden: 0 };
    },
  };
  return { source, asked };
}

/** A stand-in for the owner's n8n that knows the Data Table step and, when asked to, n8n's own tables. */
export function fakeN8nWithTables(o: { source?: TableSource | null; job?: TableJob; logins?: SavedLogin[]; invalid?: Record<string, string[]>; defs?: Record<string, string> } = {}) {
  const asked = { lookups: [] as Array<Record<string, unknown>>, definitions: [] as Array<Record<string, unknown>> };
  const tools: HandoverTools = {
    listCredentials: async () => o.logins ?? [],
    async nodeDefinitions([q]) {
      asked.definitions.push(q);
      const extra = o.defs?.[q.nodeId];
      if (extra) return `# TypeScript Type Definitions\n\n${extra}`;
      if (q.nodeId !== "n8n-nodes-base.dataTable") return `# TypeScript Type Definitions\n\n# Errors\n\nNode '${q.nodeId}' not found`;
      if (!q.operation) return `# TypeScript Type Definitions${TABLE_KINDS}`;
      const text = TABLE_DEFS[q.operation];
      return text ? `# TypeScript Type Definitions\n\n${text}` : `# TypeScript Type Definitions\n\n# Errors\n\nNode '${q.nodeId}' has no such operation`;
    },
    validateNodes: async (nodes) => nodes.map((x) => ({ name: x.name ?? "", valid: !o.invalid?.[x.name ?? ""], errors: o.invalid?.[x.name ?? ""] ?? [] })),
    // n8n's own lookup tool needs a login: a step without one is never asked through it.
    async lookup(q) {
      asked.lookups.push(q);
      throw new Error("explore_node_resources needs credentialType and credentialId");
    },
    ...(o.source === null ? {} : { ownLists: tableLists(o.source ?? fakeTables().source, o.job) }),
  };
  return { tools, asked };
}

/**
 * An n8n whose data tables live in memory: the two reads, the optional look at every workflow, and the ONE function
 * that makes a table. There is nothing here that could change or delete a table, as in the real client.
 */
export function memoryTables(
  o: {
    tables?: N8nDataTable[];
    users?: Record<string, N8nTableUsers>;
    workflows?: FakeWorkflow[];
    /** A reason why making this table fails, or null. */
    failCreate?: (name: string) => string | null;
    /** Why the first rows cannot be written (the table is still made). */
    failRows?: string | null;
    /** A reason why emptying this test table fails, or null. */
    failEmpty?: (name: string) => string | null;
  } = {},
) {
  const tables = structuredClone(o.tables ?? TABLES);
  const rows = new Map<string, Array<Record<string, unknown>>>();
  const calls: string[] = [];
  /** The workflows of this n8n, and what n8n itself says uses each table: a test may change both as it goes. */
  const workflows: FakeWorkflow[] = structuredClone(o.workflows ?? []);
  const users: Record<string, N8nTableUsers> = structuredClone(o.users ?? USERS);
  let made = 0;
  const everyWorkflow = async () => {
    calls.push("workflows");
    return { data: structuredClone(workflows), nextCursor: null };
  };
  const maker: TableMaker & Pick<TestTableKeeper, "emptyTestTable"> = {
    async listDataTables() {
      calls.push("list");
      return structuredClone(tables);
    },
    async dataTableUsers(id) {
      calls.push(`users ${id}`);
      return structuredClone(users[id] ?? { users: [], hidden: 0 });
    },
    ...(o.workflows ? { listWorkflows: everyWorkflow } : {}),
    async createDataTable(t) {
      calls.push(`create ${t.name}`);
      const why = o.failCreate?.(t.name);
      if (why) throw new Error(why);
      if (tables.some((x) => x.name === t.name)) throw new Error("n8n returned HTTP 409. A data table with this name already exists.");
      const table: N8nDataTable = { id: `made${String(++made).padStart(12, "0")}`, name: t.name, columns: t.columns.map((c) => ({ ...c })) };
      tables.push(table);
      if (t.rows?.length && o.failRows) return { table: structuredClone(table), rowsAdded: 0, rowsProblem: o.failRows };
      rows.set(table.id, structuredClone(t.rows ?? []));
      return { table: structuredClone(table), rowsAdded: t.rows?.length ?? 0, rowsProblem: null };
    },
    async emptyTestTable(id, name, newRows = []) {
      calls.push(`empty ${name}`);
      const table = tables.find((x) => x.id === id);
      if (!table) throw new Error("n8n could not find that (HTTP 404).");
      // As the real client does: the table is read first, and anything but the office's own test table is refused.
      if (!name.startsWith("[TEST] ") || table.name !== name) throw new Error(`Refused to empty the data table ${id}: it is not the office's own test table "${name}".`);
      const why = o.failEmpty?.(name);
      if (why) throw new Error(why);
      const removed = rows.get(id)?.length ?? 0;
      rows.set(id, structuredClone(newRows));
      return { removed, rowsAdded: newRows.length, rowsProblem: null };
    },
  };
  /** The same n8n as the office's TEST tables need it: also every workflow, and one workflow by its ID (404 when it is gone). */
  const keeper: TestTableKeeper = {
    ...maker,
    listWorkflows: everyWorkflow,
    async getWorkflow(id) {
      calls.push(`workflow ${id}`);
      const wf = workflows.find((w) => w.id === id);
      if (!wf) throw Object.assign(new Error("n8n could not find that (HTTP 404)."), { status: 404 });
      return structuredClone(wf);
    },
  };
  return { maker, keeper, tables, rows, calls, workflows, users };
}

/** A workflow as n8n lists it, for the stand-in above. */
export interface FakeWorkflow {
  id: string;
  name: string;
  active?: boolean;
  activeVersionId?: string | null;
  isArchived?: boolean;
  nodes: Array<Record<string, unknown>>;
}

type Params = Record<string, unknown>;
export const tableStep = (name: string, operation: string, parameters: Params, x = 220) => ({
  id: name.toLowerCase().replace(/\s+/g, "-"), name, type: "n8n-nodes-base.dataTable", typeVersion: 1.1, position: [x, 0] as [number, number],
  parameters: { resource: "row", operation, ...parameters },
});

/** A chooser that names a table and leaves the ID to the office, as Kai's rules say. */
export const byName = (name: string) => ({ __rl: true, mode: "list", value: "", cachedResultName: name });

export function tableBuild(nodes: Array<Record<string, unknown>>, over: Record<string, unknown> = {}): Build {
  return {
    summary: "Keeps the roster in n8n's own data tables.",
    workflow: { name: "Sample: roster", nodes, connections: {}, settings: { executionOrder: "v1" } },
    errorWorkflow: null, credentialPlaceholders: [], uncertain: [], generatedSecrets: [], dataTables: [], ...over,
  } as unknown as Build;
}
