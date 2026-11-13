"use client";

import { Children, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import { useSpeech } from "../useSpeech";
import { OwnerAvatar, Portrait } from "./PaperAvatar";

/**
 * The redesigned chat, used for Maya and for every other agent.
 * Phase A: it shows a sample conversation and sends nothing. The real chats are wired in during Phase C.
 */

export interface ChatMessage {
  id: number;
  from: "agent" | "owner";
  text: string;
  /** Minutes since midnight, for the time stamp. */
  at: number;
}

const VOICE_LANGUAGES = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "हिन्दी" },
  { code: "gu-IN", label: "ગુજરાતી" },
] as const;

const T0 = 10 * 60;
const MAYA_SAMPLE: ChatMessage[] = [
  { id: 1, from: "agent", at: T0 + 2, text: "Hello! I'm Maya. Tell me about your client's problem and I'll turn it into a clear brief for the team." },
  { id: 2, from: "owner", at: T0 + 3, text: "A yoga studio gets class bookings by Instagram message and by email. Staff copy them into a Google Sheet by hand." },
  { id: 3, from: "owner", at: T0 + 3, text: "They often forget to send a confirmation. They want that automated." },
  { id: 4, from: "agent", at: T0 + 4, text: "Thanks, that is clear. Three quick questions:\n\n1. **How many bookings** come in on a normal day?\n2. Which email does the studio send from: Gmail, or something else?\n3. Should the owner get a **daily summary**?" },
  { id: 5, from: "owner", at: T0 + 6, text: "About 30 a day. Gmail. Yes, a summary at 6 pm." },
  {
    id: 6, from: "agent", at: T0 + 7,
    text: "## Brief ready\n\nHere is what I understood:\n\n- **Starts when:** a new booking arrives by email or form\n- **Then:** save it to Google Sheets, send a Gmail confirmation\n- **Every day at 6 pm:** a summary for the owner\n\nThe sheet columns I will ask the team to use:\n\n```text\nDate | Name | Email | Class | Status\n```\n\nRead the [full brief](#brief), then approve it or tell me what to change.",
  },
];

/** One question and answer for each of the others, so their chat is not empty in the preview. */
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

function sampleFor(agent: AgentId): ChatMessage[] {
  if (agent === "maya") return MAYA_SAMPLE;
  const a = AGENT_BY_ID[agent];
  const [q, answer] = QA[agent];
  return [
    { id: 1, from: "agent", at: T0 + 20, text: `Hello, I'm ${a.name}. Ask me anything about my part of this job.` },
    { id: 2, from: "owner", at: T0 + 21, text: q },
    { id: 3, from: "agent", at: T0 + 21, text: answer },
  ];
}

const PREVIEW_REPLY =
  "This is the preview, so **nothing was sent** and no AI was used.\n\nIn the real office my answer arrives here word by word, just like this, and I keep typing at my desk while I write it.";

const STARTERS = ["A clinic wants appointment reminders", "Sort a shared inbox with AI", "Send invoices from a Google Sheet"];

const timeLabel = (minutes: number) => {
  const h = Math.floor(minutes / 60) % 24;
  const m = Math.floor(minutes % 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

/** A code block with a copy button. */
function CodeBlock({ children, onCopied }: { children?: ReactNode; onCopied: (ok: boolean) => void }) {
  const [done, setDone] = useState(false);
  const code = textOf(Children.toArray(children)).replace(/\n$/, "");
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setDone(true);
      onCopied(true);
      setTimeout(() => setDone(false), 1800);
    } catch {
      onCopied(false);
    }
  }
  return (
    <div className="st-code">
      <button type="button" className="st-code-copy" onClick={copy} aria-label="Copy this code">
        {done ? "Copied" : "Copy"}
      </button>
      <pre>{children}</pre>
    </div>
  );
}

/** Formatted text: headings, lists, bold, links, and code blocks with a copy button. */
export function RichText({ text, onCopied }: { text: string; onCopied: (ok: boolean) => void }) {
  return (
    <div className="st-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ children }) => <CodeBlock onCopied={onCopied}>{children}</CodeBlock>,
          a: ({ href, children }) => (
            <a href={href} target={href?.startsWith("#") ? undefined : "_blank"} rel="noreferrer noopener" onClick={(e) => href?.startsWith("#") && e.preventDefault()}>
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export function ChatPanel({
  agent,
  onBusy,
  onToast,
  nowMinutes,
  startEmpty = false,
}: {
  agent: AgentId;
  /** The agent is writing an answer (they type at their desk meanwhile). */
  onBusy: (busy: boolean) => void;
  onToast: (message: string, kind?: "ok" | "info" | "bad") => void;
  /** Sydney time in minutes since midnight, for new messages. */
  nowMinutes: number;
  startEmpty?: boolean;
}) {
  const name = AGENT_BY_ID[agent].name;
  const [messages, setMessages] = useState<ChatMessage[]>(() => (startEmpty ? [] : sampleFor(agent)));
  const [text, setText] = useState("");
  const [thinking, setThinking] = useState(false);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [lang, setLang] = useState<string>("en-IN");
  const [atBottom, setAtBottom] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const baseText = useRef("");
  const timers = useRef<number[]>([]);
  const nextId = useRef(100);
  const busy = thinking || streaming !== null;

  const speech = useSpeech(lang, (t) => setText((baseText.current ? baseText.current + " " : "") + t));

  // The input grows with the text, up to a few lines.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.min(168, el.scrollHeight) + "px";
  }, [text]);

  const scrollToEnd = useCallback((smooth: boolean) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  // Stay at the newest message, unless the owner scrolled up to read.
  useEffect(() => {
    if (atBottom) scrollToEnd(streaming === null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, thinking, streaming]);
  useEffect(() => scrollToEnd(false), [scrollToEnd]);
  useEffect(
    () => () => {
      timers.current.forEach((t) => window.clearTimeout(t));
      onBusy(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  function onScroll() {
    const el = scroller.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
  }

  function send(raw: string) {
    const msg = raw.trim();
    if (!msg || busy) return;
    if (speech.active) speech.stop();
    setMessages((cur) => [...cur, { id: nextId.current++, from: "owner", text: msg, at: nowMinutes }]);
    setText("");
    setAtBottom(true);
    setThinking(true);
    onBusy(true);
    // Preview only: a short pause, then a fixed answer that arrives word by word.
    const words = PREVIEW_REPLY.split(/(?<=\s)/);
    timers.current.push(
      window.setTimeout(() => {
        setThinking(false);
        let i = 0;
        const step = () => {
          i += 1;
          setStreaming(words.slice(0, i).join(""));
          if (i < words.length) timers.current.push(window.setTimeout(step, 55));
          else {
            timers.current.push(
              window.setTimeout(() => {
                setStreaming(null);
                setMessages((cur) => [...cur, { id: nextId.current++, from: "agent", text: PREVIEW_REPLY, at: nowMinutes }]);
                onBusy(false);
              }, 250),
            );
          }
        };
        step();
      }, 1100),
    );
  }

  function toggleVoice() {
    if (speech.active) speech.stop();
    else {
      baseText.current = text.trim();
      speech.start();
    }
  }

  function reset() {
    timers.current.forEach((t) => window.clearTimeout(t));
    setThinking(false);
    setStreaming(null);
    onBusy(false);
    setMessages((cur) => (cur.length ? [] : sampleFor(agent)));
  }

  const copied = (ok: boolean) => onToast(ok ? "Copied to the clipboard" : "Could not copy. Select the text and press Ctrl+C.", ok ? "ok" : "bad");
  const lastFrom = messages[messages.length - 1]?.from;
  const quickReplies = busy || lastFrom !== "agent" ? [] : agent === "maya" ? ["Approve brief", "Request changes", "View brief"] : ["Explain it simply", "What do you need from me?"];

  return (
    <div className="st-chat">
      <div className="st-chat-body">
        <div ref={scroller} className="st-chat-scroll" onScroll={onScroll} role="log" aria-live="polite" aria-label={`Messages with ${name}`} tabIndex={0}>
          {messages.length === 0 && !busy ? (
            <div className="st-empty">
              <Portrait id={agent} size={72} />
              <h3 className="st-title">{agent === "maya" ? "Tell Maya what you need…" : `Ask ${name} about their work…`}</h3>
              <p className="st-body-2">
                {agent === "maya"
                  ? "Describe your client's problem in your own words. Maya asks a few questions and writes the brief."
                  : `${name} answers questions about their part of the job. Asking does not change their files.`}
              </p>
              {agent === "maya" && (
                <div className="st-chips">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" className="st-chip" onClick={() => { setText(s); input.current?.focus(); }}>
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <ol className="st-msgs">
              {messages.map((m, i) => {
                const prev = messages[i - 1];
                const next = messages[i + 1];
                const first = !prev || prev.from !== m.from || m.at - prev.at > 5;
                const last = !next || next.from !== m.from || next.at - m.at > 5;
                return (
                  <li key={m.id} className={`st-msg st-msg-${m.from} ${first ? "st-msg-first" : ""} ${last ? "st-msg-last" : ""}`}>
                    <div className="st-msg-avatar">{first && (m.from === "agent" ? <Portrait id={agent} size={32} /> : <OwnerAvatar size={32} />)}</div>
                    <div className="st-msg-col">
                      {first && <span className="st-msg-name">{m.from === "agent" ? name : "You"}</span>}
                      <div className="st-bubble">
                        <RichText text={m.text} onCopied={copied} />
                      </div>
                      {last && <time className="st-msg-time">{timeLabel(m.at)}</time>}
                    </div>
                  </li>
                );
              })}
              {busy && (
                <li className={`st-msg st-msg-agent st-msg-last ${lastFrom === "agent" ? "" : "st-msg-first"}`}>
                  <div className="st-msg-avatar">{lastFrom !== "agent" && <Portrait id={agent} size={32} />}</div>
                  <div className="st-msg-col">
                    {lastFrom !== "agent" && <span className="st-msg-name">{name}</span>}
                    <div className="st-bubble">
                      {streaming ? (
                        <RichText text={streaming} onCopied={copied} />
                      ) : (
                        <span className="st-typing" role="status" aria-label={`${name} is thinking`}>
                          <i /> <i /> <i />
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              )}
            </ol>
          )}
        </div>
        {!atBottom && (
          <button type="button" className="st-jump" onClick={() => { setAtBottom(true); scrollToEnd(true); }}>
            <span aria-hidden>↓</span> Jump to latest
          </button>
        )}
      </div>

      <footer className="st-chat-foot">
        <div className="st-chips" aria-label="Suggested replies">
          {quickReplies.map((q) => (
            <button
              key={q}
              type="button"
              className={`st-chip ${q === "Approve brief" ? "st-chip-primary" : ""}`}
              onClick={() => (q === "Request changes" ? (setText("Please change: "), input.current?.focus()) : q.endsWith("?") || q.startsWith("Explain") ? send(q) : onToast(`Preview only: “${q}” will work in the real office.`, "info"))}
            >
              {q}
            </button>
          ))}
          <button type="button" className="st-chip st-chip-quiet" onClick={reset}>
            {messages.length ? "New chat" : "Show sample"}
          </button>
        </div>
        {speech.error && (
          <p className="st-note st-note-bad" role="alert">
            <strong>Voice input problem.</strong> {speech.error.message}{" "}
            <button type="button" className="st-link" onClick={speech.clearError}>
              Dismiss
            </button>
          </p>
        )}
        {speech.active && (
          <p className="st-note" role="status">
            <span className="st-dot st-dot-bad" aria-hidden /> {speech.listening ? "Listening… speak now. Press the microphone again to stop." : "Starting the microphone… if the browser asks, click Allow."}
          </p>
        )}
        <form
          className="st-composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <label className="st-sr" htmlFor="st-chat-input">
            Message {name}
          </label>
          <textarea
            id="st-chat-input"
            ref={input}
            rows={1}
            value={text}
            placeholder={speech.listening ? "Listening… your words appear here" : messages.length ? `Reply to ${name}…` : agent === "maya" ? "Describe your client's problem to Maya…" : `Ask ${name}…`}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(text);
              }
            }}
          />
          <div className="st-composer-row">
            <label className="st-sr" htmlFor="st-voice-lang">
              Voice language
            </label>
            <select id="st-voice-lang" className="st-select" value={lang} onChange={(e) => setLang(e.target.value)}>
              {VOICE_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
            <span className="st-hint">Enter to send · Shift+Enter for a new line</span>
            <button
              type="button"
              className={`st-icon-btn ${speech.active ? "st-icon-btn-live" : ""}`}
              onClick={toggleVoice}
              aria-pressed={speech.active}
              aria-label={speech.active ? "Stop voice input" : "Start voice input"}
              title="Speak instead of typing. Your browser turns your voice into text; check it, then send."
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
              </svg>
            </button>
            <button type="submit" className="st-btn st-btn-primary" disabled={!text.trim() || busy}>
              Send
            </button>
          </div>
        </form>
      </footer>
    </div>
  );
}
