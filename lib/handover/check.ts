import { placeholderFields, standInValue } from "../hana/audit";
import type { Build } from "../schemas/team";
import { columnLookups, cutDefinition, describesStep, hasDefinition, isShown, parseDefinition, siblingOperations, variantKey, variantOfNode, type FieldLookup, type StepDefinition, type Variant } from "./definition";

/**
 * Kai's check of EVERY step before he hands a build over (the owner's rule,
 * 2026-11-15). It runs in code after Kai builds and before Rosa reviews, and
 * costs nothing. For every step of both workflows it checks:
 *
 *  1. no value left unfilled (a stand-in, an example ID, an empty chooser)
 *  2. the step has one of the owner's real saved logins, of a type the step accepts
 *  3. the step is not switched off without a reason written on it
 *  4. every setting name exists in the step's definition, and n8n's own check passes
 *  5. every channel, database, sheet, field... the step points at really
 *     exists in the connected account (looked up through the app)
 *
 * What the check can settle by itself, it settles (a login that can only be
 * one, a name that resolves to one real ID). What Kai can settle with the
 * real lists goes back to Kai, at most MAX_HANDOVER_PASSES times. Everything
 * else lands on the owner's "You must do this" list, with the exact clicks.
 *
 * Nothing here knows any app: it reads n8n's definition of each step type
 * and asks n8n for the real lists. Without a line to n8n (`tools` null) only
 * what the build itself shows is checked, and the report says so.
 */

export const MAX_HANDOVER_PASSES = 2;

export interface SavedLogin {
  id: string;
  name: string;
  type: string;
}

/** What the check needs from the owner's n8n (lib/n8n-mcp.ts provides exactly this; all of it is read-only). */
export interface HandoverTools {
  listCredentials(): Promise<SavedLogin[]>;
  nodeDefinitions(nodeIds: Array<{ nodeId: string; resource?: string; operation?: string; mode?: string; version?: string }>): Promise<string>;
  validateNodes(nodes: Array<{ name?: string; type: string; typeVersion: number; parameters: Record<string, unknown> }>): Promise<Array<{ name: string; valid: boolean; errors: string[] }>>;
  lookup(q: {
    nodeType: string; version: number; methodName: string; methodType: "listSearch" | "loadOptions";
    credentialType: string; credentialId: string; currentNodeParameters?: Record<string, unknown>;
    /** Search text for a chooser's list (a long list comes one page at a time). */
    filter?: string;
  }): Promise<Array<{ name: string; value: string }>>;
  /**
   * Lists n8n keeps itself, for a step that takes no login (`lookup` above only reads through a login). Optional:
   * without it the values of such a step are not looked up. lib/handover/tables.ts provides it; it only reads.
   */
  ownLists?: OwnLists;
}

/**
 * One entry of a list. `later`: it does not exist yet, and the office makes it when the workflow is saved to n8n
 * (the text says so): the step keeps its name, and nobody has anything to do. `called`: its real name, when the
 * build knows it under another.
 */
export interface ListEntry {
  name: string;
  value: string;
  later?: string;
  called?: string;
}

export interface OwnLists {
  /** The list a field of the step offers. Null: not a list that can be read outside n8n's editor. */
  list(q: { nodeType: string; version: number; methodName: string; methodType: "listSearch" | "loadOptions"; currentNodeParameters?: Record<string, unknown> }): Promise<ListEntry[] | null>;
  /** What Kai is told he can do when the thing a step needs is not there, or another workflow uses it: the office can make one. */
  makes?: string;
  /** The same for a part of such a thing that is not there (a column of a table). */
  makesPart?: string;
  /** Every workflow that uses one entry of such a list, as n8n lists them. Null: n8n cannot say. */
  usedBy(q: { nodeType: string; methodName: string; value: string }): Promise<Array<{ id: string; name: string }> | null>;
  /**
   * For a thing steps name that is not in the list: why the office does not make it itself (it makes some), and how
   * the owner makes it by hand. Said once for all the steps that name it. Null: nothing to add.
   */
  whyNotMade?(q: { nodeType: string; methodName: string; name: string }): string | null;
}

/**
 * "taken": the step points at something n8n keeps itself that another workflow already uses (the owner's rule of
 * 2026-12-08: never reuse a table that another workflow uses).
 */
export type HandoverKind = "unfilled" | "login" | "switched_off" | "setting" | "not_found" | "n8n_check" | "taken";

export interface HandoverItem {
  kind: HandoverKind;
  workflow: "main" | "error";
  /** The step or steps concerned. */
  steps: string[];
  /** What is wrong, in one sentence. */
  problem: string;
  /** What Kai can do about it, with the real facts. Null: Kai cannot settle it from a list. */
  kai: string | null;
  /** What the owner must do if it stays open: the exact clicks. */
  owner: string;
  /**
   * What the office learns from it, written for any workflow that uses this kind of step (no step, client or workflow
   * names). Present on findings Kai can settle: the cause and the fix are known the moment the check finds them.
   */
  lesson?: { errorType: string; nodeType: string; problem: string; cause: string; fix: string };
  /**
   * Set when the step points at one thing (a channel, a database, a sheet...) that the account behind its login
   * does not show: what it points at, through which login, and what that login can see instead.
   */
  missing?: { path: string; value: string; /** What to call it: its name when the build gives one, otherwise the value. */ name: string; login: string; sees: string[] };
}

export interface HandoverReport {
  checkedAt: string;
  /** False when the owner's n8n could not be asked: only what the build itself shows was checked. */
  live: boolean;
  /** How many steps were checked (both workflows, sticky notes left out). */
  steps: number;
  /** The build, with what the check settled by itself already in it. */
  build: Build;
  /** What the check changed by itself. */
  changed: string[];
  /** What was confirmed against the real accounts. */
  confirmed: string[];
  /** What the office makes itself when the workflow is saved to n8n: nothing for anyone to do. */
  later: string[];
  items: HandoverItem[];
  /** What could not be checked, and why. */
  notChecked: string[];
  /** Exact definitions of the steps that have something for Kai, for his next pass. */
  definitions: Array<{ step: string; text: string }>;
  /** Every webhook of the main workflow: what the owner pastes into the calling app. The secret itself is not in the report. */
  addresses: WebhookAddress[];
}

export interface WebhookAddress {
  step: string;
  method: string;
  path: string;
  /** Set when the workflow checks a secret the office made: how the caller sends it. */
  secret: { sentAs: "query" | "header"; name: string } | null;
}

/** What Kai writes where the workflow compares a secret the caller sends. The office puts the job's own random secret there. */
export const GENERATED_SECRET_STANDIN = "REPLACE_WITH_GENERATED_SECRET";

/** The address to paste into the calling app, with the secret when it travels in the address. Works once the workflow is switched on. */
export function webhookUrl(a: WebhookAddress, baseUrl: string, secret: string | null): string {
  const url = `${baseUrl.replace(/\/+$/, "")}/webhook/${a.path.replace(/^\/+/, "")}`;
  return a.secret?.sentAs === "query" && secret ? `${url}?${encodeURIComponent(a.secret.name)}=${encodeURIComponent(secret)}` : url;
}

type WfNode = Build["workflow"]["nodes"][number];
type Where = "main" | "error";
type Rl = { __rl: true; mode?: unknown; value?: unknown; cachedResultName?: unknown };

const STICKY = "n8n-nodes-base.stickyNote";
const isRl = (v: unknown): v is Rl => !!v && typeof v === "object" && (v as { __rl?: unknown }).__rl === true;
const isExpression = (s: string) => s.trim().startsWith("=");
const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: string, b: string) => a.trim().replace(/^#/, "").toLowerCase() === b.trim().replace(/^#/, "").toLowerCase();
const quote = (names: string[]) => names.map((n) => `"${n}"`).join(", ");
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const listed = (list: ListEntry[], max = 30) =>
  list.length === 0
    ? "- (nothing yet)"
    : list.slice(0, max).map((x) => (x.later ? `- "${x.name}" (not there yet: ${x.later}; name it and leave the value empty)` : `- "${x.name}" (value "${x.value}")`)).join("\n") +
      (list.length > max ? `\n- ... and ${list.length - max} more` : "");
const named = (list: Array<{ name: string }>, max = 12) => list.slice(0, max).map((x) => x.name).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");

interface Hit {
  /** Where the value sits, with list positions: "propertiesUi.propertyValues[0].key". */
  at: string;
  holder: Record<string, unknown>;
  key: string;
  value: unknown;
}

/** Every value at a path of setting names, going into each entry of a list on the way. */
function collect(obj: unknown, keys: string[], at: string, out: Hit[]): void {
  if (Array.isArray(obj)) {
    obj.forEach((x, i) => collect(x, keys, `${at}[${i}]`, out));
    return;
  }
  if (!obj || typeof obj !== "object") return;
  const [head, ...rest] = keys;
  const o = obj as Record<string, unknown>;
  if (!(head in o)) return;
  const here = at ? `${at}.${head}` : head;
  if (rest.length === 0) out.push({ at: here, holder: o, key: head, value: o[head] });
  else collect(o[head], rest, here, out);
}

/** A login the step may need none of: its sign-in setting can be "none", and none is chosen. */
function loginIsOptional(node: WfNode, def: StepDefinition | null): boolean {
  if (Object.keys(node.credentials ?? {}).length > 0) return false;
  const chosen = node.parameters?.authentication;
  const none = chosen === undefined || (typeof chosen === "string" && /^none$/i.test(chosen.trim()));
  return none && (def?.choices.authentication ?? []).some((c) => /^none$/i.test(c));
}

/** What the office learns when a step points at something the connected account does not have (the owner's lesson of 2026-11-15, for any app). */
const notFoundLesson = (nodeType: string, path: string): NonNullable<HandoverItem["lesson"]> => ({
  errorType: "wrong_resource", nodeType,
  problem: `A step of this kind pointed at something ("${path}") that the connected account does not have.`,
  cause: "The name or ID was assumed instead of read from the account, or the saved login is connected to a different account or workspace than the one meant.",
  fix: "Take the name or ID from the list read from the real account. If it is not in the list, check which account or workspace the saved login is connected to before changing the workflow: reconnecting a login is for the owner, not for the builder.",
});

/** The same for a step without a login: what it points at is kept by n8n itself, so there is no account to be wrong. */
const ownNotFoundLesson = (nodeType: string, path: string): NonNullable<HandoverItem["lesson"]> => ({
  errorType: "wrong_resource", nodeType,
  problem: `A step of this kind pointed at something ("${path}") that does not exist in the owner's n8n.`,
  cause: "The name or ID was assumed instead of read from n8n. A step of this kind takes no login: what it works on is kept by n8n itself.",
  fix: "Name the thing exactly as it is called in n8n and leave the ID empty: the office looks the name up and fills in the ID. Never copy an ID from an example: it belongs to another workflow.",
});

/** What the office learns when a step points at something of n8n's own that another workflow uses. */
const takenLesson = (nodeType: string, path: string): NonNullable<HandoverItem["lesson"]> => ({
  errorType: "shared_resource", nodeType,
  problem: `A step of this kind pointed at something ("${path}") that another workflow of the owner already uses.`,
  cause: "The name or ID was taken from an example or from another workflow, so two workflows would have read and written the same thing.",
  fix: "Give every job its own: declare what the workflow needs (its name and its exact columns) and let the office make it. Never point a new workflow at something another workflow uses unless the owner asked for exactly that.",
});

async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** What is really wrong when n8n's check misses the parts of an AI step and none is connected. */
const NO_PART =
  'No chat model (or other part) is connected to this step. In workflow JSON a part is its own step, connected FROM the part TO this step by a connection of its kind ("ai_languageModel" for a chat model); there is no "subnodes" setting';

/** Why a value of a step without a login was not looked up, when n8n has no way to read its list. */
const NO_WAY = "n8n shows this list only inside its editor";

/** An error as one short sentence. n8n wraps a lookup's own message as {"error":"..."}: that inner message is what helps. */
const why = (err: unknown) => {
  const text = err instanceof Error ? err.message : String(err);
  const inner = /"error"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
  return (inner ?? text).replace(/^ERROR:\s*/i, "").replace(/\.$/, "").slice(0, 200);
};

export async function checkHandover(
  build: Build,
  tools: HandoverTools | null,
  opts: {
    now?: Date;
    /** Real lists read per check, at most. */
    maxLookups?: number;
    /** Called with each exact definition n8n gave, so it can be kept for Kai's next build. */
    onDefinition?: (variant: Variant, text: string) => void;
    /** This job's own random secret: put wherever Kai wrote GENERATED_SECRET_STANDIN. Without it the stand-in stays, for the owner. */
    secret?: string;
    /**
     * What is this job's own in n8n: its workflows (the real one, its test copy) and the things made or taken for it.
     * Something n8n keeps itself that any OTHER workflow uses is never filled in, and a step that points at one is a
     * finding. Left out, nothing is this job's own, so every use counts. "not judged": the check only looks (the
     * investigation of one step of a workflow that is already in n8n), and who uses what is not its question.
     */
    owns?: { workflows: string[]; things: string[] } | "not judged";
  } = {},
): Promise<HandoverReport> {
  const out = structuredClone(build);
  const report: HandoverReport = {
    checkedAt: (opts.now ?? new Date()).toISOString(), live: tools !== null, steps: 0, build: out,
    changed: [], confirmed: [], later: [], items: [], notChecked: [], definitions: [], addresses: [],
  };

  // ---- a secret the workflow itself checks: the office makes it, Kai never invents one ----
  // The build keeps Kai's stand-in (so the secret is never part of what an AI is sent); withSecret() puts the real
  // value in whenever the workflow leaves for n8n or is written to the job's folder.
  if (opts.secret) {
    const steps = [...out.workflow.nodes, ...(out.errorWorkflow?.nodes ?? [])].filter((n) => JSON.stringify(n.parameters).includes(GENERATED_SECRET_STANDIN)).map((n) => n.name);
    if (steps.length) report.changed.push(`A random secret was made for this job. It goes into ${steps.length === 1 ? "the step" : "the steps"} ${steps.map((s) => `"${s}"`).join(", ")} whenever the workflow is sent to n8n; the address to paste (with the secret) is listed below.`);
  }
  for (const node of out.workflow.nodes) {
    if (node.type !== "n8n-nodes-base.webhook" || node.disabled === true) continue;
    const path = String(node.parameters.path ?? "").trim();
    if (!path || path.startsWith("=")) continue;
    const declared = (out.generatedSecrets ?? []).find((g) => g.webhookNode === node.name);
    report.addresses.push({
      step: node.name, method: String(node.parameters.httpMethod ?? "GET").toUpperCase(), path,
      secret: declared && opts.secret ? { sentAs: declared.sentAs, name: declared.name } : null,
    });
  }
  const all: Array<{ where: Where; node: WfNode }> = [
    ...out.workflow.nodes.map((node) => ({ where: "main" as const, node })),
    ...(out.errorWorkflow?.nodes ?? []).map((node) => ({ where: "error" as const, node })),
  ].filter((x) => x.node.type !== STICKY);
  report.steps = all.length;
  const label = (where: Where, name: string) => (where === "error" ? `${name} (error workflow)` : name);
  const add = (i: HandoverItem) => report.items.push(i);
  /** Does another step plug into this one as a part (any connection that is not the main path)? */
  const hasPart = (where: Where, name: string) => {
    const connections: unknown = (where === "main" ? out.workflow : out.errorWorkflow)?.connections ?? {};
    return Object.values(isPlain(connections) ? connections : {}).some(
      (byType) => isPlain(byType) && Object.entries(byType).some(
        ([type, outs]) => type !== "main" && Array.isArray(outs) && outs.some((links) => Array.isArray(links) && links.some((l) => isPlain(l) && l.node === name)),
      ),
    );
  };

  // ---- 3. switched off without a reason ----
  for (const { where, node } of all) {
    if (node.disabled === true && String(node.notes ?? "").trim() === "") {
      add({
        kind: "switched_off", workflow: where, steps: [node.name],
        problem: `The step "${label(where, node.name)}" is switched off and no reason is written on it.`,
        kai: `"${node.name}" is switched off ("disabled": true) with no reason. Either switch it on (remove "disabled"), or keep it off and write the reason in the step's "notes" in words the owner can read.`,
        owner: `The step "${label(where, node.name)}" is switched off and nobody wrote why. In n8n: open the workflow, click the step, and either switch it on (the three dots on the step, "Activate") or write the reason in its Settings tab under "Notes".`,
        lesson: {
          errorType: "disabled_step", nodeType: node.type,
          problem: "A step was handed over switched off with no reason written on it.",
          cause: "The builder switched the step off and did not say why, so nobody can tell whether it is meant to stay off.",
          fix: "Switch the step on, or keep it off and write the reason in the step's notes in words the owner can read.",
        },
      });
    }
  }

  // ---- the owner's saved logins ----
  let logins: SavedLogin[] | null = null;
  if (tools) {
    try {
      logins = await tools.listCredentials();
    } catch (err) {
      report.live = false;
      report.notChecked.push(`Your n8n could not be asked (${why(err)}), so logins, setting names and real IDs and names were not checked.`);
    }
  } else {
    report.notChecked.push("Your n8n was not asked (N8N_MCP_TOKEN is not set in .env), so logins, setting names and real IDs and names were not checked. Run: npm run check:mcp");
  }
  const live = tools !== null && logins !== null ? tools : null;

  // ---- each step's exact definition ----
  const defs = new Map<string, { def: StepDefinition; text: string; exact: boolean } | null>();
  if (live) {
    const variants = [...new Map(all.map((x) => [variantKey(variantOfNode(x.node)), variantOfNode(x.node)])).values()].slice(0, 40);
    await inBatches(variants, 4, async (v) => {
      // Asked as exactly as the step is; if n8n has no such mode or version, a wider answer still tells the login types.
      const asks: Array<{ mode?: string; version?: string; exact: boolean }> = [
        { mode: v.mode, version: v.version, exact: true },
        ...(v.mode ? [{ version: v.version, exact: true }] : []),
        ...(v.version ? [{ mode: v.mode, exact: false }] : []),
        ...(v.version && v.mode ? [{ exact: false }] : []),
      ];
      let found: { def: StepDefinition; text: string; exact: boolean } | null = null;
      for (const ask of asks) {
        try {
          const text = await live.nodeDefinitions([{ nodeId: v.type, resource: v.resource, operation: v.operation, mode: ask.mode, version: ask.version }]);
          if (!hasDefinition(text, v.type)) continue;
          const cut = cutDefinition(text, v.type);
          found = { def: parseDefinition(cut), text: cut, exact: ask.exact };
          break;
        } catch {
          /* reported below as "no definition" */
        }
      }
      defs.set(variantKey(v), found);
      if (found?.exact) opts.onDefinition?.(v, found.text);
    });
  }
  const defOf = (node: WfNode) => defs.get(variantKey(variantOfNode(node))) ?? null;
  /** The definition, when it is for exactly this version and kind of step: only then are setting names and lookups trusted. */
  const exactDef = (node: WfNode) => {
    const d = defOf(node);
    return d && d.exact && d.def.parsed && describesStep(d.def, node.parameters) ? d : null;
  };
  const wantsDefinition = new Set<WfNode>();
  if (live) {
    const without = all.filter((x) => !exactDef(x.node)).map((x) => label(x.where, x.node.name));
    if (without.length) report.notChecked.push(`n8n gave no exact definition for ${plural(without.length, "the step", "the steps")} ${quote(without)}, so ${plural(without.length, "its", "their")} setting names and the real names and IDs ${plural(without.length, "it points", "they point")} at were not checked.`);
  }

  // ---- 2. logins ----
  /** The login to read real lists with: the one on the step, or the one the step is about to get. */
  const loginFor = new Map<WfNode, SavedLogin>();
  /** Steps that take no login at all: what they work on is kept by n8n itself. */
  const noLogin = new Set<WfNode>();
  if (live && logins) {
    const saved = logins;
    const attached = new Map<string, string[]>();
    const needsKai = new Map<string, { where: Where; steps: WfNode[]; accepted: string[]; candidates: SavedLogin[] }>();
    const needsOwner = new Map<string, { where: Where; steps: WfNode[]; accepted: string[]; app: string }>();
    for (const { where, node } of all) {
      const def = defOf(node)?.def ?? null;
      const own = Object.entries(node.credentials ?? {});
      const accepted = def && def.credentialTypes.length ? def.credentialTypes : own.map(([t]) => t);
      if (accepted.length === 0) {
        noLogin.add(node); // the step uses no login
        continue;
      }
      const real = own.map(([type, c]) => saved.find((l) => l.id === c.id && l.type === type)).find((l) => l && accepted.includes(l.type));
      if (real) {
        loginFor.set(node, real);
        continue;
      }
      if (loginIsOptional(node, def)) continue;
      const candidates = saved.filter((l) => accepted.includes(l.type));
      const byName = candidates.filter((c) => own.some(([type, cr]) => type === c.type && cr.name === c.name));
      const onlyOne = candidates.length === 1 && own.some(([type]) => type === candidates[0].type) ? candidates[0] : null;
      const pick = byName.length === 1 ? byName[0] : onlyOne;
      if (pick) {
        // The same login type Kai built the step for: nothing else in the step has to change.
        node.credentials = { [pick.type]: { id: pick.id, name: pick.name } };
        loginFor.set(node, pick);
        attached.set(pick.name, [...(attached.get(pick.name) ?? []), label(where, node.name)]);
        continue;
      }
      const key = `${where}|${accepted.join(",")}`;
      if (candidates.length > 0) {
        const g = needsKai.get(key) ?? { where, steps: [], accepted, candidates };
        g.steps.push(node);
        needsKai.set(key, g);
        if (candidates.length === 1) loginFor.set(node, candidates[0]);
        wantsDefinition.add(node);
      } else {
        const g = needsOwner.get(key) ?? { where, steps: [], accepted, app: def?.displayName ?? node.type.split(".").pop() ?? node.type };
        g.steps.push(node);
        needsOwner.set(key, g);
      }
    }
    for (const [name, steps] of attached) report.changed.push(`Your saved login "${name}" was put on ${plural(steps.length, "the step", "the steps")} ${quote(steps)}.`);
    for (const g of needsKai.values()) {
      const names = g.steps.map((n) => n.name);
      add({
        kind: "login", workflow: g.where, steps: names,
        problem: `${plural(names.length, "The step", "The steps")} ${quote(names.map((n) => label(g.where, n)))} ${plural(names.length, "has", "have")} no real saved login yet.`,
        kai:
          `${quote(names)} ${plural(names.length, "needs", "need")} one of the owner's real saved logins. The step accepts the login ${plural(g.accepted.length, "type", "types")}: ${g.accepted.join(", ")}. ` +
          `The owner's saved logins of ${plural(g.accepted.length, "that type", "those types")}:\n${g.candidates.map((c) => `- "${c.name}" (type ${c.type}, id ${c.id})`).join("\n")}\n` +
          `Put the right one on ${plural(names.length, "the step", "each step")}: "credentials": { "<type>": { "id": "<id>", "name": "<name>" } }` +
          (g.accepted.length > 1 ? `, and set the step's sign-in setting ("authentication" in its definition below) to the value that belongs to that login type.` : ".") +
          (g.candidates.length > 1 ? " If several fit, use the one the plan names." : ""),
        owner:
          `${plural(names.length, "The step", "The steps")} ${quote(names.map((n) => label(g.where, n)))} ${plural(names.length, "has", "have")} no saved login chosen. In n8n: open the workflow, double-click ${plural(names.length, "the step", "each step")}, ` +
          `and in "Credential to connect with" choose ${g.candidates.length === 1 ? `"${g.candidates[0].name}"` : `one of: ${quote(g.candidates.map((c) => c.name))}`}.`,
        lesson: ((built) => ({
          errorType: "credentials", nodeType: g.steps[0].type,
          problem: `A step of this kind was built with a login that is not one of the owner's saved logins${built.length ? ` (it was built for the login type ${built.join(", ")})` : ""}.`,
          cause: "The login was written from memory instead of copied from the owner's list of saved logins, so its name or its type did not match a real one.",
          fix: `Use a saved login of a type the step accepts (${g.accepted.join(", ")}); the owner's is of type ${[...new Set(g.candidates.map((c) => c.type))].join(", ")}. Copy its type, id and name exactly, and set the step's sign-in setting to the value that belongs to that login type.`,
        }))(Object.keys(g.steps[0].credentials ?? {})),
      });
    }
    for (const g of needsOwner.values()) {
      const names = g.steps.map((n) => label(g.where, n.name));
      add({
        kind: "login", workflow: g.where, steps: g.steps.map((n) => n.name),
        problem: `You have no saved login for ${g.app} in your n8n (needed by ${quote(names)}).`,
        kai: null,
        owner:
          `${g.app}: your n8n has no saved login of a type ${plural(names.length, "this step accepts", "these steps accept")} (${g.accepted.join(" or ")}). ` +
          `In n8n: left menu "Credentials", "Add credential", search for "${g.app}", sign in (or paste the key), and Save. ` +
          `Then open ${plural(names.length, "the step", "the steps")} ${quote(names)} and choose that login, or have Kai build again so he attaches it.`,
      });
    }
  } else {
    // Without n8n: a stand-in login is all the build can show.
    const standIns = new Map<string, { where: Where; type: string; steps: string[] }>();
    for (const { where, node } of all) {
      for (const [type, c] of Object.entries(node.credentials ?? {})) {
        if (c.id && !/^REPLACE/i.test(c.id) && !standInValue(c.id)) continue;
        const g = standIns.get(`${where}|${type}`) ?? { where, type, steps: [] };
        g.steps.push(node.name);
        standIns.set(`${where}|${type}`, g);
      }
    }
    for (const g of standIns.values()) {
      const names = g.steps.map((n) => label(g.where, n));
      add({
        kind: "login", workflow: g.where, steps: g.steps,
        problem: `${plural(names.length, "The step", "The steps")} ${quote(names)} ${plural(names.length, "has", "have")} a stand-in login (type ${g.type}), not a real one.`,
        kai: null,
        owner: `${plural(names.length, "The step", "The steps")} ${quote(names)} ${plural(names.length, "needs", "need")} a saved login of type ${g.type}. In n8n: open the workflow, double-click ${plural(names.length, "the step", "each step")}, and choose your login in "Credential to connect with".`,
      });
    }
  }

  // ---- 4. setting names, and n8n's own check ----
  /** Settings a step has that its definition does not: reported once, as a wrong setting name. */
  const unknownSettings = new Map<WfNode, string[]>();
  if (live) {
    for (const { where, node } of all) {
      const d = exactDef(node);
      if (!d) continue;
      const unknown = Object.keys(node.parameters ?? {}).filter((k) => !d.def.settings.includes(k));
      if (unknown.length === 0) continue;
      unknownSettings.set(node, unknown);
      wantsDefinition.add(node);
      add({
        kind: "setting", workflow: where, steps: [node.name],
        problem: `The step "${label(where, node.name)}" has ${plural(unknown.length, "a setting", "settings")} this kind of step does not have: ${unknown.join(", ")}.`,
        kai: `"${node.name}" has ${plural(unknown.length, "the setting", "the settings")} ${quote(unknown)}, which this step does not have. Its settings are: ${d.def.settings.join(", ")}. Use the right setting from its definition below (move the value there), or remove it.`,
        owner: `The step "${label(where, node.name)}" was built with ${plural(unknown.length, "a setting", "settings")} n8n does not know (${unknown.join(", ")}), so n8n ignores ${plural(unknown.length, "it", "them")}. In n8n: open the workflow, double-click the step, and fill in every field it shows.`,
        lesson: {
          errorType: "node_config", nodeType: node.type,
          problem: `A step of this kind was built with ${plural(unknown.length, "a setting", "settings")} it does not have: ${unknown.join(", ")}.`,
          cause: "The setting names were written from memory instead of from the step's definition in n8n. n8n ignores a setting it does not know, so the step looks filled in and is not.",
          fix: `Use only the setting names in the step's definition from n8n. For this kind of step they are: ${d.def.settings.join(", ")}.`,
        },
      });
    }
    for (const where of ["main", "error"] as const) {
      const nodes = all.filter((x) => x.where === where).map((x) => x.node);
      for (let i = 0; i < nodes.length; i += 50) {
        const part = nodes.slice(i, i + 50);
        try {
          const checked = await live.validateNodes(part.map((n) => ({ name: n.name, type: n.type, typeVersion: n.typeVersion, parameters: n.parameters })));
          checked.forEach((c, k) => {
            const node = part.find((n) => n.name === c.name) ?? part[k];
            if (c.valid || !node || c.errors.length === 0) return;
            // n8n's definition lists the parts of an AI step under "subnodes". In workflow JSON a part is its own
            // step, connected to this one: there is no such setting. With a part connected the complaint is a false
            // alarm (seen 2026-11-16: it made Kai add a setting that does not exist); with none, the real fault is said.
            const errors = c.errors.flatMap((e) => (!/\bsubnodes\b/i.test(e) ? [e] : hasPart(where, node.name) ? [] : [NO_PART]));
            if (errors.length === 0) return;
            wantsDefinition.add(node);
            add({
              kind: "n8n_check", workflow: where, steps: [node.name],
              problem: `n8n's own check of the step "${label(where, node.name)}" says: ${errors.join("; ")}`,
              kai: `n8n's own check of "${node.name}" says: ${errors.join("; ")}. Change the step so that it passes (its exact definition is below).`,
              owner: `n8n's check of the step "${label(where, node.name)}" still reports: ${errors.join("; ")}. In n8n: open the workflow and double-click the step; the field is marked there.`,
              lesson: {
                errorType: "node_config", nodeType: node.type,
                problem: `n8n's own check refused a step of this kind: ${errors.join("; ")}`,
                cause: "A setting the step requires was missing, or held a value of a kind the step does not accept.",
                fix: "Fill every setting the step's definition marks as required, with a value of the kind the definition names, before handing the build over.",
              },
            });
          });
        } catch (err) {
          report.notChecked.push(`n8n's own check of the steps could not be run (${why(err)}).`);
        }
      }
    }
  }

  // ---- 1 and 5. unfilled values, and what the step points at ----
  const max = opts.maxLookups ?? 40;
  let asked = 0;
  type Found = { ok: true; list: ListEntry[] } | { ok: false; why: string };
  const cache = new Map<string, Promise<Found>>();
  /**
   * `search`: only what matches this text. A long list comes one page at a time, so a name that is not on the first page is searched for.
   * `login` null: a step that takes no login. Its list is one n8n keeps itself, read whole (so never searched), and
   * it does not count towards the limit: one read of n8n serves every such step.
   */
  const readList = (node: WfNode, look: FieldLookup, login: SavedLogin | null, search?: string): Promise<Found> => {
    const own = login ? null : (live?.ownLists ?? null);
    if (!login && !own) return Promise.resolve({ ok: false, why: NO_WAY });
    const key = `${node.type}|${node.typeVersion}|${look.kind}|${look.method}|${login ? login.id : "(n8n itself)"}|${login ? (search ?? "") : ""}|${JSON.stringify(node.parameters)}`;
    let p = cache.get(key);
    if (!p) {
      if (own) {
        p = own
          .list({ nodeType: node.type, version: node.typeVersion, methodName: look.method, methodType: look.kind, currentNodeParameters: node.parameters })
          .then((list): Found => (list === null ? { ok: false, why: NO_WAY } : { ok: true, list }))
          .catch((err): Found => ({ ok: false, why: why(err) }));
      } else {
        if (asked >= max) return Promise.resolve({ ok: false, why: `the check reads at most ${max} lists per build` });
        asked++;
        p = live!
          .lookup({ nodeType: node.type, version: node.typeVersion, methodName: look.method, methodType: look.kind, credentialType: login!.type, credentialId: login!.id, currentNodeParameters: node.parameters, ...(search ? { filter: search } : {}) })
          .then((list): Found => (list.length ? { ok: true, list } : { ok: false, why: "the list came back empty" }))
          .catch((err): Found => ({ ok: false, why: why(err) }));
      }
      cache.set(key, p);
    }
    return p;
  };

  /**
   * The OTHER workflows that use something n8n keeps itself (never this job's own workflows, and never for a thing
   * that is this job's own). Null: n8n could not say. Asked once per thing.
   */
  const owns = opts.owns ?? { workflows: [], things: [] };
  /** What Kai is told the office can make, for a thing n8n keeps itself (empty when it cannot make any). */
  const makes = live?.ownLists?.makes ?? "";
  const makesPart = live?.ownLists?.makesPart ?? "";
  const usage = new Map<string, Promise<string[] | null>>();
  const usedByOthers = (node: WfNode, look: FieldLookup, value: string): Promise<string[] | null> => {
    if (owns === "not judged" || owns.things.includes(value)) return Promise.resolve([]);
    const key = `${node.type}|${look.method}|${value}`;
    let p = usage.get(key);
    if (!p) {
      p = live!.ownLists!
        .usedBy({ nodeType: node.type, methodName: look.method, value })
        .then((users) => (users === null ? null : [...new Set(users.filter((u) => !owns.workflows.includes(u.id)).map((u) => u.name))]))
        .catch(() => null);
      usage.set(key, p);
    }
    return p;
  };

  /**
   * The real columns of the table or sheet a step writes to. n8n has no one way to ask for them; a step type lists
   * them where it lets you pick a column (to filter by, to sort by, to match on). So the check looks for such a list
   * in the step's own definition, then in the definitions of the step type's other operations. Nothing here names an app.
   */
  const columnMethods = new Map<string, Promise<FieldLookup | null>>();
  const columnMethod = (node: WfNode, def: StepDefinition): Promise<FieldLookup | null> => {
    const v = variantOfNode(node);
    const key = `${v.type}|${v.version ?? ""}|${v.resource ?? ""}`;
    let p = columnMethods.get(key);
    if (!p) {
      p = (async () => {
        const own = columnLookups(def)[0];
        if (own) return own;
        const whole = await live!.nodeDefinitions([{ nodeId: v.type }]);
        if (hasDefinition(whole, v.type)) return columnLookups(parseDefinition(cutDefinition(whole, v.type)))[0] ?? null;
        for (const operation of siblingOperations(whole, v.resource, v.operation).slice(0, 8)) {
          const text = await live!.nodeDefinitions([{ nodeId: v.type, resource: v.resource, operation, version: v.version }]);
          if (!hasDefinition(text, v.type)) continue;
          const found = columnLookups(parseDefinition(cutDefinition(text, v.type)))[0];
          if (found) return found;
        }
        return null;
      })().catch(() => null);
      columnMethods.set(key, p);
    }
    return p;
  };
  const readColumns = async (node: WfNode, def: StepDefinition, login: SavedLogin | null): Promise<Found> => {
    const method = await columnMethod(node, def);
    if (!method) return { ok: false, why: "n8n offers no list of this step's columns" };
    return readList(node, method, login);
  };

  /** Values that could not be looked up, gathered per step and reason so the report stays short. */
  const notLooked = new Map<string, { step: string; reason: string; fields: string[] }>();
  const skipLookup = (step: string, reason: string, field: string) => {
    const g = notLooked.get(`${step}|${reason}`) ?? { step, reason, fields: [] };
    g.fields.push(field);
    notLooked.set(`${step}|${reason}`, g);
  };
  /** Values of steps without a login whose list n8n shows only in its editor: one line for all of them. */
  const noWay: Array<{ step: string; field: string }> = [];
  /** Steps whose own chooser (the table, the sheet, the database it works on) is still open. */
  const openChoosers = new Set<WfNode>();
  /** What the office makes itself when the workflow is saved, and the steps that wait for it: one line per thing. */
  const waiting = new Map<string, string[]>();
  const madeLater = (step: string, what: string) => {
    const steps = waiting.get(what) ?? [];
    if (!steps.includes(step)) steps.push(step);
    waiting.set(what, steps);
  };
  /**
   * A thing n8n keeps itself that steps name and that is not there: ONE finding for all the steps that name it, at
   * the place of the first (the owner's request of 2026-12-08: five of seven open things were the same missing table).
   */
  const absent = new Map<string, { item: HandoverItem; labels: string[]; say: (labels: string[], names: string[]) => Pick<HandoverItem, "problem" | "kai" | "owner"> }>();

  for (const { where, node } of all) {
    const step = label(where, node.name);
    const d = live ? exactDef(node) : null;
    const covered = new Set<string>();
    const login = loginFor.get(node) ?? null;
    /** A step that takes no login: what it points at is kept by n8n itself. */
    const self = !login && noLogin.has(node);
    const via = login ? `through your login "${login.name}"` : "from your n8n";
    const viaThe = login ? `through the login "${login.name}"` : "from the owner's n8n";
    const place = login ? `the account behind the login "${login.name}"` : "the owner's n8n";

    // A definition can describe the same field twice (the first entry of a list, then "the rest"): looked at once.
    const looked = new Set<string>();
    for (const look of d?.def.lookups ?? []) {
      if (looked.has(`${look.path}|${look.kind}|${look.method}`)) continue;
      looked.add(`${look.path}|${look.kind}|${look.method}`);
      const top = !look.path.includes(".");
      const hits: Hit[] = [];
      collect(node.parameters, look.path.split("."), "", hits);
      // A chooser the step shows but the build left out altogether.
      if (hits.length === 0 && top && look.kind === "listSearch" && isShown(look.show, node.parameters) === true) {
        hits.push({ at: look.path, holder: node.parameters, key: look.path, value: undefined });
      }
      for (const hit of hits) {
        // What is there now: a chooser, a plain value, or a list of plain values.
        const rl = isRl(hit.value) ? hit.value : null;
        const values: Array<{ text: string; name: string }> =
          rl ? [{ text: rl.value == null ? "" : String(rl.value), name: typeof rl.cachedResultName === "string" ? rl.cachedResultName : "" }]
          : hit.value === undefined ? [{ text: "", name: "" }]
          : typeof hit.value === "string" ? [{ text: hit.value, name: "" }]
          : Array.isArray(hit.value) ? hit.value.filter((v): v is string => typeof v === "string").map((v) => ({ text: v, name: "" }))
          : [];
        for (const v of values) {
          if (isExpression(v.text)) continue; // worked out when the workflow runs
          const standIn = v.text.trim() === "" || standInValue(v.text) !== null;
          const isChooser = rl !== null || hit.value === undefined;
          /** A finding about a chooser leaves the thing the step works on open: its columns cannot be read yet. */
          const raise = (i: HandoverItem) => {
            add(i);
            if (isChooser) openChoosers.add(node);
          };
          if (!standIn && rl && String(rl.mode ?? "") === "url") continue; // an address: nothing to compare it with
          if (standIn && !isChooser && v.text.trim() === "") continue; // an empty drop-down is an optional field left alone
          covered.add(hit.at);

          if (!login && !self) {
            if (standIn) {
              raise({
                kind: "unfilled", workflow: where, steps: [node.name],
                problem: `In the step "${step}", ${hit.at} is not filled in.`,
                kai: null,
                owner: `The step "${step}": "${hit.at}" is not chosen, and the office could not read the list because the step has no saved login yet. In n8n: choose the login in the step first, then choose the value in that field from its list.`,
              });
            } else skipLookup(step, "the step has no saved login yet", hit.at);
            continue;
          }
          const found = await readList(node, look, login);
          if (!found.ok) {
            if (standIn) {
              raise({
                kind: "unfilled", workflow: where, steps: [node.name],
                problem: `In the step "${step}", ${hit.at} is not filled in.`,
                kai: null,
                owner: `The step "${step}": "${hit.at}" is not chosen, and n8n could not list the choices (${found.why}). In n8n: open the workflow, double-click the step, and choose the value in that field from its list.`,
              });
            } else if (found.why === NO_WAY) noWay.push({ step, field: hit.at });
            // With the step's own chooser still open (said above), what depends on it cannot be read: not said again per field.
            else if (!(self && openChoosers.has(node))) skipLookup(step, found.why, hit.at);
            continue;
          }
          const list = found.list;
          const howToWrite = isChooser
            ? `write it as { "__rl": true, "mode": "${look.modes.includes("list") || look.modes.length === 0 ? "list" : "id"}", "value": "<value>", "cachedResultName": "<name>" }`
            : "write its value exactly as shown";
          /** The step points at something n8n keeps itself that another workflow uses: never chosen by the office, never kept quietly. */
          const taken = (name: string, others: string[] | null): HandoverItem => ({
            kind: "taken", workflow: where, steps: [node.name],
            problem: others === null
              ? `In the step "${step}", ${hit.at} names "${name}", and n8n could not say whether another workflow already uses it.`
              : `The step "${step}" names "${name}" (${hit.at}), which ${plural(others.length, "the workflow", "the workflows")} ${quote(others)} already ${plural(others.length, "uses", "use")}.`,
            // Kai can settle it where the office can make one for this job.
            kai: others !== null && makes
              ? `In "${node.name}", ${hit.at} names "${name}", which ${plural(others.length, "the owner's workflow", "the owner's workflows")} ${quote(others)} already ${plural(others.length, "uses", "use")}. A job never shares such a thing by itself. ${makes}`
              : null,
            ...(others !== null && makes ? { lesson: takenLesson(node.type, look.path) } : {}),
            owner: others === null
              ? `The step "${step}": "${hit.at}" names "${name}", but n8n could not say whether another workflow already uses it, so the office left it for you. In n8n: open the workflow, double-click the step, and choose it yourself if it is the right one.`
              : `The step "${step}" should use "${name}" (${hit.at}), but ${plural(others.length, "your workflow", "your workflows")} ${quote(others)} already ${plural(others.length, "uses", "use")} it, and the office never points a job at something another workflow uses. ` +
                `In n8n: make one for this job under another name and choose it in the step. If you really want both workflows to share it, open the step and choose it yourself.`,
          });

          // An ID that is not in the list, with the name of something that is (an ID copied from an example, or of a thing
          // that was replaced): the name is what was meant. Only for what n8n keeps itself, where a name is one thing.
          const stale = !standIn && self && rl !== null && v.name !== "" && !standInValue(v.name) && !list.some((x) => x.value !== "" && x.value === v.text) && list.filter((x) => same(x.name, v.name)).length === 1;
          if (standIn || stale) {
            // A chooser given by name only: the name resolves to the real ID.
            let byName = v.name && !standInValue(v.name) ? list.filter((x) => same(x.name, v.name)) : [];
            // Not on the first page of a long list: search for the name itself.
            if (login && rl && byName.length === 0 && v.name && !standInValue(v.name) && look.kind === "listSearch") {
              const searched = await readList(node, look, login, v.name);
              if (searched.ok) byName = searched.list.filter((x) => same(x.name, v.name));
            }
            if (rl && byName.length === 1 && byName[0].later) {
              // It does not exist yet and the office makes it when the workflow is saved: the name stays, and nothing is open.
              if (stale) {
                hit.holder[hit.key] = { __rl: true, mode: look.modes.includes("list") || look.modes.length === 0 ? "list" : "id", value: "", cachedResultName: byName[0].name };
                report.changed.push(`"${step}": ${hit.at} held an ID that is not this job's "${byName[0].name}"; the step now names it, and the real ID is filled in when the workflow is saved to n8n.`);
              }
              madeLater(step, byName[0].later);
              continue;
            }
            if (rl && byName.length === 1) {
              // Something n8n keeps itself is only taken when no other workflow uses it (the owner's rule of 2026-12-08).
              const others = self ? await usedByOthers(node, look, byName[0].value) : [];
              if (others === null || others.length > 0) {
                raise(taken(byName[0].name, others));
                continue;
              }
              const real = byName[0].called ?? byName[0].name;
              hit.holder[hit.key] = { __rl: true, mode: look.modes.includes("list") || look.modes.length === 0 ? "list" : "id", value: byName[0].value, cachedResultName: real };
              report.changed.push(
                login
                  ? `"${step}": "${real}" (${hit.at}) was found through your login "${login.name}" and its real ID was filled in.`
                  : `"${step}": "${real}" (${hit.at}) was found in your n8n and its real ID was filled in.`,
              );
              continue;
            }
            wantsDefinition.add(node);
            const wrongName = v.name && !standInValue(v.name) ? ` Kai named "${v.name}", which is not in the list.` : "";
            if (self && rl && wrongName) {
              // Named, and not there. Every step that names the same thing shares one finding.
              const key = `${node.type}|${look.method}|${hit.at}|${v.name.trim().toLowerCase()}`;
              const known = absent.get(key);
              if (known) {
                known.labels.push(step);
                known.item.steps.push(node.name);
                Object.assign(known.item, known.say(known.labels, known.item.steps));
                openChoosers.add(node);
                continue;
              }
              /** Why the office does not make it itself, and how the owner does: only where the office makes things of this kind. */
              const whyNot = live?.ownLists?.whyNotMade?.({ nodeType: node.type, methodName: look.method, name: v.name }) ?? null;
              const at = hit.at;
              const say = (labels: string[], names: string[]) => ({
                problem: `In ${plural(labels.length, "the step", "the steps")} ${quote(labels)}, ${at} is not filled in.${wrongName}`,
                kai:
                  `In ${quote(names)}, ${at} is not filled in.${wrongName} What really exists there (read ${viaThe}):\n${listed(list)}\n` +
                  `Use the one the plan and the job details mean, and ${howToWrite}. ${makes ? makes : "If none of them is it, leave a REPLACE_WITH_ stand-in."}`,
                owner:
                  `${plural(labels.length, "The step", "The steps")} ${quote(labels)}: "${at}" is not chosen.${wrongName} Your n8n has: ${named(list) || "nothing of that kind yet"}. ` +
                  (whyNot ?? `In n8n: open the workflow, double-click ${plural(labels.length, "the step", "each step")}, and choose the right one in that field. If it does not exist yet, make it in n8n first.`),
              });
              const item: HandoverItem = { kind: "not_found", workflow: where, steps: [node.name], ...say([step], [node.name]), lesson: ownNotFoundLesson(node.type, look.path) };
              absent.set(key, { item, labels: [step], say });
              raise(item);
              continue;
            }
            raise({
              kind: wrongName ? "not_found" : "unfilled", workflow: where, steps: [node.name],
              problem: `In the step "${step}", ${hit.at} is not filled in.${wrongName}`,
              ...(wrongName && login ? { missing: { path: hit.at, value: v.name, name: v.name, login: login.name, sees: list.slice(0, 40).map((x) => x.name || x.value) } } : {}),
              kai:
                `In "${node.name}", ${hit.at} is not filled in.${wrongName} What really exists there (read ${viaThe}):\n${listed(list)}\n` +
                `Use the one the plan and the job details mean, and ${howToWrite}. ${self && makes ? makes : "If none of them is it, leave a REPLACE_WITH_ stand-in."}`,
              owner: login
                ? `The step "${step}": "${hit.at}" is not chosen.${wrongName} The account behind your login "${login.name}" has: ${named(list)}. ` +
                  `In n8n: open the workflow, double-click the step, and choose the right one in that field. If it is missing from the list, check which account or workspace the login "${login.name}" is connected to (Credentials, open the login).`
                : `The step "${step}": "${hit.at}" is not chosen.${wrongName} Your n8n has: ${named(list) || "nothing of that kind yet"}. ` +
                  `In n8n: open the workflow, double-click the step, and choose the right one in that field. If it does not exist yet, make it in n8n first.`,
              lesson: wrongName
                ? login ? notFoundLesson(node.type, look.path) : ownNotFoundLesson(node.type, look.path)
                : {
                    errorType: "placeholder", nodeType: node.type,
                    problem: `A step of this kind was handed over with its chooser "${look.path}" empty or holding a stand-in.`,
                    cause: "The builder did not know the ID of the thing the step works on, and left the chooser empty instead of naming the thing.",
                    fix: `Name the thing and leave the value empty ({"__rl": true, "mode": "list", "value": "", "cachedResultName": "<exact name>"}): the office looks the name up in the real account and fills in the ID. Or use the ID from the list the check read from the account.`,
                  },
            });
            continue;
          }

          let match = list.find((x) => x.value === v.text || same(x.name, v.text));
          // Not on the first page of a long list: search for it by the name the build gives, or by the value itself.
          if (!match && login && look.kind === "listSearch") {
            const searched = await readList(node, look, login, v.name && !standInValue(v.name) ? v.name : v.text);
            if (searched.ok) match = searched.list.find((x) => x.value === v.text || same(x.name, v.text));
          }
          // Named outright (by its name, not by an ID), and not there yet: the office makes it when the workflow is saved.
          if (match?.later) {
            if (rl) hit.holder[hit.key] = { __rl: true, mode: look.modes.includes("list") || look.modes.length === 0 ? "list" : "id", value: "", cachedResultName: match.name };
            madeLater(step, match.later);
            continue;
          }
          // A drop-down holds the entry's value. Written as the entry's name, or with other capitals, and exactly one
          // entry is meant: there is no choice to make, so the real value is written (a column "staffname" for "staffName").
          if (match && !rl && typeof hit.value === "string" && match.value !== v.text && list.filter((x) => same(x.name, v.text) || same(x.value, v.text)).length === 1) {
            hit.holder[hit.key] = match.value;
            report.changed.push(`"${step}": ${hit.at} "${v.text}" is really written "${match.value}" there, and was corrected.`);
            continue;
          }
          if (match) {
            // A thing n8n keeps itself that another workflow uses is a finding even when the build names it outright:
            // an ID can come from an example, and the owner's rule is that a job never shares such a thing by itself.
            const others = self && look.kind === "listSearch" ? await usedByOthers(node, look, match.value) : [];
            if (others === null || others.length > 0) {
              raise(taken(match.name || match.value, others));
              continue;
            }
            // Named by its name only (n8n would look the name up on every run): the real ID is filled in, so a later rename cannot break the step.
            if (self && rl && String(rl.mode ?? "") === "name" && look.modes.includes("list") && match.value !== v.text) {
              hit.holder[hit.key] = { __rl: true, mode: "list", value: match.value, cachedResultName: match.name };
              report.changed.push(`"${step}": "${match.name}" (${hit.at}) was found in your n8n and its real ID was filled in.`);
              continue;
            }
            report.confirmed.push(`"${step}": ${hit.at} "${match.called ?? match.name}" exists (read ${via}).`);
            continue;
          }
          wantsDefinition.add(node);
          raise({
            kind: "not_found", workflow: where, steps: [node.name],
            problem: `The step "${step}" points at "${v.text}" (${hit.at}), which ${login ? place : "your n8n"} does not have.`,
            ...(login ? { missing: { path: hit.at, value: v.text, name: v.name && !standInValue(v.name) ? v.name : v.text, login: login.name, sees: list.slice(0, 40).map((x) => x.name || x.value) } } : {}),
            kai:
              `In "${node.name}", ${hit.at} is "${v.text}", but that does not exist in ${place}. What exists there:\n${listed(list)}\n` +
              `Use the right one from this list (${howToWrite}). ${self && (isChooser ? makes : makesPart) ? (isChooser ? makes : makesPart) : `If the plan really means "${v.text}" and it is not in the list, keep it and say so under "uncertain".`}`,
            owner: login
              ? `The step "${step}" uses "${v.text}" (${hit.at}), but the account behind your login "${login.name}" has nothing with that name or ID. It has: ${named(list)}. ` +
                `Either the name is wrong, or the login is connected to a different account or workspace. In n8n: Credentials, open "${login.name}", and check which account or workspace it is connected to; reconnect it if it is the wrong one. ` +
                `If the account is right, create "${v.text}" in the app, or open the step and choose another one.`
              : `The step "${step}" uses "${v.text}" (${hit.at}), but your n8n has nothing with that name or ID. It has: ${named(list) || "nothing of that kind yet"}. ` +
                `In n8n: open the workflow, double-click the step and choose the right one, or make "${v.text}" in n8n first.`,
            lesson: login ? notFoundLesson(node.type, look.path) : ownNotFoundLesson(node.type, look.path),
          });
        }
      }
    }

    // ---- 6. column mappings: nothing left empty, and every mapped column really exists ----
    for (const path of d?.def.mappers ?? []) {
      const mapper = isPlain(node.parameters[path]) ? (node.parameters[path] as Record<string, unknown>) : null;
      const auto = String(mapper?.mappingMode ?? "") === "autoMapInputData";
      const value = isPlain(mapper?.value) ? (mapper!.value as Record<string, unknown>) : {};
      const mapped = Object.keys(value);
      const matching = Array.isArray(mapper?.matchingColumns) ? (mapper!.matchingColumns as unknown[]).filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
      const empty = !auto && mapped.length === 0;
      // A step that changes rows it has to find first needs a column to find them by. Told from the operation's name, for any app.
      const needsMatch = /update|upsert/i.test(String(node.parameters.operation ?? "")) && matching.length === 0;
      if (auto && !needsMatch && matching.length === 0) continue; // "Map automatically": the columns come from the data when the workflow runs
      // The table or sheet itself is still open (reported above): its columns cannot be read yet. An empty mapping is reported all the same.
      const tableOpen = openChoosers.has(node);
      const cols: Found = !login && !self ? { ok: false, why: "the step has no saved login yet" } : tableOpen ? { ok: false, why: "the table or sheet it writes to is not chosen yet" } : await readColumns(node, d!.def, login);
      const real = cols.ok ? cols.list : [];
      const realNames = real.map((c) => c.name || c.value);
      const isReal = (name: string) => real.some((c) => c.value === name || c.name === name);
      const shown = cols.ok ? `The real columns there (read ${viaThe}): ${quote(realNames.slice(0, 60))}.` : `The real columns could not be read (${cols.why}).`;
      const mapperLesson = {
        errorType: "column_mapping", nodeType: node.type,
        problem: "A step that writes rows was handed over with its column mapping empty, or mapped to columns the real table or sheet does not have.",
        cause: "The builder did not know the real column names, so the mapping was left empty or written from the plan's wording.",
        fix: 'Read the real columns through the saved login and map each one by its exact name ("Map Each Column Manually"), or use "Map Automatically" when the incoming fields are named exactly like the columns. A step that updates rows also names the column to match on.',
      };

      if (empty) {
        wantsDefinition.add(node);
        add({
          kind: "unfilled", workflow: where, steps: [node.name],
          problem: `In the step "${step}", the column mapping (${path}) is empty: it would write nothing.`,
          kai:
            `In "${node.name}", ${path} maps no columns, so the step would write nothing. ${shown}\n` +
            `Map every column the plan and the job details fill: { "mappingMode": "defineBelow", "value": { "<exact column name>": "={{ ... }}" }, "schema": [one entry per real column] }. ` +
            `If the item that reaches this step has fields named exactly like the columns, use { "mappingMode": "autoMapInputData", "value": {} } ("Map Automatically") instead.`,
          owner:
            `The step "${step}": no columns are mapped, so it would write nothing. ${shown} ` +
            `In n8n: open the workflow, double-click the step, and under "Columns" choose "Map Automatically" (when the incoming fields are named like the columns) or "Map Each Column Manually" and fill in each column.`,
          lesson: mapperLesson,
        });
        continue;
      }
      if (!cols.ok) {
        skipLookup(step, cols.why, `${path} (the mapped columns)`);
        if (needsMatch) {
          add({
            kind: "unfilled", workflow: where, steps: [node.name],
            problem: `The step "${step}" changes existing rows, but no column to match on is named (${path}.matchingColumns).`,
            kai: `"${node.name}" changes existing rows, so it must say which column finds the row: set ${path}.matchingColumns to [ "<exact column name>" ] and map that column in ${path}.value. ${shown}`,
            owner: `The step "${step}" changes existing rows but does not say which column finds the row. In n8n: open the step and choose the "Column to match on".`,
            lesson: mapperLesson,
          });
        }
        continue;
      }
      // A name that differs only in capitals or spaces from exactly one real column: there is no choice to make.
      const fix = (name: string): string | null => {
        const close = real.filter((c) => same(c.name, name) || same(c.value, name));
        return close.length === 1 ? close[0].value : null;
      };
      const unknown: string[] = [];
      for (const name of mapped) {
        if (isReal(name)) continue;
        const right = fix(name);
        if (right && !(right in value)) {
          value[right] = value[name];
          delete value[name];
          report.changed.push(`"${step}": the mapped column "${name}" is really called "${right}" there, and was corrected.`);
        } else unknown.push(name);
      }
      const badMatch: string[] = [];
      matching.forEach((name, i) => {
        if (isReal(name)) return;
        const right = fix(name);
        if (right) (mapper!.matchingColumns as unknown[])[i] = right;
        else badMatch.push(name);
      });
      if (unknown.length || badMatch.length || needsMatch) {
        wantsDefinition.add(node);
        const what = [
          unknown.length ? `maps ${plural(unknown.length, "the column", "the columns")} ${quote(unknown)}, which ${plural(unknown.length, "does", "do")} not exist there` : "",
          badMatch.length ? `matches rows on ${quote(badMatch)}, which ${plural(badMatch.length, "is", "are")} not ${plural(badMatch.length, "a column", "columns")} there` : "",
          needsMatch ? "changes existing rows but names no column to match on" : "",
        ].filter(Boolean).join(", and ");
        add({
          kind: unknown.length || badMatch.length ? "not_found" : "unfilled", workflow: where, steps: [node.name],
          problem: `The step "${step}" ${what}.`,
          kai:
            `"${node.name}" ${what}. ${shown}\nUse the real column names exactly as written (in ${path}.value, ${path}.schema and ${path}.matchingColumns). ` +
            (self && makesPart ? makesPart : `If the plan needs a column that is not there, keep it and say so under "uncertain": the owner must add that column.`),
          owner:
            `The step "${step}" ${what}. ${shown} In n8n: open the workflow, double-click the step and map to the real columns under "Columns"` +
            `${needsMatch || badMatch.length ? ', and choose the "Column to match on"' : ""}. If a column the workflow needs is missing, add it in the app first.`,
          lesson: mapperLesson,
        });
      } else {
        report.confirmed.push(`"${step}": ${mapped.length ? `the ${mapped.length} mapped ${plural(mapped.length, "column", "columns")} exist` : "the column to match on exists"} there (read ${via}).`);
      }
    }

    // Stand-ins anywhere else in the step: no list to fill them from.
    for (const f of placeholderFields(node)) {
      if (covered.has(f.path)) continue;
      // The office's own secret is filled in when the workflow is sent to n8n: nothing for anyone to do.
      if (opts.secret && f.found.startsWith(GENERATED_SECRET_STANDIN)) continue;
      // A stand-in inside a setting the step does not have is already reported as a wrong setting name.
      if ((unknownSettings.get(node) ?? []).some((s) => f.path === s || f.path.startsWith(`${s}.`) || f.path.startsWith(`${s}[`))) continue;
      const note = f.empty ? "" : (build.uncertain.find((u) => u.includes(f.found)) ?? "");
      add({
        kind: "unfilled", workflow: where, steps: [node.name],
        problem: f.empty ? `In the step "${step}", ${f.path} is empty.` : `In the step "${step}", ${f.path} still holds the stand-in "${f.found}".`,
        kai: null,
        owner:
          (f.empty
            ? `The step "${step}": "${f.path}" is empty. `
            : `The step "${step}": "${f.path}" still holds the stand-in "${f.found}". The office was not told this value and cannot look it up. `) +
          `In n8n: open the workflow, double-click the step "${step}", find that field and put in the real value.` +
          (note ? ` Kai's note: ${note}` : ""),
      });
    }
  }
  for (const g of notLooked.values()) {
    const shown = g.fields.slice(0, 3).join(", ") + (g.fields.length > 3 ? `, and ${g.fields.length - 3} more` : "");
    report.notChecked.push(`"${g.step}": ${g.fields.length} ${plural(g.fields.length, "value", "values")} could not be looked up (${shown}): ${g.reason}.`);
  }
  if (noWay.length) {
    const steps = [...new Set(noWay.map((x) => x.step))];
    report.notChecked.push(
      `${noWay.length} ${plural(noWay.length, "value", "values")} of ${plural(steps.length, "the step", "the steps")} ${quote(steps.slice(0, 3))}${steps.length > 3 ? ` and ${steps.length - 3} more` : ""} ` +
      `could not be looked up (for example ${noWay[0].field}): ${plural(steps.length, "it takes", "they take")} no login, and ${NO_WAY}.`,
    );
  }
  if (asked >= max) report.notChecked.push(`Only the first ${max} real lists were read; anything after that was not looked up.`);
  for (const [what, steps] of waiting) report.later.push(`${what.charAt(0).toUpperCase()}${what.slice(1)} (${plural(steps.length, "the step", "the steps")} ${quote(steps)} ${plural(steps.length, "uses", "use")} it).`);

  // The exact definitions Kai needs for what was found (not the whole build's).
  const sent = new Set<string>();
  let room = 45_000;
  for (const { where, node } of all) {
    const d = defOf(node);
    if (!wantsDefinition.has(node) || !d || sent.has(d.text)) continue;
    const text = d.text.slice(0, 16_000);
    if (text.length > room) continue;
    room -= text.length;
    sent.add(d.text);
    report.definitions.push({ step: label(where, node.name), text });
  }
  return report;
}

/** What goes back to Kai: only the items he can settle with real facts. */
export function itemsForKai(report: HandoverReport): HandoverItem[] {
  return report.items.filter((i) => i.kai !== null);
}

/** One line for the status bar and the history. */
export function handoverSummary(report: HandoverReport, final: boolean): string {
  const kai = itemsForKai(report).length;
  if (!final) return `Checked all ${report.steps} steps: ${kai} ${plural(kai, "thing", "things")} to fill in from your n8n. Filling ${plural(kai, "it", "them")} in now.`;
  const open = report.items.length;
  const base = `Checked all ${report.steps} steps${report.live ? " against your n8n" : " (your n8n was not asked)"}`;
  const did = report.changed.length + report.confirmed.length;
  // What the office makes itself when the workflow is saved (a data table the build declares) is said, so "nothing left" is not read as "all there".
  const later = report.later.length ? ` The office makes ${report.later.length} ${plural(report.later.length, "thing", "things")} itself when you save the workflow to n8n.` : "";
  return `${base}: ${did ? `${did} ${plural(did, "value", "values")} confirmed or filled in. ` : ""}${open === 0 ? "Nothing is left for you." : `${open} ${plural(open, "thing is", "things are")} on your "You must do this" list.`}${later}`;
}

/** The owner's list, as numbered plain-English steps. */
export function ownerList(report: HandoverReport): string[] {
  return report.items.map((i) => i.owner);
}

/**
 * A copy of a workflow (or a whole build) with the job's secret where Kai
 * wrote the stand-in. Used only where the workflow leaves the office: sent to
 * n8n, or written into the job's folder. The stored build keeps the stand-in.
 */
export function withSecret<T>(value: T, secret: string | null | undefined): T {
  if (!secret || value == null) return value;
  // A secret is letters and numbers only (older jobs: base64url text): neither needs escaping inside JSON.
  return JSON.parse(JSON.stringify(value).split(GENERATED_SECRET_STANDIN).join(secret)) as T;
}

/** Where the job's webhooks are reached and how the secret is sent. `access` null: the secret is not shown. */
export function renderAddressesMd(report: HandoverReport, access: { baseUrl: string; secret: string | null } | null): string[] {
  if (!access || report.addresses.length === 0) return [];
  return [
    "### Address to paste into the calling app",
    ...report.addresses.map((a) => {
      const header = a.secret?.sentAs === "header" && access.secret ? ` Send the header \`${a.secret.name}: ${access.secret}\` with every call.` : "";
      const secret = a.secret?.sentAs === "query" ? " The part after the question mark is this job's secret: keep it private." : "";
      return `- "${a.step}" (${a.method}): \`${webhookUrl(a, access.baseUrl, access.secret)}\`${secret}${header} It answers once the workflow is switched on in n8n.`;
    }),
    "",
  ];
}

/** The report as a section of Kai's build notes. */
export function renderHandoverMd(report: HandoverReport, access: { baseUrl: string; secret: string | null } | null = null): string {
  const owner = ownerList(report);
  return [
    "## Kai's check of every step",
    "",
    `${report.steps} steps checked${report.live ? " against your n8n" : ". Your n8n was not asked, so only the build itself was checked"}.`,
    "",
    "### You must do this",
    owner.length ? owner.map((o, i) => `${i + 1}. ${o}`).join("\n") : "_Nothing. Every value, login and name is filled in._",
    "",
    ...renderAddressesMd(report, access),
    ...(report.later.length ? ["### The office does this when you save the workflow to n8n", ...report.later.map((c) => `- ${c}`), ""] : []),
    ...(report.changed.length ? ["### Filled in by the check", ...report.changed.map((c) => `- ${c}`), ""] : []),
    ...(report.confirmed.length ? ["### Confirmed in your real accounts", ...report.confirmed.slice(0, 40).map((c) => `- ${c}`), ...(report.confirmed.length > 40 ? [`- ... and ${report.confirmed.length - 40} more`] : []), ""] : []),
    ...(report.notChecked.length ? ["### Could not be checked", ...report.notChecked.map((c) => `- ${c}`), ""] : []),
  ].join("\n");
}

/** you-must-do-this.md: the list alone, for the job's folder. */
export function renderOwnerListMd(report: HandoverReport, workflowName: string, access: { baseUrl: string; secret: string | null } | null = null): string {
  const owner = ownerList(report);
  return [
    `# You must do this: ${workflowName}`,
    "",
    owner.length
      ? "These are the things the office could not do for you. Each one says where to click."
      : "Nothing. Kai's check found every value, login and name filled in.",
    "",
    ...owner.map((o, i) => `${i + 1}. ${o}`),
    "",
    ...renderAddressesMd(report, access),
    ...(report.later.length ? ["## The office does this when you save the workflow to n8n", ...report.later.map((c) => `- ${c}`), ""] : []),
    ...(report.notChecked.length ? ["## Could not be checked", ...report.notChecked.map((c) => `- ${c}`), ""] : []),
  ].join("\n");
}

/** The block of Kai's input for a pass that fills in what the check found. */
export function handoverForKai(report: HandoverReport): string {
  const mine = itemsForKai(report);
  const alsoOpen = report.items.filter((i) => i.kai === null && i.kind === "unfilled");
  return [
    "## Your check of every step found these. Fix each one and change nothing else",
    "The lists below were read from the owner's real accounts just now. Use them exactly; never invent an ID, a name or a login.",
    "",
    ...mine.map((i, n) => `${n + 1}. ${i.kai}`),
    "",
    ...(alsoOpen.length
      ? [
          "## Still not filled in",
          "Fill each of these ONLY if the job details in your input state the value. Otherwise leave the stand-in exactly as it is: it goes on the owner's list.",
          ...alsoOpen.map((i) => `- ${i.problem}`),
          "",
        ]
      : []),
    ...(report.definitions.length
      ? ["## Exact definitions of the steps concerned (from the owner's n8n)", ...report.definitions.map((d) => `### For the step "${d.step}"\n${d.text}`), ""]
      : []),
  ].join("\n");
}
