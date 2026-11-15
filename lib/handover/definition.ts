/**
 * Reads the definition of one step type as the owner's n8n describes it
 * (MCP get_node_types: TypeScript text with notes above each setting).
 *
 * Pure: text in, facts out. Nothing here knows any app. What it finds:
 *  - the login types the step accepts ("interface Credentials { ... }")
 *  - the names of the step's settings
 *  - which fields have a real lookup in the connected account
 *    ("@searchListMethod getChannels", "@loadOptionsMethod getUsers"), and
 *    when such a field is shown ("@displayOptions.show { select: ["channel"] }")
 */

export interface FieldLookup {
  /** Where the field sits in the step's settings: "channelId", "propertiesUi.propertyValues.key". */
  path: string;
  /** "listSearch": a chooser (list, id, name or address). "loadOptions": a drop-down. */
  kind: "listSearch" | "loadOptions";
  method: string;
  /** The field is only shown when these top-level settings have one of these values. */
  show: Record<string, unknown[]>;
  /** A chooser's ways of pointing at something: "list", "id", "name", "url". */
  modes: string[];
}

export interface StepDefinition {
  /** False when the text had no settings block the reader understands: then only the login types are trusted. */
  parsed: boolean;
  /** "Notion", "Slack": the step's own name in n8n. */
  displayName: string | null;
  credentialTypes: string[];
  /** Top-level setting names. */
  settings: string[];
  /** For a top-level setting with fixed choices: the choices ("authentication" -> ["apiKey", "oAuth2"]). */
  choices: Record<string, string[]>;
  /** Settings this definition is written for: it only describes a step whose settings have exactly these values ("resource" -> "message"). */
  pinned: Record<string, string>;
  lookups: FieldLookup[];
  /** Top-level settings that map values to the columns of a table or sheet ("columns"): n8n's column mapper. */
  mappers: string[];
}

const EMPTY: StepDefinition = { parsed: false, displayName: null, credentialTypes: [], settings: [], choices: {}, pinned: {}, lookups: [], mappers: [] };

/** `{ select: ["channel"], type: ["a", "b"] }` -> { select: ["channel"], type: ["a", "b"] }. Conditions on other levels ("/x", "&x") are left out. */
function readShow(text: string): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const m of text.matchAll(/(^|[{,\s])([/&]?[\w.]+):\s*\[([^\]]*)\]/g)) {
    const key = m[2];
    if (key.startsWith("/") || key.startsWith("&")) continue;
    try {
      out[key] = JSON.parse(`[${m[3]}]`) as unknown[];
    } catch {
      /* a condition the reader does not understand is ignored */
    }
  }
  return out;
}

const braces = (line: string) => (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);

export function parseDefinition(text: string): StepDefinition {
  if (!text.trim()) return structuredClone(EMPTY);
  const credentialTypes = [...(/interface Credentials\s*\{([^}]*)\}/.exec(text)?.[1] ?? "").matchAll(/(\w+)\s*:/g)].map((m) => m[1]);
  const displayName = /^\s*\*\s+([^*\n]+?) Node - Version/m.exec(text)?.[1]?.trim() ?? null;

  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*export (type|interface) \w*Params\b[^{]*\{\s*$/.test(l));
  if (start < 0) return { ...structuredClone(EMPTY), displayName, credentialTypes };

  const settings: string[] = [];
  const choices: Record<string, string[]> = {};
  const pinned: Record<string, string> = {};
  const lookups: FieldLookup[] = [];
  const mappers: string[] = [];
  /** Names of the settings we are inside of ("" for a nameless block). */
  const stack: string[] = [];
  let inDoc = false;
  let doc: { kind?: FieldLookup["kind"]; method?: string; show: Record<string, unknown[]> } = { show: {} };
  /** A setting whose type starts on a later line ("ephemeral?:" then "| {"). */
  let waiting: string | null = null;

  const readDoc = (line: string) => {
    const search = /@searchListMethod\s+(\w+)/.exec(line);
    const load = /@loadOptionsMethod\s+(\w+)/.exec(line);
    if (search) doc = { ...doc, kind: "listSearch", method: search[1] };
    else if (load) doc = { ...doc, kind: "loadOptions", method: load[1] };
    const show = /@displayOptions\.show\s*(\{.*\})/.exec(line);
    if (show) doc = { ...doc, show: { ...doc.show, ...readShow(show[1]) } };
  };

  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (inDoc || line.startsWith("/**")) {
      if (line.startsWith("/**")) doc = { show: {} };
      readDoc(line);
      inDoc = !line.includes("*/");
      continue;
    }
    const prop = /^(\w+)\??:\s*(.*)$/.exec(line);
    const delta = braces(line);
    if (prop) {
      const [, name, rest] = prop;
      const path = [...stack.filter(Boolean), name].join(".");
      if (stack.length === 0) {
        settings.push(name);
        const fixed = [...rest.matchAll(/'([^']*)'/g)].map((m) => m[1]);
        if (fixed.length && !rest.includes("{")) choices[name] = fixed;
        const only = /^'([^']*)';?$/.exec(rest);
        if (only) pinned[name] = only[1];
        if (/\bResourceMapperValue\b/.test(rest)) mappers.push(name);
      }
      if (doc.kind && doc.method) {
        const modes = [...(/mode:\s*([^;]+);/.exec(rest)?.[1] ?? "").matchAll(/'([^']*)'/g)].map((m) => m[1]);
        lookups.push({ path, kind: doc.kind, method: doc.method, show: doc.show, modes });
      }
      doc = { show: {} };
      waiting = rest === "" ? name : null;
      if (delta > 0) {
        stack.push(name);
        for (let k = 1; k < delta; k++) stack.push("");
      }
    } else if (delta > 0) {
      stack.push(waiting ?? "");
      for (let k = 1; k < delta; k++) stack.push("");
      waiting = null;
    }
    if (delta < 0) {
      for (let k = 0; k < -delta; k++) {
        if (stack.length === 0) return { parsed: true, displayName, credentialTypes, settings, choices, pinned, lookups, mappers }; // the closing brace of the settings block
        stack.pop();
      }
    }
  }
  return { parsed: true, displayName, credentialTypes, settings, choices, pinned, lookups, mappers };
}

/**
 * The drop-downs of a definition that list the columns (or fields) of the
 * table or sheet the step works on. Told from the lookup's own name, for any
 * app: n8n calls them "getColumns", "getSheetHeaderRow...", "get...Fields".
 * The plainest name comes first.
 */
export function columnLookups(def: StepDefinition): FieldLookup[] {
  const seen = new Set<string>();
  return def.lookups
    // Not the lists that are only some of the columns ("getAttachmentColumns") or are about one column ("getConditionsForColumn").
    .filter((l) => l.kind === "loadOptions" && /column|header|field/i.test(l.method) && !/condition|attachment/i.test(l.method) && !/For[A-Z]/.test(l.method))
    .filter((l) => !seen.has(l.method) && !!seen.add(l.method))
    .sort((a, b) => a.method.length - b.method.length);
}

const plainName = (s: string) => s.replace(/_/g, "").toLowerCase();

/**
 * n8n answers a question about a step type that has several kinds of step,
 * asked without naming one, with the list of them: "Available resource
 * (operations): sheet (append, read, update); spreadsheet (create)". Returns
 * the other operations of this step's resource, readers first.
 */
export function siblingOperations(text: string, resource: string | undefined, operation: string | undefined): string[] {
  const list = /Available resource \(operations\):\s*([^\n]+)/.exec(text)?.[1] ?? "";
  for (const m of list.matchAll(/([\w-]+)\s*\(([^)]*)\)/g)) {
    if (plainName(m[1]) !== plainName(resource ?? "")) continue;
    const ops = m[2].split(",").map((o) => o.trim()).filter((o) => o && plainName(o) !== plainName(operation ?? ""));
    const reads = /^(get|search|read|list|lookup|find|query)/i;
    return [...ops.filter((o) => reads.test(o)), ...ops.filter((o) => !reads.test(o))];
  }
  return [];
}

/**
 * Every kind of step a step type has, from n8n's answer to a question that named no kind: "Available resource
 * (operations): sheet (append, read); spreadsheet (create)". Names as n8n lists them there (with underscores).
 */
export function kindsIn(text: string): Array<{ resource: string; operation: string }> {
  const list = /Available resource \(operations\):\s*([^\n]+)/.exec(text)?.[1] ?? "";
  const out: Array<{ resource: string; operation: string }> = [];
  for (const m of list.matchAll(/([\w-]+)\s*\(([^)]*)\)/g)) {
    for (const operation of m[2].split(",").map((o) => o.trim()).filter(Boolean)) out.push({ resource: m[1], operation });
  }
  return out;
}

/** One answer of n8n can hold several definitions: each one from its "## <type>" heading to the next (the "# Errors" part left out). */
export function splitDefinitions(text: string): string[] {
  const body = text.split(/\n# Errors/)[0];
  return body.split(/\n(?=## )/).map((p) => p.trim()).filter((p) => p.startsWith("## ") && /export (type|interface) \w*Params\b/.test(p));
}

/** Is this definition written for exactly this step? False when it describes another kind of the same step type (another resource, operation or mode). */
export function describesStep(def: StepDefinition, parameters: Record<string, unknown>): boolean {
  return Object.entries(def.pinned).every(([name, value]) => parameters[name] === value);
}

/** Is a field with this "shown when" rule visible for a step with these settings? Null: cannot tell (a setting it depends on is not set). */
export function isShown(show: Record<string, unknown[]>, parameters: Record<string, unknown>): boolean | null {
  for (const [key, allowed] of Object.entries(show)) {
    const value = parameters[key];
    if (value === undefined) return null;
    if (typeof value === "string" && value.trim().startsWith("=")) return null; // worked out when the workflow runs
    if (!allowed.some((a) => a === value)) return false;
  }
  return true;
}

/** Which variant of a step type n8n should describe. */
export interface Variant {
  type: string;
  resource?: string;
  operation?: string;
  /** Some step types come in modes instead (a Switch by rules or by expression). */
  mode?: string;
  version?: string;
}

export const variantKey = (v: Variant) => `${v.type}|${v.resource ?? ""}|${v.operation ?? ""}|${v.mode ?? ""}|${v.version ?? ""}`;

/** The variant a built step is: its type, and its "resource" and "operation" settings when it has them. */
export function variantOfNode(node: { type: string; typeVersion?: number; parameters?: Record<string, unknown> }): Variant {
  const fixed = (v: unknown) => (typeof v === "string" && v.trim() && !v.trim().startsWith("=") ? v.trim() : undefined);
  return {
    type: node.type,
    resource: fixed(node.parameters?.resource),
    operation: fixed(node.parameters?.operation),
    mode: fixed(node.parameters?.mode),
    version: node.typeVersion === undefined ? undefined : String(node.typeVersion),
  };
}

/** Lena's plan writes a step's operation as "resource / operation" (or null). */
export function variantOfPlanStep(step: { nodeType: string; operation: string | null }): Variant {
  const parts = (step.operation ?? "").split("/").map((p) => p.trim()).filter(Boolean);
  return parts.length === 2 ? { type: step.nodeType, resource: parts[0], operation: parts[1] } : { type: step.nodeType };
}

/** True when n8n's answer really holds a definition of that step type (it answers with "# Errors" when it has none). */
export function hasDefinition(text: string, type: string): boolean {
  return text.includes(`## ${type} `) && /export (type|interface) \w*Params\b/.test(text);
}

/** The definition of one step type out of n8n's answer: from its "## <type>" heading to the end, without the "# Errors" part. */
export function cutDefinition(text: string, type: string): string {
  const from = text.indexOf(`## ${type} `);
  const to = text.indexOf("\n# Errors");
  return text.slice(Math.max(from, 0), to > from ? to : undefined).trim();
}
