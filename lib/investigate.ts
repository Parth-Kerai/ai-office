import { maskPersonal } from "./mask";
import { checkHandover, type HandoverKind, type HandoverTools } from "./handover/check";
import { hasDefinition, kindsIn, parseDefinition, splitDefinitions } from "./handover/definition";
import type { N8nExecution, N8nWorkflowInput } from "./n8n-client";
import type { Build } from "./schemas/team";
import { plainField } from "./self-fix/explain";
import { SETUP_PREFIX } from "./test-run";

/**
 * The investigation of ONE step after a run went wrong there (the owner's
 * rule of 2026-11-15: "investigate like an expert, never guess").
 *
 * It reads four things and reports them as plain facts:
 *  1. the real run: which fields the step's settings read, and whether the
 *     item it received (or the step it reads from) really had them;
 *  2. the step's settings as they ran, with values that came from the run's
 *     own data put in where they are one plain field;
 *  3. n8n's definition of exactly that kind of step: do its setting names
 *     exist, does n8n's own check of the step pass;
 *  4. the real data in the connected app, read through the step's own saved
 *     login: is the login a real one, does the channel, database, sheet or
 *     field the step points at exist there, do the mapped columns exist, and
 *     what the login can see instead.
 *
 * It is free and read-only. Parts 3 and 4 are Kai's check of every step
 * (lib/handover/check.ts) run on this one step as it ran, so nothing here
 * knows any app and no rule exists twice. It never fails: what could not be
 * read is listed under `notChecked`. It decides nothing: Rosa (a job's test)
 * or Hana (a card) explains the cause from these facts.
 */

export interface Finding {
  kind: HandoverKind | "would_change";
  /** What is wrong at the step, in one sentence. */
  problem: string;
  /** What the builder can do about it, with the real lists. Null: not for the builder. */
  forBuilder: string | null;
  /** The exact clicks for the owner. */
  forOwner: string;
  /** The step points at one thing its login does not show. `fromRun`: the value came from this run's data, not from the build. */
  missing?: {
    path: string; value: string; name: string; login: string; sees: string[]; fromRun: boolean;
    /** The same login does show something else this step points at: the account is evidently the right one. */
    loginSeesRest: boolean;
  };
}

export interface Investigation {
  step: string;
  /** True when n8n was asked (the definition and the real account). False: only the run itself was read. */
  live: boolean;
  /** What was read and what it showed. */
  facts: string[];
  findings: Finding[];
  notChecked: string[];
  /** n8n's exact definition of this kind of step (cut for length), or null. */
  definition: string | null;
}

type Node = N8nWorkflowInput["nodes"][number] & { name?: string; type?: string; typeVersion?: number; parameters?: Record<string, unknown>; credentials?: Record<string, { id?: string; name?: string }>; disabled?: boolean };
type RunData = NonNullable<NonNullable<NonNullable<N8nExecution["data"]>["resultData"]>["runData"]>;
type Conns = Record<string, { main?: Array<Array<{ node?: string }> | null> }>;
type Item = Record<string, unknown>;

const isObject = (v: unknown): v is Item => !!v && typeof v === "object" && !Array.isArray(v);
const loose = (s: string) => s.replace(/[\s_-]+/g, "").toLowerCase();
const quote = (names: string[], max = 14) => names.slice(0, max).map((n) => `"${n}"`).join(", ") + (names.length > max ? `, and ${names.length - max} more` : "");

function firstItem(runData: RunData, name: string, branch?: number): Item | undefined {
  for (const run of runData[name] ?? []) {
    for (const [i, items] of (run.data?.main ?? []).entries()) {
      if (branch !== undefined && i !== branch) continue;
      const item = (items ?? [])[0];
      if (item?.json) return item.json;
    }
  }
  return undefined;
}

/** The first item a step received in the run: what one of the steps feeding it put out towards it. */
export function receivedItem(wf: N8nWorkflowInput, runData: RunData, step: string): Item | undefined {
  for (const [from, outs] of Object.entries((wf.connections ?? {}) as Conns)) {
    for (const [branch, targets] of (outs.main ?? []).entries()) {
      if (!(targets ?? []).some((t) => t?.node === step)) continue;
      const item = firstItem(runData, from, branch);
      if (item) return item;
    }
  }
  return undefined;
}

// ---------- 1. the fields the step reads, against what the run really had ----------

export interface FieldRead {
  /** Null: the item the step received (`$json`). Otherwise the step it reads from by name. */
  from: string | null;
  path: string[];
  /** The expression itself allows for the field being absent ("x ? a : b", "x || y", "!!x"): a missing field is then usually meant. */
  guarded: boolean;
}

const PATH = String.raw`((?:\.[A-Za-z_$][\w$]*|\[\s*(?:'[^'\]]+'|"[^"\]]+")\s*\])+)`;
const READS: Array<{ re: RegExp; from: (m: RegExpExecArray) => string | null; path: (m: RegExpExecArray) => string }> = [
  { re: new RegExp(String.raw`\$json${PATH}`, "g"), from: () => null, path: (m) => m[1] },
  // $('Step').item.json.x, $('Step').first().json.x, $('Step').last().json.x
  { re: new RegExp(String.raw`\$\(\s*(?:'([^']+)'|"([^"]+)")\s*\)\s*\.(?:item|first\(\)|last\(\))\s*\.json${PATH}`, "g"), from: (m) => m[1] ?? m[2], path: (m) => m[3] },
  // $node["Step"].json.x
  { re: new RegExp(String.raw`\$node\[\s*(?:'([^']+)'|"([^"]+)")\s*\]\s*\.json${PATH}`, "g"), from: (m) => m[1] ?? m[2], path: (m) => m[3] },
];

/** Every field a step's settings read in an expression: from the item it received, or from another step by name. */
export function fieldReads(parameters: unknown): FieldRead[] {
  const out = new Map<string, FieldRead>();
  const scan = (text: string) => {
    for (const r of READS) {
      for (const m of text.matchAll(r.re)) {
        const path = [...r.path(m as RegExpExecArray).matchAll(/\.([A-Za-z_$][\w$]*)|\[\s*['"]([^'"\]]+)['"]\s*\]/g)].map((k) => k[1] ?? k[2]);
        // "$json.name.trim()": the last part is something done to the value, not a field.
        if (text.slice((m.index ?? 0) + m[0].length).trimStart().startsWith("(")) path.pop();
        if (path.at(-1) === "length") path.pop();
        if (path.length === 0) continue;
        const before = text.slice(0, m.index ?? 0).trimEnd();
        const after = text.slice((m.index ?? 0) + m[0].length).trimStart();
        const guarded = /^(\?|\|\||&&)/.test(after) || /(!|\|\||&&|\?\?)$/.test(before);
        const from = r.from(m as RegExpExecArray);
        const key = `${from ?? ""}|${path.join(".")}`;
        // Read once without a fallback is enough to count as needed.
        out.set(key, { from, path, guarded: guarded && (out.get(key)?.guarded ?? true) });
      }
    }
  };
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      if (v.trim().startsWith("=")) scan(v); // only expressions: plain text and code are not read
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (isObject(v)) Object.values(v).forEach(walk);
  };
  walk(parameters);
  return [...out.values()];
}

/** What the run shows about the fields a step reads. Field names only, never their values. */
export function fieldFacts(wf: N8nWorkflowInput, ex: N8nExecution | null, step: string): string[] {
  const node = (wf.nodes as Node[]).find((n) => n.name === step);
  const runData = (ex?.data?.resultData?.runData ?? {}) as RunData;
  if (!node || !ex) return [];
  const received = receivedItem(wf, runData, step);
  const facts: string[] = [];
  const there: string[] = [];
  /** Absent, but the expression itself allows for that. */
  const allowed: string[] = [];
  for (const read of fieldReads(node.parameters)) {
    const shown = read.path.join(".");
    const source = read.from === null ? "the item it received" : `the step "${read.from}"`;
    const item = read.from === null ? received : firstItem(runData, read.from);
    if (!item) {
      if (read.from !== null) facts.push(`The step reads the field "${shown}" from the step "${read.from}", which ${runData[read.from] ? "put out no item" : "did not run"} in this run.`);
      else if (!facts.some((f) => f.startsWith("The step received no item"))) facts.push("The step received no item in this run, so the fields it reads had nothing to read from.");
      continue;
    }
    let at: unknown = item;
    let missingAt = -1;
    for (const [i, key] of read.path.entries()) {
      if (!isObject(at) || !(key in at)) {
        missingAt = i;
        break;
      }
      at = at[key];
    }
    if (missingAt < 0) {
      there.push(shown);
      continue;
    }
    const key = read.path[missingAt];
    const keys = isObject(at) ? Object.keys(at) : [];
    const near = keys.filter((k) => loose(k) === loose(key));
    const where = missingAt === 0 ? source : `"${read.path.slice(0, missingAt).join(".")}" in ${source}`;
    if (read.guarded && near.length === 0) {
      allowed.push(shown);
      continue;
    }
    facts.push(
      `The step reads the field "${shown}" from ${source}, but in this run ${where} had no field "${key}".` +
        (near.length ? ` It has ${quote(near)}, which differs only in capitals, spaces or underscores.` : keys.length ? ` Its fields: ${quote(keys)}.` : isObject(at) ? " It had no fields at all." : " What is there is not a group of fields."),
    );
  }
  if (allowed.length) facts.push(`Not in this run's item, but the step's own expression allows for that (it has a fallback): ${quote(allowed)}.`);
  if (there.length) facts.unshift(`In this run the item really had ${there.length === 1 ? "the field" : "these fields"} the step reads: ${quote(there, 20)}.`);
  return facts;
}

// ---------- 2. the step as it ran ----------

/**
 * A copy of the step in which a chooser (the setting that says WHICH channel, sheet, database... the step works on)
 * that takes its value from one plain field of the received item (`={{ $json.a.b }}`) holds that run's value, so the
 * thing the run really pointed at can be looked up. Other settings keep their expressions: what a person typed into a
 * form is not something to look up, and is not shown.
 */
function asItRan(node: Node, received: Item | undefined): { node: Node; fromRun: Array<{ at: string; value: string }>; formulas: string[] } {
  const fromRun: Array<{ at: string; value: string }> = [];
  /** Choosers whose value is worked out by more than one plain field: what they pointed at in the run is not known. */
  const formulas: string[] = [];
  const walk = (v: unknown, at: string): unknown => {
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${at}[${i}]`));
    if (!isObject(v)) return v;
    if (v.__rl === true && typeof v.value === "string") {
      const field = plainField(v.value, received);
      if (field.found && (typeof field.value === "string" || typeof field.value === "number") && String(field.value).trim() !== "") {
        fromRun.push({ at, value: String(field.value) });
        return { ...v, value: String(field.value) };
      }
      if (v.value.trim().startsWith("=")) formulas.push(at);
      return v;
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, at ? `${at}.${k}` : k)]));
  };
  return { node: { ...node, parameters: walk(node.parameters ?? {}, "") as Record<string, unknown> }, fromRun, formulas };
}

// ---------- which kind of step it is ----------

const fixed = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && !v.trim().startsWith("=");
const plain = (s: string) => s.replace(/_/g, "").toLowerCase();

/**
 * n8n does not store a setting that is left at its default. A step made or saved in n8n's editor therefore often
 * does not say which kind of step it is (its "resource" and "operation"), and without that n8n gives no definition.
 * The kind is worked out from what the step does say: the kinds n8n lists for the step type, narrowed to the ones
 * whose definition has every setting the step uses. Only when exactly one fits is it taken; otherwise it is said
 * that the kind is not known. Nothing here knows any app. A build of Kai's always names both, so this only ever
 * runs for a workflow as it is in n8n.
 */
export async function workOutKind(node: Node, tools: HandoverTools): Promise<{ node: Node; fact?: string; notChecked?: string }> {
  const p = node.parameters ?? {};
  if ((fixed(p.resource) && fixed(p.operation)) || typeof node.type !== "string") return { node };
  const version = node.typeVersion === undefined ? undefined : String(node.typeVersion);
  try {
    const whole = await tools.nodeDefinitions([{ nodeId: node.type, version }]);
    if (hasDefinition(whole, node.type)) return { node }; // a step type that has one kind only
    const listed = kindsIn(whole).filter((k) => (!fixed(p.resource) || plain(k.resource) === plain(p.resource)) && (!fixed(p.operation) || plain(k.operation) === plain(p.operation)));
    if (listed.length === 0) return { node };
    const used = Object.keys(p).filter((k) => k !== "resource" && k !== "operation");
    const fits: Array<{ resource: string; operation: string }> = [];
    for (let i = 0; i < listed.length && i < 30; i += 10) {
      const text = await tools.nodeDefinitions(listed.slice(i, i + 10).map((k) => ({ nodeId: node.type!, resource: k.resource, operation: k.operation, version })));
      for (const part of splitDefinitions(text)) {
        const def = parseDefinition(part);
        // The values exactly as n8n writes them in a step ("appendOrUpdate", not "append_or_update") are in the definition itself.
        if (def.parsed && def.pinned.resource && def.pinned.operation && used.every((k) => def.settings.includes(k)) && !fits.some((f) => f.resource === def.pinned.resource && f.operation === def.pinned.operation)) {
          fits.push({ resource: def.pinned.resource, operation: def.pinned.operation });
        }
      }
    }
    if (fits.length !== 1) {
      return {
        node,
        notChecked:
          "The step does not say which kind of step it is (n8n does not store a setting that is left at its default)" +
          (fits.length > 1 ? `, and its other settings fit ${fits.length} kinds (${fits.slice(0, 6).map((f) => `${f.resource} / ${f.operation}`).join(", ")}).` : ", and its other settings fit none of the kinds n8n lists.") +
          " So its definition, its setting names and what it points at could not be checked.",
      };
    }
    return {
      node: { ...node, parameters: { resource: fits[0].resource, operation: fits[0].operation, ...p } },
      fact: `The step does not store which kind of step it is (n8n leaves out a setting that is at its default). From its other settings it is "${fits[0].resource} / ${fits[0].operation}", and it was checked as that.`,
    };
  } catch {
    return { node };
  }
}

/** What differs between a step as a run saw it and the step as it is now. Settings n8n dropped since (left at their default) do not count. */
function changedSince(then: Node | undefined, now: Node): string | null {
  if (!then) return null;
  const login = (n: Node) => JSON.stringify(Object.entries(n.credentials ?? {}).map(([type, c]) => [type, c?.id ?? c?.name ?? ""]).sort());
  const a = then.parameters ?? {};
  const b = now.parameters ?? {};
  const settings = Object.keys(b).filter((k) => !(k in a) || JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  const parts = [login(then) !== login(now) ? "its saved login" : "", settings.length ? `its settings (${settings.slice(0, 6).join(", ")})` : ""].filter(Boolean);
  return parts.length ? parts.join(" and ") : null;
}

// ---------- the investigation ----------

export async function investigateStep(
  input: {
    /** The workflow as it ran (for a job's test: the [TEST] copy). */
    workflow: N8nWorkflowInput;
    step: string;
    execution: N8nExecution | null;
    /** The same workflow as it was built, when the run was of a copy: a step the copy changed for safety is said so. */
    original?: N8nWorkflowInput | null;
    /** The workflow as n8n kept it with the run, when the run is an older one: a step changed since is said so. */
    asItRan?: N8nWorkflowInput | null;
  },
  tools: HandoverTools | null,
  opts: { maxLookups?: number } = {},
): Promise<Investigation> {
  const inv: Investigation = { step: input.step, live: false, facts: [], findings: [], notChecked: [], definition: null };
  const node = (input.workflow.nodes as Node[]).find((n) => n.name === input.step);
  if (!node || typeof node.type !== "string") {
    inv.notChecked.push(`The step "${input.step}" is not in the workflow that ran, so it could not be checked.`);
    return inv;
  }
  const runData = (input.execution?.data?.resultData?.runData ?? {}) as RunData;
  const received = receivedItem(input.workflow, runData, input.step);

  // 1. the run
  inv.facts.push(...fieldFacts(input.workflow, input.execution, input.step));
  // The wrong name is often not at the step where it shows: any other step of this run that reads a field which is
  // there only under a look-alike name (other capitals, spaces or underscores) is named too.
  const elsewhere: string[] = [];
  for (const other of input.workflow.nodes as Node[]) {
    if (!other.name || other.name === input.step || other.name.startsWith(SETUP_PREFIX) || !runData[other.name]) continue;
    for (const f of fieldFacts(input.workflow, input.execution, other.name)) {
      if (f.includes("differs only in capitals")) elsewhere.push(`Elsewhere in this run, at the step "${other.name}": ${f.replace(/^The step reads/, "it reads")}`);
    }
  }
  inv.facts.push(...elsewhere.slice(0, 4));

  // A step the copy changed for safety is not the step as built: what is checked below is what really ran.
  const built = (input.original?.nodes as Node[] | undefined)?.find((n) => n.name === input.step);
  if (built && JSON.stringify([built.parameters, built.credentials ?? null]) !== JSON.stringify([node.parameters, node.credentials ?? null])) {
    inv.facts.push("In the [TEST] copy this step is set up differently from the build (the copy points it at your test place, your test channel or your own address). What was checked is the step as it ran in the copy.");
  }

  // An older run: the step may have been changed in n8n since. What is checked below is the step as it is now.
  const since = changedSince((input.asItRan?.nodes as Node[] | undefined)?.find((n) => n.name === input.step), node);
  if (since) inv.facts.push(`The step was changed in n8n after this run (${since}). The run shows the step as it was then; what was checked against n8n and the real account is the step as it is now.`);

  // 2. the step as it ran
  const ran = asItRan(node, received);
  for (const r of ran.fromRun.slice(0, 6)) inv.facts.push(`In this run "${r.at}" was "${r.value}" (taken from the item the step received).`);
  // Never a guess: a chooser whose value is worked out by more than one plain field was not looked up, and that is said.
  for (const at of ran.formulas.slice(0, 6)) inv.notChecked.push(`"${at}" takes its value from a formula, so what it pointed at in this run could not be looked up.`);

  if (!tools) {
    inv.notChecked.push("Your n8n was not asked (N8N_MCP_TOKEN is not set in .env), so the step's definition and the real data in the connected app were not read.");
    return clean(inv);
  }

  // Which kind of step it is, when the step itself does not say (a workflow saved in n8n's editor).
  const kind = await workOutKind(ran.node, tools);
  if (kind.fact) inv.facts.push(kind.fact);
  if (kind.notChecked) inv.notChecked.push(kind.notChecked);

  // 3 and 4. n8n's definition of the step, and the real account through the step's own login: Kai's check, on this one step.
  const one = {
    summary: "", credentialPlaceholders: [], uncertain: [], errorWorkflow: null,
    workflow: { name: "one step", nodes: [{ ...kind.node, disabled: false }], connections: {}, settings: {} },
  } as unknown as Build;
  try {
    // "not judged": this looks at one step of a workflow that is already in n8n. Which workflow uses a thing n8n keeps is not its question.
    const report = await checkHandover(one, tools, { maxLookups: opts.maxLookups ?? 12, owns: "not judged", onDefinition: (_v, text) => { inv.definition = text.slice(0, 7_000); } });
    inv.live = report.live;
    const login = Object.values(node.credentials ?? {})[0]?.name;
    const kinds = new Set(report.items.map((i) => i.kind));
    if (report.live) {
      if (login && !kinds.has("login") && !report.changed.some((c) => c.includes("saved login"))) inv.facts.push(`The step signs in with "${login}", which is one of your saved logins in n8n.`);
      if (inv.definition) {
        inv.facts.push("n8n's definition of exactly this kind of step was read.");
        if (!kinds.has("setting")) inv.facts.push("Every setting the step has exists in that definition.");
      }
      if (!kinds.has("n8n_check") && !report.notChecked.some((n) => n.includes("n8n's own check"))) inv.facts.push("n8n's own check of the step's settings passes.");
    }
    const confirmed = report.confirmed.map((c) => c.replace(/^"[^"]+": /, ""));
    inv.facts.push(...confirmed);
    // Another thing this step points at (one of its own top-level choosers, like the file a tab is in) was found through the same login.
    const seesRest = confirmed.some((c) => /^\w+ "[^"]*" exists \(read through/.test(c));
    // What the check would settle by itself is a difference between the step as it ran and what is right.
    for (const c of report.changed) {
      inv.findings.push({ kind: "would_change", problem: `The step ran with something the check would correct: ${c}`, forBuilder: `Correct this in the step "${input.step}": ${c}`, forOwner: `In n8n: open the workflow, double-click the step "${input.step}" and correct it: ${c}` });
    }
    for (const i of report.items) {
      inv.findings.push({
        kind: i.kind, problem: i.problem, forBuilder: i.kai, forOwner: i.owner,
        ...(i.missing ? { missing: { ...i.missing, fromRun: ran.fromRun.some((r) => r.value === i.missing!.value), loginSeesRest: seesRest } } : {}),
      });
    }
    inv.notChecked.push(...report.notChecked);
  } catch (err) {
    inv.notChecked.push(`The check against your n8n stopped early (${err instanceof Error ? err.message.slice(0, 200) : "error"}), so the step's definition and the real data were not read.`);
  }
  return clean(inv);
}

/** Personal details never leave in a fact: names of fields and of things in the account do, values of people do not. */
function clean(inv: Investigation): Investigation {
  const mask = (s: string) => maskPersonal(s);
  return {
    ...inv,
    facts: inv.facts.map(mask),
    notChecked: inv.notChecked.map(mask),
    findings: inv.findings.map((f) => ({ ...f, problem: mask(f.problem), forBuilder: f.forBuilder === null ? null : mask(f.forBuilder), forOwner: mask(f.forOwner) })),
  };
}

/** The investigation as plain lines, for the owner's report. */
export function investigationLines(inv: Investigation): string[] {
  return [
    ...inv.facts,
    ...inv.findings.map((f) => `Found: ${f.problem}`),
    ...inv.notChecked.map((n) => `Could not be checked: ${n}`),
  ];
}

/** The investigation as a block of an agent's input: the facts, what was found (with the real lists), what could not be read, and the definition. */
export function investigationBlock(inv: Investigation, reader: "explainer" | "builder"): string {
  const lines = [
    inv.live
      ? `The office checked the step "${inv.step}" just now: the run itself, n8n's definition of this kind of step, and the real data in the connected app, read through the step's own login. These are facts, not guesses.`
      : `The office read the run for the step "${inv.step}". Your n8n could not be asked, so the definition and the real data in the app are NOT known: do not assume them.`,
    inv.facts.length ? `Facts:\n${inv.facts.map((f) => `- ${f}`).join("\n")}` : "Facts: none beyond the evidence above.",
    inv.findings.length
      ? `Found wrong at this step:\n${inv.findings.map((f) => `- ${f.problem}${reader === "builder" && f.forBuilder ? `\n  What to do: ${f.forBuilder}` : reader === "explainer" ? `\n  If the builder can settle it: ${f.forBuilder ?? "no, the builder cannot"}\n  If only the owner can: ${f.forOwner}` : ""}`).join("\n")}`
      : inv.live ? "Found wrong at this step: nothing. Its login, its setting names and what it points at are in order, so look for the cause in the data it received or in an earlier step." : "",
    inv.notChecked.length ? `Could not be checked (say so instead of guessing):\n${inv.notChecked.map((n) => `- ${n}`).join("\n")}` : "",
    inv.definition ? `n8n's definition of this kind of step:\n${inv.definition}` : "",
  ];
  return lines.filter(Boolean).join("\n\n");
}

/**
 * What only the owner can do, read from the facts alone (no AI): the app said
 * "not found" or "not allowed", and the thing the step points at is not among
 * what its login can see. The builder cannot settle that: he was already
 * given the real list by his own check. It is a wrong account or workspace
 * behind the login, or the thing is not shared with it. Null when the facts
 * do not show that (for example when the value came from the run's data).
 */
export function ownerStepsFromFacts(
  e: { kind: string; category: string; step: string | null; error: string | null },
  inv: Investigation | null,
  /** The office's own test place for this run (the test spreadsheet): when THAT is what the login cannot see, the fix is in the office's settings, not in the workflow or the account. */
  testPlace?: { id: string; setting: string } | null,
): string[] | null {
  if (!inv || e.kind !== "error" || !["wrong_resource", "access"].includes(e.category)) return null;
  const f = inv.findings.find((x) => x.missing && !x.missing.fromRun);
  if (!f?.missing) return null;
  const m = f.missing;
  if (testPlace && m.value === testPlace.id) {
    return [
      `In the [TEST] copy the step "${e.step}" writes to your test spreadsheet, not to the real one. The app answered: ${e.error}`,
      `The office was told to use the test spreadsheet with the ID "${testPlace.id}" (${testPlace.setting} in .env). Through the login "${m.login}" no spreadsheet with that ID can be seen.`,
      `Open your test spreadsheet in the browser and copy its ID from the address (the long part between "/d/" and "/edit"). Then run: notepad .env, put that ID after ${testPlace.setting}=, save, and start the app again.`,
      `If the ID is right: the spreadsheet must belong to, or be shared with, the Google account behind the login "${m.login}" (in n8n: left menu "Credentials", open "${m.login}").`,
      'Then press "Test and fix" again.',
    ];
  }
  if (m.loginSeesRest) {
    // The login reaches the rest of what the step uses: the account is right, the thing itself is not there under that name.
    return [
      `The step "${e.step}" points at "${m.name}", and the app answered: ${e.error}`,
      `Through its login "${m.login}" the office can see ${m.sees.length ? quote(m.sees, 8) : "nothing"}. "${m.name}" is not among them.`,
      `The same login does show the rest of what this step uses, so the account is the right one: "${m.name}" does not exist there under that name.`,
      `In the app itself: create "${m.name}", or rename the one you mean to exactly that. Or in n8n: open the workflow, double-click the step "${e.step}" and choose one from its list.`,
      'Then press "Test and fix" again.',
    ];
  }
  return [
    `The step "${e.step}" points at "${m.name}", and the app answered: ${e.error}`,
    `Through its login "${m.login}" the office can see ${m.sees.length ? quote(m.sees, 8) : "nothing"}. "${m.name}" is not among them.`,
    `So either the login "${m.login}" is connected to a different account or workspace than the one that has "${m.name}", or "${m.name}" is not shared with that login. In n8n: left menu "Credentials", open "${m.login}" and check which account or workspace it is connected to; reconnect it if it is the wrong one.`,
    `If the account is right: in the app itself, share "${m.name}" with that account (or add the app to it), or create it if it does not exist.`,
    'Then press "Test and fix" again.',
  ];
}
