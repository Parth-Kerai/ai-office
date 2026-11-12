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

/** Exact parameter definitions for the given node types, where we have them. */
export function nodeTypeDocs(types: string[]): { docs: string; missing: string[] } {
  const dir = path.join(knowledgeDir(), "node-types");
  const parts: string[] = [];
  const missing: string[] = [];
  for (const t of [...new Set(types)]) {
    const file = path.join(dir, `${t.replace("@n8n/", "").replace(/[^\w.-]/g, "_")}.md`);
    if (fs.existsSync(file)) parts.push(fs.readFileSync(file, "utf8"));
    else missing.push(t);
  }
  return { docs: parts.join("\n\n---\n\n"), missing };
}
