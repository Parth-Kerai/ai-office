import type { N8nClient, N8nExecution } from "@/lib/n8n-client";

/**
 * "Recent n8n runs" for the wall screens of the 3D office (asked for by the owner, 2026-11-14).
 *
 * Read-only: the newest runs from the owner's n8n (list only, never a run's data) and the names of
 * the workflows they belong to. Nothing here changes n8n, and no AI model is called.
 * What a line says comes from n8n's own status of the run; nothing is guessed.
 */

export type RunState = "ok" | "failed" | "running" | "waiting" | "stopped" | "unknown";

export interface RunLine {
  id: string;
  /** The workflow's name, or a plain note when n8n no longer has that workflow. */
  workflow: string;
  state: RunState;
  startedAt: string | null;
  /** Started by hand in the n8n editor (a test), not by its trigger. */
  manual: boolean;
}

/** What the wall screen shows: the list, and a short note when it could not be read. */
export interface RunsFeed {
  list: RunLine[];
  note: string | null;
}

export const NO_RUNS: RunsFeed = { list: [], note: null };
export const RUN_STATE_LABEL: Record<RunState, string> = { ok: "ok", failed: "failed", running: "running", waiting: "waiting", stopped: "stopped", unknown: "unknown" };
/** How many runs are asked for. The screen shows the newest six. */
export const RUNS_ASKED = 10;

/** n8n's status of a run, in the office's words. Older runs have no status, only "finished". */
export function runState(e: Pick<N8nExecution, "status" | "finished" | "stoppedAt">): RunState {
  switch (e.status) {
    case "success":
      return "ok";
    case "error":
    case "crashed":
      return "failed";
    case "running":
    case "new":
      return "running";
    case "waiting":
      return "waiting";
    case "canceled":
      return "stopped";
    case undefined:
    case "":
      return e.finished === true ? "ok" : e.stoppedAt ? "failed" : "running";
    default:
      return "unknown";
  }
}

/** The runs as lines for the screen, newest first. */
export function runLines(executions: N8nExecution[], names: ReadonlyMap<string, string>): RunLine[] {
  return [...executions]
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""))
    .map((e) => ({
      id: String(e.id),
      workflow: (e.workflowId && names.get(String(e.workflowId))) || "A workflow that is no longer in n8n",
      state: runState(e),
      startedAt: e.startedAt ?? null,
      manual: e.mode === "manual",
    }));
}

const SYDNEY = "Australia/Sydney";
const sydneyDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: SYDNEY }).format(d);

/** When a run started, the way the office says it: the time for today's runs, the date for older ones. */
export function whenLabel(iso: string | null, now: Date): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (sydneyDay(d) === sydneyDay(now)) return new Intl.DateTimeFormat("en-AU", { timeZone: SYDNEY, hour: "numeric", minute: "2-digit", hour12: true }).format(d).toLowerCase();
  return new Intl.DateTimeFormat("en-AU", { timeZone: SYDNEY, day: "numeric", month: "short" }).format(d);
}

// ---------- reading from n8n (the client is handed in, so this is tested with a fake n8n) ----------

/** Kept between requests, so several open tabs do not multiply the calls to n8n. */
export interface RunsMemo {
  at: number;
  lines: RunLine[];
  names: Map<string, string>;
  namesAt: number;
}
export const newRunsMemo = (): RunsMemo => ({ at: 0, lines: [], names: new Map(), namesAt: 0 });

const LIST_FRESH_MS = 30_000; // the list is asked for at most twice a minute
const NAMES_FRESH_MS = 10 * 60_000; // workflow names are read again after ten minutes (a rename shows up then)
const NAMES_RETRY_MS = 60_000; // ...or after a minute, when a run belongs to a workflow not seen before

/** The newest runs in n8n. Two kinds of GET only: the run list, and (now and then) the workflow list for the names. */
export async function readRecentRuns(client: Pick<N8nClient, "listExecutions" | "listWorkflows">, memo: RunsMemo, now = Date.now()): Promise<RunLine[]> {
  if (memo.at > 0 && now - memo.at < LIST_FRESH_MS) return memo.lines;
  const executions = (await client.listExecutions({ limit: RUNS_ASKED })).data ?? [];
  const namesAge = now - memo.namesAt;
  const unknown = executions.some((e) => e.workflowId && !memo.names.has(String(e.workflowId)));
  if (executions.length > 0 && (memo.namesAt === 0 || namesAge > NAMES_FRESH_MS || (unknown && namesAge > NAMES_RETRY_MS))) {
    const names = new Map<string, string>();
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await client.listWorkflows({ limit: 100, cursor });
      for (const w of res.data ?? []) names.set(String(w.id), w.name);
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    memo.names = names;
    memo.namesAt = now;
  }
  memo.lines = runLines(executions, memo.names);
  memo.at = now;
  return memo.lines;
}

// ---------- sample data ----------

const SAMPLE: Array<[string, RunState, number, boolean]> = [
  ["Booking confirmations", "ok", 2, false],
  ["Invoice reminders", "ok", 9, false],
  ["Inbox sorter", "failed", 14, false],
  ["Booking confirmations", "ok", 31, false],
  ["[TEST] Booking confirmations", "ok", 48, true],
  ["Weekly report", "waiting", 75, false],
];

/** Made-up runs for the sample office: the newest started two minutes before `now`. */
export function sampleRuns(now: number): RunsFeed {
  return {
    list: SAMPLE.map(([workflow, state, minutesAgo, manual], i) => ({ id: `sample-${i}`, workflow, state, startedAt: new Date(now - minutesAgo * 60_000).toISOString(), manual })),
    note: null,
  };
}
