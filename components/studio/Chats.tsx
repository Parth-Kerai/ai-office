"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import { agentMessages, mayaMessages, mayaTarget, raisedCap, sseReader, type ChatMessage, type MayaItem } from "@/lib/studio/chat";
import { ChatPanel, type ChatSource } from "./ChatPanel";

/**
 * Where a chat's messages come from.
 * - `SampleChat`: the made-up conversation of the Sample office. Nothing is sent, no AI is used.
 * - `MayaChat` and `AgentChat`: the real chats. They call the same addresses as the 2D office,
 *   in the same order and with the same data, so Maya and the agents behave exactly as before.
 */

type Toast = (message: string, kind?: "ok" | "info" | "bad") => void;

/** The job in focus, as far as a chat needs it. */
export interface ChatJob {
  id: string;
  title: string;
  stage: string;
  status: string;
  cost_cap_usd: number;
}

async function postJson(url: string, body?: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
  if (!res.ok) throw new Error(data.error ?? `The office answered with an error (HTTP ${res.status}).`);
  return data;
}

/** Reads an answer that arrives piece by piece. */
async function readEvents<E>(res: Response, onEvent: (e: E) => void) {
  const read = sseReader<E>();
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const e of read(value)) onEvent(e);
  }
}

const say = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ---------- Maya: the real main chat ----------

type MayaStreamEvent = { type: "text"; delta: string } | { type: "retry" } | { type: "error"; message: string } | { type: string };

export function MayaChat({
  job, now, onToast, onBusy, onJobCreated, onChanged, onViewBrief, onNewJob,
}: {
  /** The job in focus. Null: no job, so the first message starts a new one. */
  job: ChatJob | null;
  now: number;
  onToast: Toast;
  /** Maya is writing: she types at her desk meanwhile. */
  onBusy: (busy: boolean) => void;
  onJobCreated: (jobId: string) => void;
  /** Something on the server changed (stage, cost, runs): read it again. */
  onChanged: () => void;
  onViewBrief: () => void;
  onNewJob: () => void;
}) {
  const [items, setItems] = useState<MayaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const sendingTo = useRef<string | null>(null);
  const shown = useRef<string | null>(null);
  const target = mayaTarget(job);
  const jobId = job?.id ?? null;
  shown.current = jobId;

  const loadHistory = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/jobs/${id}/maya`);
      if (res.ok && shown.current === id) setItems(((await res.json()) as { items: MayaItem[] }).items);
    } catch {
      /* offline: keep what is on screen */
    }
  }, []);

  useEffect(() => {
    // A job that was just created by the first message appears here mid-reply: keep the live view.
    if (jobId && jobId === sendingTo.current) return;
    setItems([]);
    setError(null);
    setStreaming(null);
    if (!jobId) return;
    setLoading(true);
    loadHistory(jobId).finally(() => setLoading(false));
  }, [jobId, loadHistory]);

  useEffect(() => onBusy(streaming !== null), [streaming, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);

  async function send(msg: string) {
    if (streaming !== null || target.kind === "handed") return;
    setError(null);
    setStreaming("");
    let id = target.kind === "talking" ? target.jobId : null;
    try {
      if (!id) {
        id = (await postJson("/api/jobs")).jobId as string;
        sendingTo.current = id;
        setItems([]);
        onJobCreated(id);
      }
      sendingTo.current = id;
      setItems((cur) => [...cur, { id: -Date.now(), role: "user", text: msg, createdAt: new Date().toISOString() }]);
      const res = await fetch(`/api/jobs/${id}/maya`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: msg }) });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `The office answered with an error (HTTP ${res.status}).`);
      }
      await readEvents<MayaStreamEvent>(res, (e) => {
        if (e.type === "text") setStreaming((s) => (s ?? "") + (e as { delta: string }).delta);
        else if (e.type === "retry") setStreaming("");
        else if (e.type === "error") setError((e as { message: string }).message);
      });
    } catch (err) {
      setError(say(err));
    } finally {
      setStreaming(null);
      // If another job was opened meanwhile, its own conversation stays on screen.
      if (id && shown.current === id) await loadHistory(id);
      sendingTo.current = null;
      onChanged();
    }
  }

  async function act(what: () => Promise<void>) {
    if (acting) return;
    setActing(true);
    setError(null);
    try {
      await what();
      onChanged();
    } catch (err) {
      setError(say(err));
    } finally {
      setActing(false);
    }
  }
  const approve = () =>
    act(async () => {
      await postJson(`/api/jobs/${jobId}/approve-brief`);
      onToast("Brief approved. The team takes it from here: Arjun starts on the requirements.", "ok");
    });
  const raiseCap = () =>
    act(async () => {
      await postJson(`/api/jobs/${jobId}/cap`, { capUsd: raisedCap(job!.cost_cap_usd) });
      onToast(`Cost cap raised to $${raisedCap(job!.cost_cap_usd).toFixed(2)}. The job can go on.`, "ok");
    });

  const messages = useMemo(() => mayaMessages(items), [items]);
  const busy = streaming !== null;
  const chat: ChatSource = {
    messages, streaming, loading, error, onDismissError: () => setError(null), send,
    empty: {
      title: "Tell Maya what you need…",
      body: "Describe your client's problem in your own words. Maya asks a few questions and writes the brief. Your first message starts a new job.",
      starters: ["A clinic wants appointment reminders", "Sort a shared inbox with AI", "Send invoices from a Google Sheet"],
    },
    placeholder: target.kind === "new" ? "Describe your client's problem to Maya…" : "Reply to Maya…",
  };
  if (target.kind === "talking") {
    chat.quiet = { label: "New job", run: onNewJob };
    if (target.paused) {
      chat.locked = "Paused: this job reached its cost cap.";
      chat.notice = (
        <p className="st-note st-note-card" role="status">
          <span>
            <strong>Paused.</strong> This job reached its ${job!.cost_cap_usd.toFixed(2)} cost cap. Nothing more is spent until you raise it.
          </span>
          <button type="button" className="st-btn" disabled={acting} onClick={raiseCap}>
            Raise cap to ${raisedCap(job!.cost_cap_usd).toFixed(2)}
          </button>
        </p>
      );
    } else if (target.briefReady && !busy) {
      chat.notice = (
        <p className="st-note st-note-ok" role="status">
          <span>
            <strong>Maya&apos;s brief is ready.</strong> Read it, then approve it, or tell Maya what to change.
          </span>
        </p>
      );
      chat.quick = [
        { label: acting ? "Approving…" : "Approve brief", primary: true, run: approve },
        { label: "Request changes", fill: "Please change: " },
        { label: "View brief", run: onViewBrief },
      ];
    }
  } else if (target.kind === "handed") {
    chat.locked = "Maya's part of this job is done.";
    chat.notice = (
      <p className="st-note" role="status">
        <span>
          <strong>The team has this job now</strong> ({target.stageLabel}). You can read the conversation here. To change the work, use the approval steps.
        </span>
      </p>
    );
    chat.quick = [{ label: "Start a new job", primary: true, run: onNewJob }, { label: "View brief", run: onViewBrief }];
  }

  return <ChatPanel agent="maya" chat={chat} onToast={onToast} now={now} />;
}

// ---------- the other agents: questions about their work, or the answer they are waiting for ----------

type AgentStreamEvent = { type: "text"; delta: string } | { type: "error"; message: string } | { type: "done" };
let localId = -1;

export function AgentChat({
  agent, jobId, pendingQuestion, now, onToast, onBusy, onChanged,
}: {
  agent: Exclude<AgentId, "maya">;
  jobId: string | null;
  /** The agent stopped to ask the owner something: the next message is the answer. */
  pendingQuestion: string | null;
  now: number;
  onToast: Toast;
  onBusy: (busy: boolean) => void;
  onChanged: () => void;
}) {
  const name = AGENT_BY_ID[agent].name;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = jobId ? `/api/jobs/${jobId}/agents/${agent}/chat` : null;

  useEffect(() => {
    setMessages([]);
    setError(null);
    if (!url) return;
    let alive = true;
    setLoading(true);
    fetch(url)
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d: { items?: Array<{ id: number; role: string; text: string }> }) => alive && setMessages(agentMessages(d.items ?? [])))
      .catch(() => {})
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [url]);

  useEffect(() => onBusy(streaming !== null), [streaming, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);

  async function send(text: string) {
    if (!url || streaming !== null) return;
    setError(null);
    setMessages((cur) => [...cur, { id: localId--, from: "owner", text, at: null }]);
    setStreaming("");
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `The office answered with an error (HTTP ${res.status}).`);
      if (res.headers.get("content-type")?.includes("application/json")) {
        // The agent was waiting for this answer: the job goes on.
        onToast(`Answer sent. ${name} is continuing the job.`, "ok");
        return;
      }
      let acc = "";
      await readEvents<AgentStreamEvent>(res, (e) => {
        if (e.type === "text") {
          acc += e.delta;
          setStreaming(acc);
        } else if (e.type === "error") setError(e.message);
      });
      if (acc.trim()) setMessages((cur) => [...cur, { id: localId--, from: "agent", text: acc.trim(), at: null }]);
    } catch (err) {
      setError(say(err));
    } finally {
      setStreaming(null);
      onChanged();
    }
  }

  const chat: ChatSource = {
    messages, streaming, loading, error, onDismissError: () => setError(null), send,
    locked: jobId ? null : "No job is in focus.",
    empty: jobId
      ? { title: `Ask ${name} about their work…`, body: `${name} answers questions about their part of this job. Asking does not change their files, and each answer costs a little (it is added to the job's cost).` }
      : { title: `Ask ${name} about their work…`, body: "No job is in focus yet. Start one with Maya at the reception, or pick one on the jobs board." },
    placeholder: pendingQuestion ? `Answer ${name}…` : `Ask ${name}…`,
    quick: jobId && !pendingQuestion ? [{ label: "Explain it simply", fill: "Explain your work on this job in simple words." }, { label: "What do you need from me?", fill: "What do you need from me?" }] : [],
    notice: pendingQuestion ? (
      <p className="st-note st-note-ask" role="status">
        <span>
          <strong>{name} is waiting for your answer:</strong> {pendingQuestion}
        </span>
      </p>
    ) : undefined,
  };
  return <ChatPanel agent={agent} chat={chat} onToast={onToast} now={now} />;
}

// ---------- the Sample office: a made-up conversation ----------

const MAYA_SAMPLE: Array<["agent" | "owner", number, string]> = [
  ["agent", 0, "Hello! I'm Maya. Tell me about your client's problem and I'll turn it into a clear brief for the team."],
  ["owner", 1, "A yoga studio gets class bookings by Instagram message and by email. Staff copy them into a Google Sheet by hand."],
  ["owner", 1, "They often forget to send a confirmation. They want that automated."],
  ["agent", 2, "Thanks, that is clear. Three quick questions:\n\n1. **How many bookings** come in on a normal day?\n2. Which email does the studio send from: Gmail, or something else?\n3. Should the owner get a **daily summary**?"],
  ["owner", 4, "About 30 a day. Gmail. Yes, a summary at 6 pm."],
  ["agent", 5, "## Brief ready\n\nHere is what I understood:\n\n- **Starts when:** a new booking arrives by email or form\n- **Then:** save it to Google Sheets, send a Gmail confirmation\n- **Every day at 6 pm:** a summary for the owner\n\nThe sheet columns I will ask the team to use:\n\n```text\nDate | Name | Email | Class | Status\n```\n\nRead the [full brief](#brief), then approve it or tell me what to change."],
];

/** One question and answer for each of the others, so their chat is not empty in the Sample office. */
const QA: Record<Exclude<AgentId, "maya">, [string, string]> = {
  arjun: ["How much time will this save the studio?", "About **6 hours a week**: 30 bookings a day at roughly 2 minutes each, six days a week. I wrote the sum into the requirements so Leo can use it in the proposal."],
  lena: ["Why two triggers?", "One starts **when a booking arrives**. The other runs **every day at 6 pm** for the summary. A long wait inside one workflow would be fragile, so they are separate."],
  kai: ["Which nodes did you use?", "A Webhook, a Set node to tidy the fields, Google Sheets (append), Gmail (send), and a Schedule Trigger with Google Sheets (read) for the summary. All from your node catalog."],
  rosa: ["Did every test pass?", "The automatic checks passed. Of **8 test cases**, 7 are ready to run in n8n. One needs a real Gmail login, so it is marked *to do by hand*."],
  omar: ["Anything I should worry about?", "Two things to fix before go-live:\n\n- The execution history keeps **customer emails**: set it to save failed runs only.\n- The form's secret must stay on the server, never in the page."],
  priya: ["Is the setup guide ready?", "Yes. It has **9 numbered steps** with what to click in n8n, and a short handover page for the studio's staff."],
  leo: ["Which package did you pick?", "**Starter workflow**. One trigger, a few steps, no AI. The price comes from your price list, I never type amounts myself."],
  sam: ["How is the job going?", "Six of eight steps are done. Cost so far is **$0.42 of $2.00**. Nothing is waiting for you right now."],
  hana: ["Is anything broken?", "All clear. I checked **16 workflows** two minutes ago. The last problem, an expired Gmail login, was fixed yesterday."],
};

function sampleFor(agent: AgentId, now: number): ChatMessage[] {
  const at = (minute: number) => now - (30 - minute) * 60_000;
  if (agent === "maya") return MAYA_SAMPLE.map(([from, minute, text], i) => ({ id: i + 1, from, text, at: at(minute) }));
  const [q, answer] = QA[agent];
  return [
    { id: 1, from: "agent", at: at(18), text: `Hello, I'm ${AGENT_BY_ID[agent].name}. Ask me anything about my part of this job.` },
    { id: 2, from: "owner", at: at(19), text: q },
    { id: 3, from: "agent", at: at(19), text: answer },
  ];
}

const SAMPLE_REPLY =
  "This is the sample office, so **nothing was sent** and no AI was used.\n\nIn the real office (switch to **Live**) my answer arrives here word by word, just like this, and I keep typing at my desk while I write it.";

export function SampleChat({ agent, startEmpty = false, now, onToast, onBusy }: { agent: AgentId; startEmpty?: boolean; now: number; onToast: Toast; onBusy: (busy: boolean) => void }) {
  const name = AGENT_BY_ID[agent].name;
  const [messages, setMessages] = useState<ChatMessage[]>(() => (startEmpty ? [] : sampleFor(agent, now)));
  const [streaming, setStreaming] = useState<string | null>(null);
  const timers = useRef<number[]>([]);
  const nextId = useRef(100);

  useEffect(
    () => () => {
      timers.current.forEach((t) => window.clearTimeout(t));
      onBusy(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  function send(msg: string) {
    setMessages((cur) => [...cur, { id: nextId.current++, from: "owner", text: msg, at: Date.now() }]);
    setStreaming("");
    onBusy(true);
    // A short pause, then a fixed answer that arrives word by word.
    const words = SAMPLE_REPLY.split(/(?<=\s)/);
    timers.current.push(
      window.setTimeout(() => {
        let i = 0;
        const step = () => {
          i += 1;
          setStreaming(words.slice(0, i).join(""));
          if (i < words.length) timers.current.push(window.setTimeout(step, 55));
          else {
            timers.current.push(
              window.setTimeout(() => {
                setStreaming(null);
                setMessages((cur) => [...cur, { id: nextId.current++, from: "agent", text: SAMPLE_REPLY, at: Date.now() }]);
                onBusy(false);
              }, 250),
            );
          }
        };
        step();
      }, 1100),
    );
  }

  function reset() {
    timers.current.forEach((t) => window.clearTimeout(t));
    setStreaming(null);
    onBusy(false);
    setMessages((cur) => (cur.length ? [] : sampleFor(agent, now)));
  }

  const sampleOnly = (label: string) => () => onToast(`Sample office: “${label}” works in Live.`, "info");
  const lastFrom = messages[messages.length - 1]?.from;
  const chat: ChatSource = {
    messages, streaming, send,
    empty:
      agent === "maya"
        ? { title: "Tell Maya what you need…", body: "Describe your client's problem in your own words. Maya asks a few questions and writes the brief.", starters: ["A clinic wants appointment reminders", "Sort a shared inbox with AI", "Send invoices from a Google Sheet"] }
        : { title: `Ask ${name} about their work…`, body: `${name} answers questions about their part of the job. Asking does not change their files.` },
    placeholder: messages.length ? `Reply to ${name}…` : agent === "maya" ? "Describe your client's problem to Maya…" : `Ask ${name}…`,
    quick:
      lastFrom !== "agent"
        ? []
        : agent === "maya"
          ? [{ label: "Approve brief", primary: true, run: sampleOnly("Approve brief") }, { label: "Request changes", fill: "Please change: " }, { label: "View brief", run: sampleOnly("View brief") }]
          : [{ label: "Explain it simply", say: "Explain it simply" }, { label: "What do you need from me?", say: "What do you need from me?" }],
    quiet: { label: messages.length ? "New chat" : "Show sample", run: reset },
  };
  return <ChatPanel agent={agent} chat={chat} onToast={onToast} now={now} />;
}
