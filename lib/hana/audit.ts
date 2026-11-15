import { USE_AI_NODES, aiHttpCall } from "../ai-http";
import type { N8nCredential, N8nWorkflow } from "../n8n-client";
import { unsafeNodes } from "../test-run";
import { attachedTo, serviceName, workflowRole } from "./builds";
import { isTestCopy, isWatched, type DetectedIssue, type Scope, type Severity } from "./detect";

/**
 * Hana's rules that read a workflow's SETUP, before any run goes wrong:
 * switched-off steps on the path, missing or deleted saved logins,
 * placeholders that were never filled in, webhook and schedule mistakes, and
 * a published workflow with nobody to tell when it fails.
 *
 * Pure: workflows in, problems out. No network, no database, no AI.
 * Nothing is written for one app: the rules read what every n8n step has in
 * common (its type, its parameters, its logins, its connections).
 */

type Node = {
  name?: unknown; type?: unknown; disabled?: unknown; parameters?: Record<string, unknown>;
  credentials?: Record<string, { id?: unknown; name?: unknown }>;
};
type Targets = Array<Array<{ node?: string }> | null> | undefined;

const STICKY = "n8n-nodes-base.stickyNote";
const WEBHOOK = "n8n-nodes-base.webhook";
const SCHEDULE = "n8n-nodes-base.scheduleTrigger";
const ERROR_TRIGGER = "n8n-nodes-base.errorTrigger";
const HTTP = "n8n-nodes-base.httpRequest";

const isTrigger = (type: string) => /trigger$/i.test(type) || type === WEBHOOK;
const live = (wf: N8nWorkflow) => wf.activeVersionId != null || wf.active === true;
const nodesOf = (wf: Pick<N8nWorkflow, "nodes">) => (wf.nodes ?? []) as Node[];
const nameOf = (n: Node) => String(n.name ?? "");
const typeOf = (n: Node) => String(n.type ?? "");
const hasLogin = (n: Node) => Object.keys(n.credentials ?? {}).length > 0;
const quote = (names: string[]) => names.slice(0, 4).map((n) => `"${n}"`).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "");

export interface AuditInput {
  workflows: N8nWorkflow[];
  now: Date;
  /** The saved logins in n8n (id, name, type). Null when the list could not be read: "deleted login" is then not checked. */
  credentials?: N8nCredential[] | null;
  /** The address of the owner's n8n, to recognise calls to its own webhooks. */
  baseUrl?: string;
  /** The owner's own email: an email step that writes to it is safe to run in a test copy. */
  ownerEmail?: string;
  /** Workflows to leave alone (Hana's own test copies of a fix). */
  skipIds?: Set<string>;
}

/** Steps data can reach from a switched-on trigger, following the main connections (a switched-off step passes data on). */
function onThePath(wf: N8nWorkflow): Set<string> {
  const conns = (wf.connections ?? {}) as Record<string, { main?: Targets }>;
  const seen = new Set<string>();
  const queue = nodesOf(wf).filter((n) => n.disabled !== true && isTrigger(typeOf(n))).map(nameOf);
  for (const name of queue) seen.add(name);
  while (queue.length) {
    const from = queue.pop()!;
    for (const branch of conns[from]?.main ?? []) {
      for (const t of branch ?? []) {
        if (t?.node && !seen.has(t.node)) {
          seen.add(t.node);
          queue.push(t.node);
        }
      }
    }
  }
  return seen;
}

/** Would the office's test rules refuse to run this step in a [TEST] copy? Then it was switched off on purpose. */
export function offOnPurposeInTest(node: Node, ownerEmail?: string): boolean {
  const name = nameOf(node);
  try {
    return unsafeNodes({ name: "[TEST] check", nodes: [{ ...node, disabled: false }], connections: {} }, ownerEmail || "nobody@invalid.invalid").some((m) => m.startsWith(`"${name}"`));
  } catch {
    return false;
  }
}

// ---------- saved logins ----------

/** "oAuth2", "headerAuth", "genericCredentialType"... or "" when the step uses no login. */
const authChoice = (n: Node) => {
  const a = n.parameters?.authentication;
  return typeof a === "string" && !/^none$/i.test(a.trim()) ? a.trim() : "";
};

/**
 * Which kinds of step use a saved login in THIS n8n, learned from the
 * workflows themselves: if any step of a type has a login attached, steps of
 * that type (with the same sign-in choice) need one.
 */
function typesThatUseLogins(workflows: N8nWorkflow[]): Set<string> {
  const seen = new Set<string>();
  for (const wf of workflows) for (const n of nodesOf(wf)) if (hasLogin(n)) seen.add(`${typeOf(n)}|${authChoice(n)}`);
  return seen;
}

/** The step needs a saved login and has none. */
export function lacksLogin(n: Node, learned: Set<string>): boolean {
  if (hasLogin(n) || typeOf(n) === STICKY) return false;
  if (authChoice(n)) return true; // the step itself says how it signs in
  // An HTTP Request or Webhook with no sign-in chosen really needs none.
  if (typeOf(n) === HTTP || typeOf(n) === WEBHOOK) return false;
  return learned.has(`${typeOf(n)}|`);
}

// ---------- placeholders ----------

const REPLACE_ME = /REPLACE[_ ]?(WITH|ME|THIS)[\w-]*/i;
/** Written in capitals on purpose: "your_name" in a formula is a field, "YOUR_API_KEY" is a placeholder. */
const SHOUTED = /\bYOUR[_-][A-Z0-9][A-Z0-9_-]+\b|\bCHANGE[_ ]?ME\b|\bPLACEHOLDER\b|\bINSERT[_ ][A-Z0-9_ ]*HERE\b|\bXXX+\b/;
const HINTED = /<\s*(your|insert|enter|add|put)\b[^<>]*>|\b(your|my)[-_](api[-_]?key|token|secret|sheet[-_]?id|database[-_]?id|channel[-_]?id|webhook[-_]?url|domain|email)\b|^(https?:\/\/)?([\w.+-]+@)?(www\.)?example\.(com|org|net)(\/|$)/i;
/** IDs copied from documentation or typed as a stand-in. */
const EXAMPLE_ID = /^(1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms|123456789|1234567890|abc123|C0123456789|[0x]{8,})$/;

function placeholderOf(v: string): string | null {
  const text = v.trim();
  const m = REPLACE_ME.exec(text);
  if (m) return m[0];
  if (text.startsWith("=") || text.length > 160) return null; // a formula or a long text: not a stand-in value
  if (EXAMPLE_ID.test(text)) return text;
  return SHOUTED.exec(text)?.[0] ?? HINTED.exec(text)?.[0] ?? null;
}

/** Is this text a stand-in for a real value ("REPLACE_WITH_SHEET_ID", "YOUR_API_KEY", an ID copied from documentation)? Returns the stand-in, or null. */
export function standInValue(text: string): string | null {
  return placeholderOf(text);
}

/**
 * Fields of a step that still hold a stand-in value, or a chooser that was
 * left empty: where the field is, and what was found there ("nothing chosen"
 * or "empty" when there is no value at all).
 */
export function placeholderFields(node: Node): Array<{ path: string; found: string; empty: boolean }> {
  const hits = new Map<string, { path: string; found: string; empty: boolean }>();
  const walk = (v: unknown, path: string, depth: number) => {
    if (depth > 8) return;
    if (typeof v === "string") {
      const found = placeholderOf(v);
      if (found) hits.set(path, { path, found: found.slice(0, 60), empty: false });
    } else if (Array.isArray(v)) {
      v.slice(0, 50).forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1));
    } else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (o.__rl === true) {
        // n8n's chooser for a sheet, a channel, a database, a record...
        const named = typeof o.cachedResultName === "string" ? placeholderOf(o.cachedResultName) : null;
        if (named) hits.set(path, { path, found: named.slice(0, 60), empty: false });
        else if (o.value === "" || o.value == null) hits.set(path, { path, found: "nothing chosen", empty: true });
        else if (typeof o.value === "string") walk(o.value, path, depth + 1);
        return;
      }
      for (const [k, x] of Object.entries(o).slice(0, 80)) walk(x, path ? `${path}.${k}` : k, depth + 1);
    }
  };
  walk(node.parameters ?? {}, "", 0);
  if (typeOf(node) === HTTP && String(node.parameters?.url ?? "").trim() === "") hits.set("url", { path: "url", found: "empty", empty: true });
  return [...hits.values()];
}

/** The same fields as text for a card: `databaseId ("REPLACE_WITH_ID")`, `sheetName (nothing chosen)`. */
export function placeholdersIn(node: Node): string[] {
  return placeholderFields(node).map((f) => (f.empty ? `${f.path} (${f.found})` : `${f.path} ("${f.found}")`));
}

// ---------- schedules ----------

function scheduleProblems(n: Node): Array<{ bad: boolean; text: string }> {
  const out: Array<{ bad: boolean; text: string }> = [];
  const rules = ((n.parameters as { rule?: { interval?: Array<Record<string, unknown>> } } | undefined)?.rule?.interval ?? []) as Array<Record<string, unknown>>;
  if (rules.length === 0) return [{ bad: true, text: "it has no rule, so it never starts the workflow" }];
  for (const r of rules) {
    const field = String(r.field ?? "days");
    if (field === "cronExpression") {
      const expr = String(r.expression ?? "").trim().replace(/^=/, "");
      const parts = expr.split(/\s+/).filter(Boolean);
      if (expr.includes("{{")) continue; // worked out when it runs
      if ((parts.length !== 5 && parts.length !== 6) || parts.some((p) => !/^[\w*/,\-?#]+$/.test(p))) {
        out.push({ bad: true, text: `its rule "${expr || "(empty)"}" is not a valid schedule (a cron rule has 5 or 6 parts, for example "0 9 * * 1-5")` });
      } else if (parts.length === 6 && /^(\*|\*\/\d+)$/.test(parts[0])) {
        out.push({ bad: false, text: `its rule "${expr}" runs every few seconds` });
      } else if (parts.slice(-5).every((p, i) => (i === 0 ? /^(\*|\*\/1)$/.test(p) : p === "*"))) {
        out.push({ bad: false, text: `its rule "${expr}" runs every minute (1,440 times a day)` });
      }
      continue;
    }
    const raw = r[`${field}Interval`];
    const every = raw === undefined ? 1 : Number(raw);
    if (!Number.isFinite(every) || every <= 0) out.push({ bad: true, text: `"every ${String(raw)} ${field}" is not a valid interval` });
    else if (field === "seconds") out.push({ bad: false, text: `it runs every ${every} second${every === 1 ? "" : "s"}` });
    else if (field === "minutes" && every === 1) out.push({ bad: false, text: "it runs every minute (1,440 times a day)" });
  }
  return out;
}

// ---------- the audit ----------

export function auditWorkflows({ workflows, now, credentials = null, baseUrl, ownerEmail, skipIds }: AuditInput): DetectedIssue[] {
  const out: DetectedIssue[] = [];
  const at = now.toISOString();
  const watched = workflows.filter((w) => isWatched(w) && !skipIds?.has(w.id));
  const learned = typesThatUseLogins(watched);
  const knownLogins = credentials && credentials.length ? new Set(credentials.map((c) => String(c.id))) : null;

  // Every webhook address in this n8n: "POST leads" -> the workflows that listen on it.
  const cleanPath = (p: unknown) => String(p ?? "").trim().replace(/^\/+|\/+$/g, "");
  const listeners = new Map<string, Array<{ wf: N8nWorkflow; node: string; method: string }>>();
  for (const wf of watched) {
    for (const n of nodesOf(wf)) {
      if (typeOf(n) !== WEBHOOK || n.disabled === true) continue;
      const path = cleanPath(n.parameters?.path);
      if (path) listeners.set(path, [...(listeners.get(path) ?? []), { wf, node: nameOf(n), method: String(n.parameters?.httpMethod ?? "GET").toUpperCase() }]);
    }
  }
  const ownHost = baseUrl ? baseUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "") : null;

  for (const wf of watched) {
    const copy = isTestCopy(wf);
    const published = live(wf);
    const scope: Scope = published && !copy ? "live" : "test";
    const warn: Severity = published ? "amber" : "blue";
    const role = workflowRole(wf);
    const reach = onThePath(wf);
    const nodes = nodesOf(wf).filter((n) => typeOf(n) !== STICKY);
    const push = (i: Pick<DetectedIssue, "fingerprint" | "kind" | "severity" | "category" | "message"> & Partial<DetectedIssue>) =>
      out.push({ workflowId: wf.id, workflowName: wf.name, node: null, nodeType: null, errorRaw: null, executionId: null, at, scope, ...i, context: { role, ...(i.context ?? {}) } });

    // ---- switched-off steps ----
    const triggers = nodes.filter((n) => isTrigger(typeOf(n)));
    if (published && triggers.length > 0 && triggers.every((n) => n.disabled === true)) {
      push({
        fingerprint: `${wf.id}|disabled_step|triggers`, kind: "disabled_step", severity: "amber", category: "disabled_step",
        node: nameOf(triggers[0]), nodeType: typeOf(triggers[0]),
        message: `This workflow is switched on, but ${triggers.length === 1 ? `its trigger "${nameOf(triggers[0])}" is` : "all of its triggers are"} switched off (deactivated). Nothing can start it.`,
      });
    }
    for (const n of nodes) {
      if (n.disabled !== true || isTrigger(typeOf(n))) continue;
      const name = nameOf(n);
      const part = attachedTo(wf, name);
      if (!reach.has(name) && !(part && reach.has(part.agent))) continue; // not connected to anything that runs
      const onPurpose = copy && offOnPurposeInTest(n, ownerEmail);
      const noLogin = lacksLogin(n, learned);
      const app = serviceName(n);
      push({
        fingerprint: `${wf.id}|disabled_step|${name}`, kind: "disabled_step", category: "disabled_step", severity: onPurpose ? "blue" : warn,
        node: name, nodeType: typeOf(n),
        message:
          `The step "${name}" is switched off (deactivated) but sits on the path the data takes${part ? `: it is the ${part.part} of the AI step "${part.agent}"` : ""}. ` +
          "A switched-off step does nothing and passes its input straight on, so the steps after it don't get what they expect." +
          (onPurpose ? " The office switches steps like this off in a [TEST] copy on purpose, so a test can never message real people or change another system. That also means a run of this copy cannot get past this step's job." : "") +
          (noLogin ? ` It also has no saved login (credential)${app ? ` for ${app}` : ""}, so switching it on is not enough.` : ""),
        context: { role, ...(part ? { ai: { agent: part.agent, part: part.part } } : {}), ...(onPurpose ? { offOnPurpose: true } : {}), ...(noLogin ? { noLogin: true } : {}), ...(app ? { service: app } : {}) },
      });
    }

    // Logins and placeholders are gathered per workflow: one card each, however many steps are affected.
    const noLogin: Node[] = [];
    const goneLogin: Array<{ n: Node; logins: Array<{ type: string; name: string }> }> = [];
    const unfilled: Array<{ n: Node; fields: string[] }> = [];

    for (const n of nodes) {
      if (n.disabled === true) continue;
      const name = nameOf(n);
      const type = typeOf(n);

      // ---- saved logins: none attached, or one that no longer exists ----
      if (lacksLogin(n, learned)) noLogin.push(n);
      else if (knownLogins) {
        const gone = Object.entries(n.credentials ?? {}).filter(([, c]) => c?.id != null && !knownLogins.has(String(c.id)));
        if (gone.length) goneLogin.push({ n, logins: gone.map(([t, c]) => ({ type: t, name: String(c?.name ?? t) })) });
      }

      // ---- placeholders and empty choosers ----
      const fields = placeholdersIn(n);
      if (fields.length) unfilled.push({ n, fields });

      // ---- webhooks ----
      if (type === WEBHOOK) {
        const path = cleanPath(n.parameters?.path);
        if (n.parameters?.path !== undefined && !path) {
          push({ fingerprint: `${wf.id}|webhook|${name}|no_path`, kind: "webhook", category: "webhook", severity: warn, node: name, nodeType: type, message: `The webhook "${name}" has no path, so it has no address anyone can call.` });
        } else if (published && path) {
          const method = String(n.parameters?.httpMethod ?? "GET").toUpperCase();
          const same = (listeners.get(path) ?? []).filter((l) => l.method === method && live(l.wf) && !(l.wf.id === wf.id && l.node === name));
          if (same.length) {
            push({
              fingerprint: `${wf.id}|webhook|${name}|clash`, kind: "webhook", category: "webhook", severity: "amber", node: name, nodeType: type,
              message: `The webhook "${name}" uses the same address (${method} /${path}) as ${quote(same.map((l) => l.wf.name))}. Only one of them can receive the calls. Give each webhook its own path.`,
            });
          }
          if (!authChoice(n)) {
            push({
              fingerprint: `${wf.id}|webhook|${name}|open`, kind: "webhook", category: "webhook", severity: "blue", node: name, nodeType: type,
              message: `The webhook "${name}" has no secret: anyone who knows its address can start this workflow. Unless the address is meant to be public, set Authentication to Header Auth on the Webhook step and send that secret header from the caller.`,
            });
          }
        }
      }
      // A step that calls a webhook address: a test address, or one nothing listens on.
      const called = new Set<string>();
      const scan = (v: unknown, depth: number) => {
        if (depth > 8) return;
        if (typeof v === "string") {
          if (v.includes("/webhook")) called.add(v);
        } else if (Array.isArray(v)) v.slice(0, 50).forEach((x) => scan(x, depth + 1));
        else if (v && typeof v === "object") Object.values(v).slice(0, 80).forEach((x) => scan(x, depth + 1));
      };
      if (type !== WEBHOOK) scan(n.parameters ?? {}, 0);
      for (const url of called) {
        if (/\/webhook-test\//.test(url)) {
          push({
            fingerprint: `${wf.id}|webhook|${name}|test_url`, kind: "webhook", category: "webhook", severity: warn, node: name, nodeType: type,
            message: `The step "${name}" calls a test address (it contains /webhook-test/). A test address only answers while that workflow is open in the editor and "Execute workflow" was clicked. For real use, call the production address (/webhook/...) of a workflow that is switched on.`,
          });
          continue;
        }
        const own = ownHost ? new RegExp(`${ownHost.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/webhook/([^?#\\s"']+)`, "i").exec(url) : null;
        if (!own || own[1].includes("{{")) continue;
        const path = cleanPath(own[1]);
        const exact = listeners.get(path) ?? [];
        // A path with a variable part (":id") is matched on its fixed start.
        const loose = exact.length ? exact : [...listeners.entries()].filter(([p]) => p.includes(":") && path.startsWith(p.slice(0, p.indexOf(":")))).flatMap(([, l]) => l);
        if (loose.length === 0) {
          push({
            fingerprint: `${wf.id}|webhook|${name}|no_listener`, kind: "webhook", category: "webhook", severity: warn, node: name, nodeType: type,
            message: `The step "${name}" calls the webhook address /webhook/${path}, but no workflow in your n8n has a webhook with that path. The path is probably mistyped, or the workflow was deleted.`,
          });
        } else if (!loose.some((l) => live(l.wf))) {
          push({
            fingerprint: `${wf.id}|webhook|${name}|listener_off`, kind: "webhook", category: "webhook", severity: warn, node: name, nodeType: type,
            message: `The step "${name}" calls the webhook of ${quote([...new Set(loose.map((l) => l.wf.name))])}, which is not switched on. A production webhook address only answers while its workflow is switched on.`,
          });
        }
      }

      // ---- schedules that look wrong ----
      if (type === SCHEDULE) {
        const found = scheduleProblems(n);
        const bad = found.filter((f) => f.bad);
        const often = found.filter((f) => !f.bad);
        if (bad.length) {
          push({ fingerprint: `${wf.id}|schedule|${name}|invalid`, kind: "schedule", category: "setup", severity: warn, node: name, nodeType: type, message: `The schedule "${name}" looks wrong: ${bad.map((b) => b.text).join("; ")}.` });
        } else if (often.length && published) {
          push({
            fingerprint: `${wf.id}|schedule|${name}|often`, kind: "schedule", category: "setup", severity: "blue", node: name, nodeType: type,
            message: `The schedule "${name}" starts this workflow very often: ${often.map((b) => b.text).join("; ")}. That is fine if you meant it; otherwise it uses up runs and the limits of the apps it calls.`,
          });
        }
      }
    }

    const steps = (list: Node[]) => ({ node: nameOf(list[0]), nodeType: typeOf(list[0]), count: list.length, steps: list.map(nameOf), service: list.length === 1 ? serviceName(list[0]) : null });
    if (noLogin.length) {
      const s = steps(noLogin);
      push({
        fingerprint: `${wf.id}|credential|none`, kind: "credential", category: "credentials", severity: warn, node: s.node, nodeType: s.nodeType, count: s.count,
        message:
          (s.count === 1
            ? `The step "${s.node}" needs a saved login (credential)${s.service ? ` for ${s.service}` : ""}, but none is attached. It will fail as soon as it runs. Open the step in n8n and choose a saved login.`
            : `${s.count} steps need a saved login (credential) but have none attached: ${quote(s.steps)}. They will fail as soon as they run. Open each step in n8n and choose a saved login.`) +
          (copy ? " (In a [TEST] copy the office attaches only the test logins it knows; any other login is chosen by hand.)" : !published ? " (A workflow the office pushes to n8n arrives without logins on purpose: you choose them once in n8n.)" : ""),
        context: { role, noLogin: true, steps: s.steps, ...(s.service ? { service: s.service } : {}) },
      });
    }
    if (goneLogin.length) {
      const s = steps(goneLogin.map((g) => g.n));
      const logins = goneLogin.flatMap((g) => g.logins);
      push({
        fingerprint: `${wf.id}|credential|gone`, kind: "credential", category: "credentials", severity: warn, node: s.node, nodeType: s.nodeType, count: s.count,
        message: `${s.count === 1 ? `The step "${s.node}" points` : `${s.count} steps (${quote(s.steps)}) point`} at the saved login ${quote([...new Set(logins.map((l) => l.name))])}, which is not in your n8n's list of saved logins. It was probably deleted (or belongs to another user). ${s.count === 1 ? "The step" : "These steps"} will fail until a login is chosen again.`,
        context: { role, credentials: logins, steps: s.steps, ...(s.service ? { service: s.service } : {}) },
      });
    }
    if (unfilled.length) {
      const s = steps(unfilled.map((u) => u.n));
      const [first] = unfilled;
      push({
        fingerprint: `${wf.id}|placeholder`, kind: "placeholder", category: "placeholder", severity: warn, node: s.node, nodeType: s.nodeType, count: s.count,
        message:
          s.count === 1
            ? `The step "${s.node}" still has values that were never filled in: ${first.fields.slice(0, 5).join(", ")}${first.fields.length > 5 ? ` and ${first.fields.length - 5} more` : ""}. It can't work until the real values are chosen.`
            : `${s.count} steps still have values that were never filled in: ${unfilled.slice(0, 6).map((u) => `"${nameOf(u.n)}" (${u.fields.slice(0, 2).join(", ")}${u.fields.length > 2 ? ", ..." : ""})`).join("; ")}${unfilled.length > 6 ? `; and ${unfilled.length - 6} more` : ""}. They can't work until the real values are chosen.`,
        context: { role, steps: s.steps, fields: unfilled.flatMap((u) => u.fields.map((f) => (s.count === 1 ? f : `${nameOf(u.n)}: ${f}`))).slice(0, 20), ...(s.service ? { service: s.service } : {}) },
      });
    }

    // ---- an AI model called with a raw HTTP Request (advice; the owner's rule for builds) ----
    const rawAi = nodes.map((n) => ({ n, service: aiHttpCall(n) })).filter((x): x is { n: Node; service: string } => !!x.service);
    if (rawAi.length) {
      const names = rawAi.map((x) => nameOf(x.n));
      const hosts = [...new Set(rawAi.map((x) => x.service))].join(", ");
      push({
        fingerprint: `${wf.id}|ai_http`, kind: "ai_http", category: "setup", severity: "blue", node: names[0], nodeType: typeOf(rawAi[0].n), count: names.length,
        message:
          `${names.length === 1 ? `The step "${names[0]}" calls` : `${names.length} steps (${quote(names)}) call`} an AI model (${hosts}) with a plain HTTP Request. ` +
          "That needs its own Header Auth login holding the key, and the office's [TEST] copies switch such a step off (it is an HTTP call that is not a plain read), so it can never be test-run. " +
          `${USE_AI_NODES} Workflows the office builds from now on do this; to change this one, have it rebuilt.`,
        context: { role, steps: names, service: hosts },
      });
    }

    // ---- nobody is told when it fails ----
    const handler = (wf.settings as { errorWorkflow?: unknown } | undefined)?.errorWorkflow;
    const hasHandler = typeof handler === "string" && handler.trim() !== "";
    const handlesItself = nodes.some((n) => typeOf(n) === ERROR_TRIGGER && n.disabled !== true);
    if (published && role === "main" && !hasHandler && !handlesItself) {
      push({
        fingerprint: `${wf.id}|no_error_workflow`, kind: "no_error_workflow", category: "setup", severity: "blue",
        message: "This workflow is switched on but has no error workflow. If a run fails, nobody is told (Hana still sees it at her next check, while this app is running). In n8n: workflow settings, Error workflow.",
      });
    }
  }
  return out;
}
