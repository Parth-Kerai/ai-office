import type { CatalogNode } from "./knowledge";

/**
 * Deterministic checks on an n8n workflow JSON. Pure (no I/O): the catalog is
 * passed in. Phase 3 uses these to validate Kai's output; Phase 4 extends
 * this file into Rosa's full validator.
 */

export interface WfNode {
  id?: string;
  name: string;
  type: string;
  typeVersion: number;
  position?: [number, number];
  parameters?: Record<string, unknown>;
  credentials?: Record<string, unknown>;
  [k: string]: unknown;
}
export interface Wf {
  name: string;
  nodes: WfNode[];
  connections: Record<string, Record<string, Array<Array<{ node: string; type: string; index: number }>>>>;
  settings?: Record<string, unknown>;
}

export interface WfIssue {
  code:
    | "unknown_node_type"
    | "wrong_type_version"
    | "duplicate_node_name"
    | "bad_connection"
    | "no_trigger"
    | "possible_secret"
    | "no_sticky_note";
  node?: string;
  message: string;
}

/** Values that look like real secrets (not expressions or placeholders). */
const SECRET_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{10,}/,
  /sk-[A-Za-z0-9]{20,}/,
  /xox[abprs]-[A-Za-z0-9-]{10,}/,
  /AIza[0-9A-Za-z_-]{30,}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/,
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/, // Telegram bot token
  /Bearer\s+[A-Za-z0-9._-]{20,}/,
];
const SECRET_KEY = /(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key)$/i;

function scanSecrets(value: unknown, path: string, hits: string[]): void {
  if (typeof value === "string") {
    if (SECRET_PATTERNS.some((p) => p.test(value))) hits.push(path);
    return;
  }
  if (Array.isArray(value)) return value.forEach((v, i) => scanSecrets(v, `${path}[${i}]`, hits));
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      const p = path ? `${path}.${k}` : k;
      // A literal (non-expression, non-empty) value under a secret-looking key.
      if (SECRET_KEY.test(k) && typeof v === "string" && v.length >= 8 && !v.trim().startsWith("=") && !/REPLACE|PLACEHOLDER|YOUR_|<.+>/i.test(v)) {
        hits.push(p);
      } else scanSecrets(v, p, hits);
    }
  }
}

export function checkWorkflow(wf: Wf, catalog: CatalogNode[], opts: { requireStickyNote?: boolean } = {}): WfIssue[] {
  const issues: WfIssue[] = [];
  const byType = new Map(catalog.map((n) => [n.type, n]));
  const names = new Set<string>();

  for (const n of wf.nodes) {
    const entry = byType.get(n.type);
    if (!entry) {
      issues.push({ code: "unknown_node_type", node: n.name, message: `Node "${n.name}" uses type "${n.type}", which is not in the node catalog.` });
    } else if (n.typeVersion > entry.typeVersion) {
      issues.push({
        code: "wrong_type_version", node: n.name,
        message: `Node "${n.name}" uses typeVersion ${n.typeVersion}, but the newest known version of ${n.type} is ${entry.typeVersion}.`,
      });
    }
    if (names.has(n.name)) issues.push({ code: "duplicate_node_name", node: n.name, message: `Two nodes are named "${n.name}". Node names must be unique.` });
    names.add(n.name);

    const hits: string[] = [];
    scanSecrets(n.parameters ?? {}, "parameters", hits);
    for (const h of hits) issues.push({ code: "possible_secret", node: n.name, message: `Node "${n.name}" may contain a hardcoded secret at ${h}. Use a credential or an expression.` });
  }

  for (const [from, outputs] of Object.entries(wf.connections ?? {})) {
    if (!names.has(from)) issues.push({ code: "bad_connection", node: from, message: `Connections start from "${from}", but no node has that name.` });
    for (const branches of Object.values(outputs ?? {})) {
      for (const branch of branches ?? []) {
        for (const link of branch ?? []) {
          if (!names.has(link.node)) {
            issues.push({ code: "bad_connection", node: from, message: `Connection from "${from}" points to "${link.node}", which does not exist.` });
          }
        }
      }
    }
  }

  if (!wf.nodes.some((n) => byType.get(n.type)?.isTrigger)) {
    issues.push({ code: "no_trigger", message: "The workflow has no trigger node." });
  }
  if (opts.requireStickyNote && !wf.nodes.some((n) => n.type === "n8n-nodes-base.stickyNote")) {
    issues.push({ code: "no_sticky_note", message: "Add sticky notes explaining each section of the workflow." });
  }
  return issues;
}
