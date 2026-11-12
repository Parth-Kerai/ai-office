"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatItem, MayaEvent } from "@/lib/agents/maya";
import { isMayaStage } from "@/lib/job-state";
import { shouldStopOnRelease } from "@/lib/voice";
import type { JobRow } from "./types";
import { useSpeech } from "./useSpeech";

export const VOICE_LANGUAGES = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "हिन्दी Hindi" },
  { code: "gu-IN", label: "ગુજરાતી Gujarati" },
] as const;

const MAYA_COLOR = "#e07a5f";

async function postJson(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

/** Reads a text/event-stream response and calls onEvent for each `data:` JSON line. */
async function readSse(res: Response, onEvent: (e: MayaEvent) => void) {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of chunk.split("\n")) {
        if (line.startsWith("data: ")) onEvent(JSON.parse(line.slice(6)) as MayaEvent);
      }
    }
  }
}

/**
 * Main chat with Maya. Talks about the selected job while it is in intake or
 * brief review; otherwise the first message starts a new job.
 */
export function ChatBar({
  job,
  onJobCreated,
  onBusyChange,
  onChanged,
  onViewBrief,
}: {
  job: JobRow | null;
  onJobCreated: (jobId: string) => void;
  onBusyChange: (busy: boolean) => void;
  /** Server data changed (job stage/cost, runs): refresh. */
  onChanged: () => void;
  onViewBrief: () => void;
}) {
  const [text, setText] = useState("");
  const [lang, setLang] = useState<string>("en-IN");
  const [items, setItems] = useState<ChatItem[]>([]);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const baseText = useRef("");
  const sendingTo = useRef<string | null>(null);

  const talkingToJob = job && isMayaStage(job.stage) ? job : null;
  const jobId = talkingToJob?.id ?? null;
  const paused = talkingToJob?.status === "paused";

  const speech = useSpeech(lang, (t) => setText((baseText.current ? baseText.current + " " : "") + t));
  const pressedAt = useRef<number | null>(null);

  /** Tap = toggle; hold (once actually listening) = push-to-talk. */
  function micPress() {
    if (speech.active) {
      speech.stop();
      pressedAt.current = null;
      return;
    }
    baseText.current = text.trim();
    pressedAt.current = Date.now();
    speech.start();
  }
  function micRelease() {
    const at = pressedAt.current;
    pressedAt.current = null;
    // Released while the permission prompt / startup was still pending: keep recording.
    if (at !== null && speech.listening && shouldStopOnRelease(at, Date.now())) speech.stop();
  }

  const loadHistory = useCallback(async (id: string) => {
    const res = await fetch(`/api/jobs/${id}/maya`);
    if (res.ok) setItems((await res.json()).items);
  }, []);

  useEffect(() => {
    // A job we just created appears in props mid-reply: keep the live view.
    if (jobId && jobId === sendingTo.current) return;
    setItems([]);
    setError(null);
    setStreaming(null);
    if (jobId) loadHistory(jobId);
  }, [jobId, loadHistory]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [items, streaming]);

  useEffect(() => onBusyChange(busy), [busy, onBusyChange]);

  async function send() {
    const msg = text.trim();
    if (!msg || busy) return;
    if (speech.active) speech.stop();
    setBusy(true);
    setError(null);
    setOpen(true);
    let id = jobId;
    try {
      if (!id) {
        id = (await postJson("/api/jobs")).jobId as string;
        sendingTo.current = id;
        setItems([]);
        onJobCreated(id);
      }
      sendingTo.current = id;
      setItems((cur) => [...cur, { id: -Date.now(), role: "user", text: msg, createdAt: new Date().toISOString() }]);
      setText("");
      setStreaming("");

      const res = await fetch(`/api/jobs/${id}/maya`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: msg }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      await readSse(res, (e) => {
        if (e.type === "text") setStreaming((s) => (s ?? "") + e.delta);
        else if (e.type === "retry") setStreaming("");
        else if (e.type === "error") setError(e.message);
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStreaming(null);
      setBusy(false);
      if (id) await loadHistory(id);
      sendingTo.current = null;
      onChanged();
    }
  }

  async function approve() {
    if (!jobId) return;
    try {
      await postJson(`/api/jobs/${jobId}/approve-brief`);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function raiseCap() {
    if (!talkingToJob) return;
    try {
      await postJson(`/api/jobs/${talkingToJob.id}/cap`, { capUsd: Math.ceil(talkingToJob.cost_cap_usd + 2) });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const showTranscript = open && (items.length > 0 || streaming !== null);

  return (
    <div className="border-t border-line bg-panel">
      {(items.length > 0 || streaming !== null) && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center justify-between px-4 py-1.5 text-xs text-muted hover:text-ink"
          aria-expanded={open}
        >
          <span>Conversation with Maya ({items.length})</span>
          <span aria-hidden>{open ? "▾ hide" : "▴ show"}</span>
        </button>
      )}

      {showTranscript && (
        <div ref={scrollRef} className="max-h-[42vh] space-y-2 overflow-y-auto border-t border-line px-3 py-3 sm:px-4" aria-live="polite">
          {items.map((m) => (
            <Bubble key={m.id} role={m.role}>
              {m.text && <Md text={m.text} />}
              {m.questions && (
                <ol className="mt-1.5 list-decimal space-y-1 pl-5">
                  {m.questions.map((q, i) => (
                    <li key={i}>{q}</li>
                  ))}
                </ol>
              )}
              {m.briefSubmitted && <p className="mt-1.5 text-xs font-medium text-ok">✓ Brief submitted</p>}
            </Bubble>
          ))}
          {streaming !== null && (
            <Bubble role="assistant">
              {streaming ? <Md text={streaming} /> : <span className="text-muted">Maya is thinking…</span>}
            </Bubble>
          )}
        </div>
      )}

      <div className="px-3 py-2.5 sm:px-4">
        {talkingToJob?.stage === "brief_review" && !busy && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-ok/30 bg-ok/10 px-3 py-2 text-sm">
            <span className="font-medium">Maya&apos;s brief is ready.</span>
            <span className="text-muted">Read it, then approve, or tell Maya what to change.</span>
            <span className="ml-auto flex gap-2">
              <button type="button" onClick={onViewBrief} className="rounded-lg border border-line bg-panel px-3 py-1 text-sm">
                View brief
              </button>
              <button type="button" onClick={approve} className="rounded-lg bg-ok px-3 py-1 text-sm font-medium text-white">
                Approve brief
              </button>
            </span>
          </div>
        )}
        {paused && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-bad/30 bg-bad/10 px-3 py-2 text-sm">
            <span>
              Paused: this job reached its ${talkingToJob!.cost_cap_usd.toFixed(2)} cost cap.
            </span>
            <button type="button" onClick={raiseCap} className="ml-auto rounded-lg border border-line bg-panel px-3 py-1 text-sm">
              Raise cap to ${Math.ceil(talkingToJob!.cost_cap_usd + 2).toFixed(2)}
            </button>
          </div>
        )}
        {error && <p className="mb-1.5 text-xs text-bad">{error}</p>}
        {speech.error && (
          <div role="alert" className="mb-2 flex items-start gap-2 rounded-xl border border-bad/30 bg-bad/10 px-3 py-2 text-sm">
            <span aria-hidden>🎙</span>
            <span className="flex-1">
              <span className="font-medium">Voice input problem</span>
              <span className="ml-1 text-xs text-muted">({speech.error.code})</span>
              <br />
              {speech.error.message}
            </span>
            <button type="button" onClick={speech.clearError} className="rounded-md px-1.5 text-muted hover:text-ink" aria-label="Dismiss voice error">
              ×
            </button>
          </div>
        )}
        {speech.active && (
          <div role="status" className="mb-2 flex items-center gap-2 rounded-xl border border-bad/30 bg-bad/5 px-3 py-1.5 text-sm">
            {speech.listening ? (
              <>
                <span className="relative flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-bad opacity-60" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-bad" />
                </span>
                <span className="font-medium">Listening…</span>
                <span className="text-xs text-muted">
                  {speech.heardSpeech ? "hearing you" : "speak now"} · {VOICE_LANGUAGES.find((l) => l.code === lang)?.label} · tap 🎙 to stop
                </span>
              </>
            ) : (
              <>
                <span className="h-2.5 w-2.5 rounded-full bg-warn" />
                <span className="font-medium">Starting microphone…</span>
                <span className="text-xs text-muted">If the browser asks, click Allow.</span>
              </>
            )}
          </div>
        )}
        {!talkingToJob && <p className="mb-1.5 text-xs text-muted">New job: your first message starts it with Maya.</p>}

        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <span className="hidden h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-semibold text-white sm:grid" style={{ background: MAYA_COLOR }}>
            M
          </span>
          <label className="sr-only" htmlFor="main-chat">
            Message Maya
          </label>
          <textarea
            id="main-chat"
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={
              speech.listening
                ? "Listening… your words appear here"
                : talkingToJob
                  ? "Reply to Maya…"
                  : "Describe your client's problem to Maya…"
            }
            className="max-h-40 min-h-[40px] min-w-0 flex-1 resize-y rounded-xl border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
          />
          <label className="sr-only" htmlFor="voice-lang">
            Voice language
          </label>
          <select
            id="voice-lang"
            value={lang}
            onChange={(e) => setLang(e.target.value)}
            className="h-10 w-[4.5rem] shrink-0 rounded-xl border border-line bg-panel px-1 text-sm sm:w-auto sm:px-2"
          >
            {VOICE_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              micPress();
            }}
            onPointerUp={micRelease}
            onPointerCancel={micRelease}
            onKeyDown={(e) => {
              if ((e.key === " " || e.key === "Enter") && !e.repeat) {
                e.preventDefault();
                micPress();
              }
            }}
            onKeyUp={(e) => {
              if (e.key === " " || e.key === "Enter") micRelease();
            }}
            className={`grid h-10 w-10 shrink-0 touch-none select-none place-items-center rounded-xl border text-lg disabled:opacity-40 ${
              speech.listening
                ? "border-bad bg-bad/15 animate-pulse"
                : speech.phase === "starting"
                  ? "border-warn bg-warn/15"
                  : "border-line hover:bg-black/[0.03]"
            }`}
            aria-label={speech.active ? "Stop recording" : "Start voice input"}
            aria-pressed={speech.active}
            title="Tap to start and tap again to stop, or hold while you speak. Your browser's speech service turns the audio into text; check it, then press Send."
          >
            🎙
          </button>
          <button
            type="submit"
            disabled={!text.trim() || busy || paused}
            className="h-10 shrink-0 rounded-xl bg-accent px-3 text-sm font-medium text-white disabled:opacity-40 sm:px-4"
          >
            {busy ? "…" : "Send"}
          </button>
        </form>
      </div>
    </div>
  );
}

function Bubble({ role, children }: { role: "user" | "assistant"; children: React.ReactNode }) {
  return (
    <div
      className={`max-w-[88%] rounded-2xl px-3 py-2 text-sm sm:max-w-[75%] ${
        role === "user" ? "ml-auto bg-accent text-white" : "border border-line bg-paper"
      }`}
    >
      {role === "assistant" && (
        <div className="mb-0.5 text-xs font-semibold" style={{ color: MAYA_COLOR }}>
          Maya
        </div>
      )}
      {children}
    </div>
  );
}

function Md({ text }: { text: string }) {
  return (
    <div className="md md-chat">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
  );
}
