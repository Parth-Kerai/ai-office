import fs from "node:fs";
import path from "node:path";
import type { CatalogNode } from "./knowledge";
import type { N8nWorkflow } from "./n8n-client";
import { scanSecrets } from "./workflow-checks";

/**
 * "Import my example": a real workflow from the owner's n8n is saved into
 * /knowledge/examples and its node types are added to the node catalog, so
 * Kai can use them and copy their parameter style.
 *
 * Examples can hold client data, so the files are gitignored. Credentials are
 * reduced to their type names and anything that looks like a secret is
 * replaced before the file is written.
 */

const knowledgeDir = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "knowledge");
const examplesDir = () => path.join(knowledgeDir(), "examples");
const catalogFile = () => path.join(knowledgeDir(), "n8n-node-catalog.json");

export interface ExampleNode {
  name: string;
  type: string;
  typeVersion: number;
  parameters: Record<string, unknown>;
  credentialTypes?: string[];
  [k: string]: unknown;
}
export interface ExampleFile {
  source: { workflowId: string; name: string; importedAt: string };
  name: string;
  nodes: ExampleNode[];
  connections: Record<string, unknown>;
  redacted: string[];
}

/** Sets a value at a dotted/bracketed path produced by scanSecrets. */
function redactAt(root: unknown, p: string): void {
  const keys = p.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let cur = root as Record<string, unknown>;
  for (let i = 0; i < keys.length - 1; i++) {
    cur = cur?.[keys[i]] as Record<string, unknown>;
    if (cur == null || typeof cur !== "object") return;
  }
  if (cur && typeof cur === "object") cur[keys[keys.length - 1]] = "REDACTED";
}

const KEEP_FLAGS = ["disabled", "onError", "retryOnFail", "maxTries", "waitBetweenTries", "alwaysOutputData", "executeOnce", "continueOnFail"] as const;

/** Strips ids, credentials and secrets from a workflow fetched from n8n. Pure. */
export function sanitizeExample(wf: N8nWorkflow, importedAt: string): ExampleFile {
  const redacted: string[] = [];
  const nodes: ExampleNode[] = (wf.nodes ?? []).map((raw) => {
    const n = raw as Record<string, unknown>;
    const parameters = structuredClone((n.parameters as Record<string, unknown>) ?? {});
    const hits: string[] = [];
    scanSecrets(parameters, "", hits);
    for (const h of hits) {
      redactAt(parameters, h);
      redacted.push(`${String(n.name)}: ${h}`);
    }
    const node: ExampleNode = {
      name: String(n.name), type: String(n.type), typeVersion: Number(n.typeVersion),
      position: n.position, parameters,
    };
    const creds = Object.keys((n.credentials as Record<string, unknown>) ?? {});
    if (creds.length) node.credentialTypes = creds;
    for (const k of KEEP_FLAGS) if (n[k] !== undefined) node[k] = n[k];
    return node;
  });
  return { source: { workflowId: wf.id, name: wf.name, importedAt }, name: wf.name, nodes, connections: wf.connections ?? {}, redacted };
}

function prettyName(type: string): string {
  const tail = type.split(".").pop() ?? type;
  return tail.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

/** Adds node types seen in the example to the catalog. Returns the types that were new. Pure. */
export function mergeIntoCatalog(catalog: CatalogNode[], example: ExampleFile): { catalog: CatalogNode[]; added: string[]; bumped: string[] } {
  const byType = new Map(catalog.map((n) => [n.type, { ...n }]));
  const added: string[] = [];
  const bumped: string[] = [];
  for (const n of example.nodes) {
    if (!n.type || !Number.isFinite(n.typeVersion)) continue;
    const have = byType.get(n.type);
    if (!have) {
      byType.set(n.type, {
        type: n.type, displayName: prettyName(n.type), typeVersion: n.typeVersion,
        isTrigger: /trigger$/i.test(n.type) || n.type === "n8n-nodes-base.webhook",
        description: `Seen in the owner's workflow "${example.name}" (imported example). No parameter definitions on file.`,
        ...({ source: "example" } as object),
      });
      added.push(n.type);
    } else if (n.typeVersion > have.typeVersion) {
      have.typeVersion = n.typeVersion; // a real workflow proves this version exists
      byType.set(n.type, have);
      bumped.push(n.type);
    }
  }
  return { catalog: [...byType.values()], added: [...new Set(added)], bumped: [...new Set(bumped)] };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "workflow";

/** Saves the example and updates the catalog file. */
export function saveExample(wf: N8nWorkflow): { file: string; nodeCount: number; added: string[]; bumped: string[]; redacted: number } {
  const example = sanitizeExample(wf, new Date().toISOString());
  fs.mkdirSync(examplesDir(), { recursive: true });
  const file = `${slug(wf.name)}-${String(wf.id).replace(/[^\w-]/g, "")}.json`;
  fs.writeFileSync(path.join(examplesDir(), file), JSON.stringify(example, null, 2) + "\n", "utf8");

  const raw = JSON.parse(fs.readFileSync(catalogFile(), "utf8")) as { nodes: CatalogNode[]; [k: string]: unknown };
  const merged = mergeIntoCatalog(raw.nodes, example);
  if (merged.added.length || merged.bumped.length) {
    fs.writeFileSync(catalogFile(), JSON.stringify({ ...raw, nodes: merged.catalog }, null, 2) + "\n", "utf8");
  }
  return { file, nodeCount: example.nodes.length, added: merged.added, bumped: merged.bumped, redacted: example.redacted.length };
}

export function listExamples(): Array<{ file: string; name: string; nodeCount: number; importedAt: string; workflowId: string }> {
  if (!fs.existsSync(examplesDir())) return [];
  return fs
    .readdirSync(examplesDir())
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      try {
        const e = JSON.parse(fs.readFileSync(path.join(examplesDir(), f), "utf8")) as ExampleFile;
        return [{ file: f, name: e.name, nodeCount: e.nodes.length, importedAt: e.source.importedAt, workflowId: e.source.workflowId }];
      } catch {
        return [];
      }
    });
}

/**
 * Real nodes of the given types from the imported examples, for Kai's input:
 * at most `perType` per type and `maxChars` in total.
 */
export function exampleNodesFor(types: string[], perType = 2, maxChars = 14_000): string {
  if (!fs.existsSync(examplesDir())) return "";
  const want = new Set(types);
  const count = new Map<string, number>();
  const out: string[] = [];
  let size = 0;
  for (const f of fs.readdirSync(examplesDir()).filter((x) => x.endsWith(".json")).sort()) {
    let e: ExampleFile;
    try {
      e = JSON.parse(fs.readFileSync(path.join(examplesDir(), f), "utf8")) as ExampleFile;
    } catch {
      continue;
    }
    for (const n of e.nodes) {
      if (!want.has(n.type) || n.type === "n8n-nodes-base.stickyNote" || (count.get(n.type) ?? 0) >= perType) continue;
      const { position: _p, ...rest } = n;
      const text = `From "${e.name}":\n\`\`\`json\n${JSON.stringify(rest, null, 1)}\n\`\`\``;
      if (size + text.length > maxChars) continue;
      out.push(text);
      size += text.length;
      count.set(n.type, (count.get(n.type) ?? 0) + 1);
    }
  }
  return out.join("\n\n");
}
