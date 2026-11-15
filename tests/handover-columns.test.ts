import { describe, expect, it } from "vitest";
import { checkHandover, itemsForKai, type HandoverTools, type SavedLogin } from "@/lib/handover/check";
import { columnLookups, parseDefinition, siblingOperations } from "@/lib/handover/definition";
import type { Build } from "@/lib/schemas/team";

/**
 * Kai's check and column mappings (the owner's request of 2026-11-15): a
 * step that writes rows must not be handed over with its mapping empty, and
 * every column it maps must really exist. The real columns are read through
 * the owner's login. Nothing in the check names an app: the definitions
 * below are in the form n8n gives them (get_node_types, 2026-11-15).
 */

const fence = "```";
const sheetDef = (operation: string, body: string) => `## n8n-nodes-base.googleSheets (v47)

${fence}typescript
/**
 * Google Sheets Node - Version 4.7
 * Discriminator: resource=sheet, operation=${operation}
 */

type ResourceMapperValue = { mappingMode: string; value?: null | Record<string, unknown> };

interface Credentials {
  googleApi: CredentialReference;
  googleSheetsOAuth2Api: CredentialReference;
}

export type GoogleSheetsV47Sheet${operation}Params = {
  resource: 'sheet';
  operation: '${operation}';
  authentication?: 'serviceAccount' | 'oAuth2' | Expression<string>;
/**
 * Document
 * @searchListMethod spreadSheetsSearch
 */
    documentId?: { __rl: true; mode: 'list' | 'url' | 'id'; value: string; cachedResultName?: string };
/**
 * Sheet
 * @searchListMethod sheetsSearch
 */
    sheetName?: { __rl: true; mode: 'list' | 'url' | 'id' | 'name'; value: string; cachedResultName?: string };
${body}
  options?: {
    cellFormat?: 'RAW' | 'USER_ENTERED';
  };
};
${fence}`;
const WRITES = `/**
 * Columns
 * @default {"mappingMode":"defineBelow","value":null}
 */
    columns?: ResourceMapperValue;`;
const READS = `/**
 * Filters
 */
    filtersUI?: {
    values?: Array<{
      /** Choose from the list
       * @loadOptionsMethod getSheetHeaderRowWithGeneratedColumnNames
       */
      lookupColumn?: string | Expression<string>;
      lookupValue?: string | Expression<string>;
    }>;
  };`;
const MANY = "# TypeScript Type Definitions\n\n# Errors\n\nError: Node 'n8n-nodes-base.googleSheets' requires resource and operation discriminators. Available resource (operations): sheet (append, append_or_update, clear, read, update); spreadsheet (create, delete_spreadsheet).";

const LOGINS: SavedLogin[] = [{ id: "cred-sheets", name: "Google Sheets account", type: "googleSheetsOAuth2Api" }];
const COLUMNS = ["Name", "Email", "Phone", "Message"].map((c) => ({ name: c, value: c }));

/** A stand-in for the owner's n8n that knows one sheet with four columns. */
function fakeN8n(o: { columns?: Array<{ name: string; value: string }> | Error; firstPage?: Array<{ name: string; value: string }> } = {}) {
  const asked = { definitions: [] as Array<Record<string, unknown>>, lookups: [] as Array<Record<string, unknown>> };
  const docs = [{ name: "Enquiries", value: "doc-1" }];
  const tools: HandoverTools = {
    listCredentials: async () => LOGINS,
    async nodeDefinitions([q]) {
      asked.definitions.push(q);
      if (q.nodeId !== "n8n-nodes-base.googleSheets") return `# TypeScript Type Definitions\n\n# Errors\n\nNode '${q.nodeId}' not found`;
      if (!q.operation) return MANY;
      const op = q.operation.replace(/_(\w)/g, (_m, c: string) => c.toUpperCase());
      return `# TypeScript Type Definitions\n\n${sheetDef(op, op === "read" ? READS : op === "clear" ? "" : WRITES)}`;
    },
    validateNodes: async (nodes) => nodes.map((x) => ({ name: x.name ?? "", valid: true, errors: [] })),
    async lookup(q) {
      asked.lookups.push(q);
      if (q.methodName === "spreadSheetsSearch") return q.filter ? docs.filter((d) => d.name.includes(q.filter!)) : (o.firstPage ?? docs);
      if (q.methodName === "sheetsSearch") return [{ name: "Sheet1", value: "gid=0" }];
      if (q.methodName === "getSheetHeaderRowWithGeneratedColumnNames") {
        if (o.columns instanceof Error) throw o.columns;
        return o.columns ?? COLUMNS;
      }
      return [];
    },
  };
  return { tools, asked };
}

function build(columns: unknown, over: Record<string, unknown> = {}): Build {
  return {
    summary: "Saves each enquiry as a row.",
    workflow: {
      name: "Sample: enquiries to a sheet",
      nodes: [
        {
          id: "save-row", name: "Save Row", type: "n8n-nodes-base.googleSheets", typeVersion: 4.7, position: [220, 0],
          parameters: {
            resource: "sheet", operation: "append", authentication: "oAuth2",
            documentId: { __rl: true, mode: "list", value: "doc-1", cachedResultName: "Enquiries" },
            sheetName: { __rl: true, mode: "list", value: "gid=0", cachedResultName: "Sheet1" },
            ...(columns === undefined ? {} : { columns }), options: {}, ...over,
          },
          credentials: { googleSheetsOAuth2Api: { id: "cred-sheets", name: "Google Sheets account" } },
        },
      ],
      connections: {}, settings: { executionOrder: "v1" },
    },
    errorWorkflow: null, credentialPlaceholders: [], uncertain: [], generatedSecrets: [],
  } as unknown as Build;
}
const mapped = (value: Record<string, string>, matchingColumns: string[] = []) => ({ mappingMode: "defineBelow", value, matchingColumns, schema: [] });
const columnsOf = (b: Build) => (b.workflow.nodes[0].parameters as { columns: { value: Record<string, string>; matchingColumns: string[] } }).columns;

describe("reading where a step type lists its columns", () => {
  it("finds a step's column mapper, and the drop-down that lists the columns", () => {
    const write = parseDefinition(sheetDef("append", WRITES));
    expect(write.mappers).toEqual(["columns"]);
    expect(columnLookups(write)).toEqual([]);
    const read = parseDefinition(sheetDef("read", READS));
    expect(read.mappers).toEqual([]);
    expect(columnLookups(read).map((l) => l.method)).toEqual(["getSheetHeaderRowWithGeneratedColumnNames"]);
  });

  it("tells a list of columns from other drop-downs by its name, the plainest first", () => {
    const look = (method: string) => ({ path: "x", kind: "loadOptions" as const, method, show: {}, modes: [] });
    const def = { ...parseDefinition(""), lookups: [look("getConditionsForColumn"), look("getAttachmentColumns"), look("getColumnsMultiOptions"), look("getColumns"), look("getLabels"), { ...look("getTableColumns"), kind: "listSearch" as const }] };
    expect(columnLookups(def).map((l) => l.method)).toEqual(["getColumns", "getColumnsMultiOptions"]);
  });

  it("reads the other operations of a step's resource from n8n's own answer, readers first", () => {
    expect(siblingOperations(MANY, "sheet", "append")).toEqual(["read", "append_or_update", "clear", "update"]);
    expect(siblingOperations(MANY, "sheet", "appendOrUpdate")).toEqual(["read", "append", "clear", "update"]);
    expect(siblingOperations(MANY, "spreadsheet", "create")).toEqual(["delete_spreadsheet"]);
    expect(siblingOperations("no list here", "sheet", "append")).toEqual([]);
  });
});

describe("Kai's check of column mappings", () => {
  it("is satisfied when every mapped column really exists, and says where it read them", async () => {
    const n8n = fakeN8n();
    const r = await checkHandover(build(mapped({ Name: "={{ $json.Name }}", Email: "={{ $json.Email }}" })), n8n.tools);
    expect(r.items).toEqual([]);
    expect(r.confirmed).toContain('"Save Row": the 2 mapped columns exist there (read through your login "Google Sheets account").');
    // The columns were read with the step's own settings and login, through a list another operation of the step offers.
    const read = n8n.asked.lookups.find((q) => q.methodName === "getSheetHeaderRowWithGeneratedColumnNames")!;
    expect(read).toMatchObject({ nodeType: "n8n-nodes-base.googleSheets", methodType: "loadOptions", credentialId: "cred-sheets" });
    expect((read.currentNodeParameters as { documentId: { value: string } }).documentId.value).toBe("doc-1");
    expect(n8n.asked.definitions.some((q) => q.operation === "read")).toBe(true);
  });

  it("catches an empty mapping and gives Kai the real columns", async () => {
    for (const columns of [undefined, { mappingMode: "defineBelow", value: null }, mapped({})]) {
      const r = await checkHandover(build(columns), fakeN8n().tools);
      const [item] = itemsForKai(r);
      expect(item.kind).toBe("unfilled");
      expect(item.problem).toBe('In the step "Save Row", the column mapping (columns) is empty: it would write nothing.');
      expect(item.kai).toContain('"Name", "Email", "Phone", "Message"');
      expect(item.kai).toContain('"mappingMode": "autoMapInputData"');
      expect(item.owner).toContain('choose "Map Automatically"');
      expect(item.lesson).toMatchObject({ errorType: "column_mapping", nodeType: "n8n-nodes-base.googleSheets" });
      // A lesson is written for any workflow: no step, sheet or column names in it.
      expect(JSON.stringify(item.lesson)).not.toMatch(/Save Row|Enquiries|Phone/);
    }
  });

  it("catches a column the real sheet does not have, and names the real ones", async () => {
    const r = await checkHandover(build(mapped({ Name: "={{ $json.Name }}", Telephone: "={{ $json.Phone }}" })), fakeN8n().tools);
    const [item] = itemsForKai(r);
    expect(item.kind).toBe("not_found");
    expect(item.problem).toBe('The step "Save Row" maps the column "Telephone", which does not exist there.');
    expect(item.kai).toContain('"Name", "Email", "Phone", "Message"');
    expect(item.owner).toContain("If a column the workflow needs is missing, add it in the app first.");
  });

  it("corrects a name that differs only in capitals by itself: there is no choice to make", async () => {
    const r = await checkHandover(build(mapped({ name: "={{ $json.Name }}", " EMAIL": "={{ $json.Email }}" })), fakeN8n().tools);
    expect(r.items).toEqual([]);
    expect(Object.keys(columnsOf(r.build).value).sort()).toEqual(["Email", "Name"]);
    expect(columnsOf(r.build).value.Name).toBe("={{ $json.Name }}");
    expect(r.changed).toContain('"Save Row": the mapped column "name" is really called "Name" there, and was corrected.');
  });

  it('leaves "Map Automatically" alone: the columns come from the data', async () => {
    const n8n = fakeN8n();
    const r = await checkHandover(build({ mappingMode: "autoMapInputData", value: {}, matchingColumns: [], schema: [] }), n8n.tools);
    expect(r.items).toEqual([]);
    expect(n8n.asked.lookups.some((q) => q.methodName === "getSheetHeaderRowWithGeneratedColumnNames")).toBe(false);
  });

  it("wants a column to match on from a step that changes existing rows, and checks that it exists", async () => {
    const none = await checkHandover(build(mapped({ Name: "={{ $json.Name }}" }), { operation: "appendOrUpdate" }), fakeN8n().tools);
    expect(itemsForKai(none)[0].problem).toBe('The step "Save Row" changes existing rows but names no column to match on.');
    const wrong = await checkHandover(build(mapped({ Name: "={{ $json.Name }}" }, ["E-mail"]), { operation: "appendOrUpdate" }), fakeN8n().tools);
    expect(itemsForKai(wrong)[0].problem).toBe('The step "Save Row" matches rows on "E-mail", which is not a column there.');
    const right = await checkHandover(build(mapped({ Name: "={{ $json.Name }}", Email: "={{ $json.Email }}" }, ["Email"]), { operation: "appendOrUpdate" }), fakeN8n().tools);
    expect(right.items).toEqual([]);
  });

  it("says so, and fails nothing, when the real columns cannot be read", async () => {
    const r = await checkHandover(build(mapped({ Name: "={{ $json.Name }}" })), fakeN8n({ columns: new Error("The caller does not have permission") }).tools);
    expect(r.items).toEqual([]);
    expect(r.notChecked.join("\n")).toContain('"Save Row": 1 value could not be looked up (columns (the mapped columns))');
    // An empty mapping is still caught, without the list.
    const empty = await checkHandover(build(mapped({})), fakeN8n({ columns: new Error("The caller does not have permission") }).tools);
    expect(itemsForKai(empty)[0].kai).toContain("The real columns could not be read");
  });

  it("does not read columns of a sheet that is not chosen yet", async () => {
    const n8n = fakeN8n();
    const b = build(mapped({ Name: "={{ $json.Name }}" }), { documentId: { __rl: true, mode: "list", value: "", cachedResultName: "Bookings" } });
    const r = await checkHandover(b, n8n.tools);
    expect(r.items.map((i) => i.kind)).toEqual(["not_found"]);
    expect(n8n.asked.lookups.some((q) => q.methodName === "getSheetHeaderRowWithGeneratedColumnNames")).toBe(false);
  });
});

describe("Kai's check and a long list", () => {
  it("searches for a name that is not on the first page, and fills in its real ID", async () => {
    const firstPage = [{ name: "Old budget", value: "doc-9" }, { name: "Salary record", value: "doc-8" }];
    const n8n = fakeN8n({ firstPage });
    const b = build(mapped({ Name: "={{ $json.Name }}" }), { documentId: { __rl: true, mode: "list", value: "", cachedResultName: "Enquiries" } });
    const r = await checkHandover(b, n8n.tools);
    expect(r.items).toEqual([]);
    expect((r.build.workflow.nodes[0].parameters as { documentId: { value: string } }).documentId.value).toBe("doc-1");
    expect(r.changed.join("\n")).toContain('"Enquiries" (documentId) was found through your login "Google Sheets account"');
    expect(n8n.asked.lookups.filter((q) => q.methodName === "spreadSheetsSearch").map((q) => q.filter)).toEqual([undefined, "Enquiries"]);
  });

  it("searches for an ID that is not on the first page before calling it missing", async () => {
    const n8n = fakeN8n({ firstPage: [{ name: "Old budget", value: "doc-9" }] });
    const r = await checkHandover(build(mapped({ Name: "={{ $json.Name }}" })), n8n.tools);
    expect(r.items).toEqual([]);
    expect(r.confirmed.join("\n")).toContain('documentId "Enquiries" exists');
  });
});
