"use client";

import { Children, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import { chatTimeLabel, sameGroup, type ChatMessage } from "@/lib/studio/chat";
import { useSpeech } from "../useSpeech";
import { OwnerAvatar, Portrait } from "./PaperAvatar";

/**
 * The chat, used for Maya and for every other agent. This file is only what the chat looks like:
 * bubbles, the answer arriving word by word, the message box with the voice button.
 * Where the messages come from is in `Chats.tsx`: the sample conversation, Maya's real chat, an agent's real chat.
 */

export type { ChatMessage };

export interface QuickReply {
  label: string;
  primary?: boolean;
  /** Do something (approve, open the brief). */
  run?: () => void;
  /** Put this text into the message box, ready to finish and send. */
  fill?: string;
  /** Send this text at once. */
  say?: string;
}

/** A conversation, wherever it comes from. */
export interface ChatSource {
  messages: ChatMessage[];
  /** Null: nobody is answering. An empty text: thinking. Otherwise: the answer so far. */
  streaming: string | null;
  /** The earlier messages are still being fetched. */
  loading?: boolean;
  error?: string | null;
  onDismissError?: () => void;
  /** Set when nothing can be sent right now: the reason, shown in the message box. */
  locked?: string | null;
  send: (text: string) => void;
  quick?: QuickReply[];
  /** A card above the message box: a brief to approve, a paused job, a question to answer. */
  notice?: ReactNode;
  empty: { title: string; body: string; starters?: string[] };
  placeholder: string;
  /** A quiet extra button at the end of the suggested replies. */
  quiet?: { label: string; run: () => void };
}

export const VOICE_LANGUAGES = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "हिन्दी" },
  { code: "gu-IN", label: "ગુજરાતી" },
] as const;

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

/** A diagram written as text (Lena's architecture has one). If it cannot be drawn, its text is shown instead. */
function Diagram({ code, onCopied }: { code: string; onCopied: (ok: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const id = "stmmd" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral" });
        const { svg } = await mermaid.render(id, code);
        if (alive && box.current) {
          box.current.innerHTML = svg;
          setFailed(false);
        }
      } catch {
        if (alive) setFailed(true);
        document.getElementById("d" + id)?.remove(); // the drawing library leaves an error note behind
      }
    })();
    return () => {
      alive = false;
    };
  }, [code, id]);
  if (failed) {
    return (
      <>
        <p className="st-caption">This diagram could not be drawn. Here is its text instead.</p>
        <CodeBlock onCopied={onCopied}>
          <code>{code}</code>
        </CodeBlock>
      </>
    );
  }
  return <div ref={box} className="st-diagram" role="img" aria-label="Diagram" />;
}

type MdNode = { children?: Array<{ tagName?: string; properties?: { className?: unknown }; children?: Array<{ value?: string }> }> };

/** Formatted text: headings, lists, tables, bold, links, diagrams, and code blocks with a copy button. */
export function RichText({ text, onCopied }: { text: string; onCopied: (ok: boolean) => void }) {
  return (
    <div className="st-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ node, children }) => {
            const code = (node as MdNode | undefined)?.children?.[0];
            const cls = code?.properties?.className;
            if (code?.tagName === "code" && Array.isArray(cls) && cls.includes("language-mermaid")) {
              return <Diagram code={(code.children ?? []).map((c) => c.value ?? "").join("").trim()} onCopied={onCopied} />;
            }
            return <CodeBlock onCopied={onCopied}>{children}</CodeBlock>;
          },
          table: ({ children }) => (
            <div className="st-md-table" tabIndex={0}>
              <table>{children}</table>
            </div>
          ),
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
  chat,
  onToast,
  now,
}: {
  agent: AgentId;
  chat: ChatSource;
  onToast: (message: string, kind?: "ok" | "info" | "bad") => void;
  /** The time now, in milliseconds: decides whether a message shows its time or its date. */
  now: number;
}) {
  const name = AGENT_BY_ID[agent].name;
  const { messages, streaming } = chat;
  const [text, setText] = useState("");
  const [lang, setLang] = useState<string>("en-IN");
  const [atBottom, setAtBottom] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const baseText = useRef("");
  const busy = streaming !== null;
  const locked = chat.locked ?? null;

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
  }, [messages, streaming, chat.loading]);
  useEffect(() => scrollToEnd(false), [scrollToEnd]);

  function onScroll() {
    const el = scroller.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
  }

  function send(raw: string) {
    const msg = raw.trim();
    if (!msg || busy || locked) return;
    if (speech.active) speech.stop();
    setText("");
    setAtBottom(true);
    chat.send(msg);
  }

  function toggleVoice() {
    if (speech.active) speech.stop();
    else {
      baseText.current = text.trim();
      speech.start();
    }
  }

  const copied = (ok: boolean) => onToast(ok ? "Copied to the clipboard" : "Could not copy. Select the text and press Ctrl+C.", ok ? "ok" : "bad");
  const lastFrom = messages[messages.length - 1]?.from;
  const quickReplies = busy ? [] : (chat.quick ?? []);
  const pick = (q: QuickReply) => {
    if (q.run) q.run();
    else if (q.say) send(q.say);
    else if (q.fill !== undefined) {
      setText(q.fill);
      input.current?.focus();
    }
  };

  return (
    <div className="st-chat">
      <div className="st-chat-body">
        <div ref={scroller} className="st-chat-scroll" onScroll={onScroll} role="log" aria-live="polite" aria-label={`Messages with ${name}`} tabIndex={0}>
          {chat.loading && messages.length === 0 ? (
            <div className="st-skeleton" aria-busy="true" aria-label="Loading the conversation">
              <i style={{ width: "62%", height: 34 }} />
              <i style={{ width: "44%", height: 34, marginLeft: "auto" }} />
              <i style={{ width: "70%", height: 52 }} />
            </div>
          ) : messages.length === 0 && !busy ? (
            <div className="st-empty">
              <Portrait id={agent} size={72} />
              <h3 className="st-title">{chat.empty.title}</h3>
              <p className="st-body-2">{chat.empty.body}</p>
              {chat.empty.starters && !locked && (
                <div className="st-chips">
                  {chat.empty.starters.map((s) => (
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
                const first = !sameGroup(prev, m);
                const last = !sameGroup(m, next);
                const when = chatTimeLabel(m.at, now);
                return (
                  <li key={m.id} className={`st-msg st-msg-${m.from} ${first ? "st-msg-first" : ""} ${last ? "st-msg-last" : ""}`}>
                    <div className="st-msg-avatar">{first && (m.from === "agent" ? <Portrait id={agent} size={32} /> : <OwnerAvatar size={32} />)}</div>
                    <div className="st-msg-col">
                      {first && <span className="st-msg-name">{m.from === "agent" ? name : "You"}</span>}
                      {m.text && (
                        <div className="st-bubble">
                          <RichText text={m.text} onCopied={copied} />
                        </div>
                      )}
                      {m.note && <span className="st-msg-note">{m.note}</span>}
                      {last && when && <time className="st-msg-time">{when}</time>}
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
        {chat.notice}
        <div className="st-chips" aria-label="Suggested replies">
          {quickReplies.map((q) => (
            <button key={q.label} type="button" className={`st-chip ${q.primary ? "st-chip-primary" : ""}`} onClick={() => pick(q)}>
              {q.label}
            </button>
          ))}
          {chat.quiet && (
            <button type="button" className="st-chip st-chip-quiet" onClick={chat.quiet.run}>
              {chat.quiet.label}
            </button>
          )}
        </div>
        {chat.error && (
          <p className="st-note st-note-bad" role="alert">
            <strong>That did not work.</strong> {chat.error}{" "}
            {chat.onDismissError && (
              <button type="button" className="st-link" onClick={chat.onDismissError}>
                Dismiss
              </button>
            )}
          </p>
        )}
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
            disabled={!!locked}
            placeholder={locked ?? (speech.listening ? "Listening… your words appear here" : chat.placeholder)}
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
              disabled={!!locked}
              aria-pressed={speech.active}
              aria-label={speech.active ? "Stop voice input" : "Start voice input"}
              title="Speak instead of typing. Your browser turns your voice into text; check it, then send."
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
              </svg>
            </button>
            <button type="submit" className="st-btn st-btn-primary" disabled={!text.trim() || busy || !!locked}>
              Send
            </button>
          </div>
        </form>
      </footer>
    </div>
  );
}
