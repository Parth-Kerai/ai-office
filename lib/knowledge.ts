import fs from "node:fs";
import path from "node:path";

export interface CatalogNode {
  type: string;
  displayName: string;
  typeVersion: number;
  isTrigger: boolean;
  description: string;
  operations?: Record<string, string[]>;
  hint?: string;
}

const knowledgeDir = () => path.join(/*turbopackIgnore: true*/ process.cwd(), "knowledge");

let cache: { mtime: number; nodes: CatalogNode[] } | null = null;

/** Node types Kai may use (knowledge/n8n-node-catalog.json). Re-read when the file changes. */
export function loadCatalog(): CatalogNode[] {
  const file = path.join(knowledgeDir(), "n8n-node-catalog.json");
  const mtime = fs.statSync(file).mtimeMs;
  if (!cache || cache.mtime !== mtime) {
    cache = { mtime, nodes: (JSON.parse(fs.readFileSync(file, "utf8")) as { nodes: CatalogNode[] }).nodes };
  }
  return cache.nodes;
}

export function catalogTypes(): Set<string> {
  return new Set(loadCatalog().map((n) => n.type));
}

/** Compact catalog listing for prompts: one line per node. */
export function catalogSummary(): string {
  return loadCatalog()
    .map((n) => {
      const ops = n.operations
        ? " | " + Object.entries(n.operations).map(([r, o]) => `${r}: ${o.join(", ")}`).join("; ")
        : "";
      return `- ${n.type} (typeVersion ${n.typeVersion})${n.isTrigger ? " [trigger]" : ""}: ${n.description}${ops}${n.hint ? ` Hint: ${n.hint}` : ""}`;
    })
    .join("\n");
}

/** One kind of step: its type, and its resource and operation when the type has them. */
export interface DocVariant {
  type: string;
  resource?: string;
  operation?: string;
  mode?: string;
}

const safeName = (s: string) => s.replace("@n8n/", "").replace(/[^\w.-]/g, "_");
/** Definitions the office fetched from the owner's n8n by itself (not in git): one file per kind of step. */
export const fetchedDocsDir = () => path.join(knowledgeDir(), "node-types", "fetched");
const fetchedFile = (v: DocVariant, dir: string) =>
  path.join(dir, `${safeName(v.type)}@${safeName(v.resource ?? "-")}.${safeName(v.operation ?? "-")}${v.mode ? `.${safeName(v.mode)}` : ""}.md`);

/** Keeps a definition n8n gave (MCP get_node_types) for Kai's and Rosa's next input. */
export function saveFetchedDoc(v: DocVariant, text: string, dir: string = fetchedDocsDir()): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fetchedFile(v, dir), `${text.trim()}\n`, "utf8");
}

export function readFetchedDoc(v: DocVariant, dir: string = fetchedDocsDir()): string | null {
  const file = fetchedFile(v, dir);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

/** Does the hand-kept file for a step type describe this kind of step? */
function coveredBy(doc: string, v: DocVariant): boolean {
  return !v.resource && !v.operation ? true : doc.includes(`resource=${v.resource ?? ""}, operation=${v.operation ?? ""}`);
}

/** True when Kai would have no exact definition for this kind of step: not in the hand-kept files, not fetched yet. */
export function lacksDoc(v: DocVariant, fetchedDir: string = fetchedDocsDir()): boolean {
  const file = path.join(knowledgeDir(), "node-types", `${safeName(v.type)}.md`);
  if (fs.existsSync(file) && coveredBy(fs.readFileSync(file, "utf8"), v)) return false;
  return readFetchedDoc(v, fetchedDir) === null;
}

/**
 * Exact parameter definitions for the given node types, where we have them:
 * the hand-kept file of a type, plus the definitions the office fetched for
 * the kinds of step in `variants` that the file does not describe.
 */
export function nodeTypeDocs(types: string[], variants: DocVariant[] = [], fetchedDir: string = fetchedDocsDir()): { docs: string; missing: string[] } {
  const dir = path.join(knowledgeDir(), "node-types");
  const parts: string[] = [];
  const missing: string[] = [];
  for (const t of [...new Set(types)]) {
    const file = path.join(dir, `${safeName(t)}.md`);
    const kept = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    const seen = new Set<string>();
    const fetched = variants
      .filter((v) => v.type === t && !(kept && coveredBy(kept, v)))
      .map((v) => readFetchedDoc(v, fetchedDir))
      .filter((d): d is string => d !== null && !seen.has(d) && !!seen.add(d));
    if (kept) parts.push(kept);
    if (fetched.length) parts.push(`# ${t}\n\nParameter definitions as reported by the owner's n8n (fetched by the office, MCP get_node_types). Use only parameter names that appear here.\n\n${fetched.map((d) => d.trim()).join("\n\n")}`);
    if (!kept && fetched.length === 0) missing.push(t);
  }
  return { docs: parts.join("\n\n---\n\n"), missing };
}
