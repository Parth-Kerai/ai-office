import { USE_AI_NODES, aiHttpCall } from "./ai-http";
import type { CatalogNode } from "./knowledge";
import { checkWorkflow, type Wf, type WfIssue } from "./workflow-checks";

/**
 * Rosa's deterministic validator: runs in code before her LLM review.
 * Pure: takes the workflows and the catalog, returns a named pass/fail report.
 */

export interface ValidationCheck {
  id: string;
  label: string;
  passed: boolean;
  /** Problems found (empty when passed). */
  details: string[];
}

export interface ValidationReport {
  ok: boolean;
  checks: ValidationCheck[];
}

const CHECKS: Array<{ id: string; label: string; codes: WfIssue["code"][] }> = [
  { id: "node_types", label: "Every node type is in the catalog (with a known version)", codes: ["unknown_node_type", "wrong_type_version"] },
  { id: "unique_names", label: "Node names are unique", codes: ["duplicate_node_name"] },
  { id: "connections", label: "Every connection points to an existing node", codes: ["bad_connection"] },
  { id: "trigger", label: "A trigger node exists", codes: ["no_trigger"] },
  { id: "secrets", label: "No secrets in node parameters", codes: ["possible_secret"] },
  { id: "expressions", label: "Expressions refer only to nodes that exist", codes: ["bad_expression_ref"] },
  { id: "connected", label: "No unconnected nodes", codes: ["orphan_node"] },
  { id: "sticky_notes", label: "Sticky notes explain the workflow", codes: ["no_sticky_note"] },
];

function isWorkflowShaped(v: unknown): v is Wf {
  const w = v as Partial<Wf> | null;
  return !!w && typeof w === "object" && typeof w.name === "string" && Array.isArray(w.nodes) && !!w.connections && typeof w.connections === "object";
}

/** Accepts a parsed object or raw JSON text (so "valid JSON" is a real check for files). */
export function validateWorkflows(
  input: { workflow: unknown; errorWorkflow?: unknown | null },
  catalog: CatalogNode[],
): ValidationReport {
  const parse = (v: unknown, label: string): { wf: Wf | null; problem: string | null } => {
    let value = v;
    if (typeof v === "string") {
      try {
        value = JSON.parse(v);
      } catch (err) {
        return { wf: null, problem: `${label} is not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
    if (!isWorkflowShaped(value)) return { wf: null, problem: `${label} is missing name, nodes or connections.` };
    return { wf: value, problem: null };
  };

  const main = parse(input.workflow, "workflow.json");
  const err = input.errorWorkflow == null ? { wf: null, problem: null } : parse(input.errorWorkflow, "error-workflow.json");
  const jsonProblems = [main.problem, err.problem].filter((p): p is string => !!p);
  const checks: ValidationCheck[] = [{ id: "valid_json", label: "Valid workflow JSON", passed: jsonProblems.length === 0, details: jsonProblems }];

  const issues: WfIssue[] = [];
  if (main.wf) issues.push(...checkWorkflow(main.wf, catalog, { requireStickyNote: true }));
  if (err.wf) {
    issues.push(...checkWorkflow(err.wf, catalog).map((i) => ({ ...i, message: `[error workflow] ${i.message}` })));
  }
  for (const c of CHECKS) {
    const found = issues.filter((i) => c.codes.includes(i.code)).map((i) => i.message);
    checks.push({ id: c.id, label: c.label, passed: main.wf !== null && found.length === 0, details: main.wf ? found : ["Not checked: the workflow JSON is invalid."] });
  }

  // The owner's rule: an AI model is called through n8n's built-in AI nodes, never a raw HTTP Request.
  if (main.wf) {
    const raw = [...main.wf.nodes.map((n) => ({ n, where: "" })), ...(err.wf?.nodes ?? []).map((n) => ({ n, where: "[error workflow] " }))]
      .map(({ n, where }) => ({ n, where, service: aiHttpCall(n) }))
      .filter((x) => x.service);
    checks.push({
      id: "ai_nodes", label: "AI steps use n8n's built-in AI nodes, not an HTTP Request", passed: raw.length === 0,
      details: raw.map((x) => `${x.where}Node "${x.n.name}" calls an AI model (${x.service}) with an HTTP Request. ${USE_AI_NODES} Keep the node's name for the AI step, and make the steps after it read the answer from that step's output.`),
    });
  }

  if (err.wf) {
    const startsRight = err.wf.nodes.some((n) => n.type === "n8n-nodes-base.errorTrigger");
    checks.push({
      id: "error_trigger", label: "The error workflow starts with an Error Trigger", passed: startsRight,
      details: startsRight ? [] : ["error-workflow.json has no Error Trigger node."],
    });
  }
  if (main.wf) {
    const handlesErrors =
      err.wf !== null ||
      main.wf.nodes.some((n) => typeof n.onError === "string" && n.onError !== "stopWorkflow") ||
      main.wf.nodes.some((n) => n.continueOnFail === true);
    checks.push({
      id: "error_handling", label: "Error handling is present", passed: handlesErrors,
      details: handlesErrors ? [] : ["No error workflow, and no node continues on error with a notification."],
    });
  }

  return { ok: checks.every((c) => c.passed), checks };
}

export function renderValidationMd(r: ValidationReport): string {
  return [
    "## Automatic checks (run in code)",
    "",
    `**${r.ok ? "All checks passed." : "Some checks FAILED."}**`,
    "",
    ...r.checks.flatMap((c) => [`- ${c.passed ? "✅" : "❌"} ${c.label}`, ...c.details.map((d) => `  - ${d}`)]),
    "",
  ].join("\n");
}
