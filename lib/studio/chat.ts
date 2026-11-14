import { STAGE_LABEL, type JobStage } from "@/config/agents";
import { isMayaStage } from "@/lib/job-state";

/**
 * The chat inside the 3D office: what the real conversations look like on screen.
 * Pure (no browser, no network), so it is tested. The chats themselves use the office's existing
 * addresses, unchanged: this file only turns their answers into bubbles.
 */

export interface ChatMessage {
  id: number;
  from: "agent" | "owner";
  /** Markdown. */
  text: string;
  /** When it was written (milliseconds). Null when the office does not record it (the agents' chats). */
  at: number | null;
  /** A short line under the bubble, such as "Brief submitted". */
  note?: string;
}

/** One message of Maya's conversation, as `GET /api/jobs/[id]/maya` returns it. */
export interface MayaItem {
  id: number;
  role: "user" | "assistant";
  text: string;
  questions?: string[];
  briefSubmitted?: boolean;
  createdAt: string;
}

/** A stored time as milliseconds. SQLite's own stamps ("2026-11-14 03:12:00") are UTC without saying so. */
export function stampMs(stamp: string | null | undefined): number | null {
  if (!stamp) return null;
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(stamp) ? stamp.replace(" ", "T") + "Z" : stamp;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** Maya's conversation as bubbles: her questions become a numbered list inside her message. */
export function mayaMessages(items: MayaItem[]): ChatMessage[] {
  return items
    .map((m): ChatMessage => {
      const list = (m.questions ?? []).map((q, i) => `${i + 1}. ${q}`).join("\n");
      const text = [m.text.trim(), list].filter(Boolean).join("\n\n");
      return { id: m.id, from: m.role === "user" ? "owner" : "agent", text, at: stampMs(m.createdAt), ...(m.briefSubmitted ? { note: "Brief submitted" } : {}) };
    })
    .filter((m) => m.text || m.note);
}

/** Another agent's conversation as bubbles. The office keeps no time for these in what it sends. */
export function agentMessages(items: Array<{ id: number; role: string; text: string }>): ChatMessage[] {
  return items.filter((m) => m.text.trim()).map((m) => ({ id: m.id, from: m.role === "user" ? "owner" : "agent", text: m.text, at: null }));
}

const SYDNEY = "Australia/Sydney";
const dayOf = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: SYDNEY }).format(new Date(ms));
const timeOf = (ms: number) => new Intl.DateTimeFormat("en-AU", { timeZone: SYDNEY, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(ms)).toLowerCase();

/** The time under a group of messages: the time for today's, the date as well for older ones. Sydney time. */
export function chatTimeLabel(at: number | null, now: number): string {
  if (at === null) return "";
  if (dayOf(at) === dayOf(now)) return timeOf(at);
  return `${new Intl.DateTimeFormat("en-AU", { timeZone: SYDNEY, day: "numeric", month: "short" }).format(new Date(at))}, ${timeOf(at)}`;
}

/** Messages from the same person within five minutes are shown as one group, with one name and one time. */
export function sameGroup(a: ChatMessage | undefined, b: ChatMessage | undefined): boolean {
  if (!a || !b || a.from !== b.from) return false;
  if (a.at === null || b.at === null) return a.at === b.at;
  return Math.abs(b.at - a.at) <= 5 * 60_000;
}

/**
 * Reads a `text/event-stream` answer piece by piece. Feed it each chunk as it arrives;
 * it returns the events that are complete so far. Lines that are not valid events are skipped.
 */
export function sseReader<E>(): (chunk: string) => E[] {
  let buf = "";
  return (chunk) => {
    buf += chunk;
    const out: E[] = [];
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of block.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        try {
          out.push(JSON.parse(line.slice(6)) as E);
        } catch {
          /* a damaged line: skip it, keep the rest */
        }
      }
    }
    return out;
  };
}

/** What Maya's chat is for right now. The same rule as the 2D office's chat bar. */
export type MayaTarget =
  /** No job in focus: the first message starts a new job. */
  | { kind: "new" }
  /** Maya is still talking about this job (intake, or the brief waits for approval). */
  | { kind: "talking"; jobId: string; briefReady: boolean; paused: boolean }
  /** The team has the job: Maya's conversation can be read, not continued. */
  | { kind: "handed"; jobId: string; stageLabel: string };

export function mayaTarget(job: { id: string; stage: string; status: string } | null): MayaTarget {
  if (!job) return { kind: "new" };
  if (isMayaStage(job.stage)) return { kind: "talking", jobId: job.id, briefReady: job.stage === "brief_review", paused: job.status === "paused" };
  return { kind: "handed", jobId: job.id, stageLabel: STAGE_LABEL[job.stage as JobStage] ?? job.stage };
}

/** The cap a paused job is raised to: the next whole dollar, two dollars up (the 2D office's rule). */
export const raisedCap = (capUsd: number) => Math.ceil(capUsd + 2);

// ---------- the jobs board ----------

export interface BoardJob { id: string; title: string; stage: string; status: string; cost_usd: number; cost_cap_usd: number; created_at: string }
export interface BoardRow { id: string; title: string; client: string; stageLabel: string; cost: number; cap: number; done: boolean; paused: boolean; waiting: boolean; active: boolean }

/** Every job for the board: unfinished ones first, newest first inside each half. */
export function boardRows(clients: Array<{ name: string; jobs: BoardJob[] }>, activeId: string | null): BoardRow[] {
  return clients
    .flatMap((c) => c.jobs.map((job) => ({ job, client: c.name })))
    .sort((a, b) => Number(a.job.stage === "done") - Number(b.job.stage === "done") || b.job.created_at.localeCompare(a.job.created_at))
    .map(({ job, client }) => ({
      id: job.id, title: job.title, client, stageLabel: STAGE_LABEL[job.stage as JobStage] ?? job.stage, cost: job.cost_usd, cap: job.cost_cap_usd,
      done: job.stage === "done", paused: job.status === "paused", waiting: job.status === "waiting", active: job.id === activeId,
    }));
}
