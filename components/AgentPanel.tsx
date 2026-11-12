"use client";

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AgentDef, AgentStatus } from "@/config/agents";
import { Character } from "./Character";
import { StatusBubble } from "./StatusBubble";
import type { AgentRunRow } from "./types";

type Tab = "output" | "history" | "chat";

function JsonView({ text }: { text: string }) {
  let pretty = text;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    /* show raw text */
  }
  return (
    <pre className="max-h-[50vh] overflow-auto rounded-lg bg-[#1f2933] p-3 text-xs leading-relaxed text-gray-100">{pretty}</pre>
  );
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function AgentPanel({
  agent,
  status,
  runs,
  onClose,
}: {
  agent: AgentDef;
  status: AgentStatus;
  runs: AgentRunRow[];
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("output");
  const [view, setView] = useState<"md" | "json">("md");
  const [draft, setDraft] = useState("");
  const [chat, setChat] = useState<Array<{ role: "user" | "assistant"; text: string }>>([]);
  // Newest run's summary/error, plus the newest run that produced a document.
  const newest = runs[0];
  const withOutput = runs.find((r) => r.output_md || r.output_json);
  const latest = newest && withOutput ? { ...newest, output_md: withOutput.output_md, output_json: withOutput.output_json } : newest;

  return (
    <aside
      aria-label={`${agent.name} panel`}
      className="flex h-full w-full flex-col border-l border-line bg-panel shadow-xl sm:w-[420px]"
    >
      <div className="flex items-center gap-3 border-b border-line px-4 py-3" style={{ borderTop: `4px solid ${agent.color}` }}>
        <div className="h-12 w-11 shrink-0">
          <Character look={agent.look} title={agent.name} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{agent.name}</div>
          <div className="text-xs text-muted">{agent.role}</div>
        </div>
        <div className="text-xs">
          <StatusBubble status={status} />
        </div>
        <button type="button" onClick={onClose} aria-label="Close panel" className="rounded-md px-2 py-1 text-lg text-muted hover:bg-black/[0.04]">
          ×
        </button>
      </div>

      <div role="tablist" className="flex gap-1 border-b border-line px-3 pt-2 text-sm">
        {(["output", "history", "chat"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-t-md px-3 py-1.5 capitalize ${tab === t ? "border-b-2 border-accent font-medium text-ink" : "text-muted hover:text-ink"}`}
          >
            {t === "output" ? "Latest output" : t === "history" ? `History (${runs.length})` : "Chat"}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {tab === "output" &&
          (latest ? (
            <div className="space-y-3">
              {latest.summary && <p className="rounded-lg bg-paper px-3 py-2 text-sm">{latest.summary}</p>}
              {latest.error && (
                <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{latest.error}</p>
              )}
              {latest.output_md && latest.output_json && (
                <div className="flex gap-1 text-xs">
                  {(["md", "json"] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setView(v)}
                      className={`rounded-md border px-2 py-0.5 ${view === v ? "border-accent bg-accent-soft" : "border-line"}`}
                    >
                      {v === "md" ? "Document" : "JSON"}
                    </button>
                  ))}
                </div>
              )}
              {latest.output_md && (view === "md" || !latest.output_json) && (
                <div className="md">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{latest.output_md}</ReactMarkdown>
                </div>
              )}
              {latest.output_json && (view === "json" || !latest.output_md) && <JsonView text={latest.output_json} />}
              {!latest.output_md && !latest.output_json && !latest.error && (
                <p className="text-sm text-muted">Working on it… output will appear here.</p>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted">{agent.name} hasn&apos;t worked on this job yet.</p>
          ))}

        {tab === "history" && (
          <ul className="space-y-2">
            {runs.length === 0 && <li className="text-sm text-muted">No runs yet.</li>}
            {runs.map((r) => (
              <li key={r.id} className="rounded-lg border border-line px-3 py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium capitalize">{r.status}</span>
                  <span className="text-xs text-muted">{fmtTime(r.started_at)}</span>
                </div>
                {r.summary && <p className="mt-1 text-ink/80">{r.summary}</p>}
                <p className="mt-1 text-xs tabular-nums text-muted">
                  {r.input_tokens.toLocaleString()} in · {r.output_tokens.toLocaleString()} out · ${r.cost_usd.toFixed(4)}
                </p>
              </li>
            ))}
          </ul>
        )}

        {tab === "chat" && (
          <div className="space-y-2">
            {chat.length === 0 && <p className="text-sm text-muted">Ask {agent.name} something about this job.</p>}
            {chat.map((m, i) => (
              <div
                key={i}
                className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${m.role === "user" ? "ml-auto bg-accent text-white" : "bg-paper"}`}
              >
                {m.text}
              </div>
            ))}
          </div>
        )}
      </div>

      {tab === "chat" && (
        <form
          className="flex gap-2 border-t border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            setChat((c) => [
              ...c,
              { role: "user", text: draft.trim() },
              { role: "assistant", text: `(Phase 1 preview) Direct chat with ${agent.name} goes live in Phase 3.` },
            ]);
            setDraft("");
          }}
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={`Message ${agent.name}…`}
            className="flex-1 rounded-lg border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-accent"
          />
          <button type="submit" className="rounded-lg bg-accent px-3 text-sm font-medium text-white">
            Send
          </button>
        </form>
      )}
    </aside>
  );
}
