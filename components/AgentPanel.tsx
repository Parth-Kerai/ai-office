"use client";

import { useEffect, useRef, useState } from "react";
import { AGENT_BY_ID, type AgentDef, type AgentId, type AgentStatus } from "@/config/agents";
import { Character } from "./Character";
import { Markdown } from "./Markdown";
import { PackagePanel, ProposalPanel } from "./ExportPanels";
import { PushPanel, TestRunPanel } from "./N8nPanels";
import { StatusBubble } from "./StatusBubble";
import type { HanaOverview } from "@/lib/hana/service";
import type { JobLive } from "./TeamBar";
import type { AgentRunRow } from "./types";

type Tab = "output" | "history" | "chat";
type ChatMsg = { id: number; role: "user" | "assistant"; text: string };

function JsonView({ text }: { text: string }) {
  let pretty = text;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    /* show raw text */
  }
  return (
    <pre className="max-h-[60vh] overflow-auto rounded-lg bg-[#1f2933] p-3 text-xs leading-relaxed text-gray-100">{pretty}</pre>
  );
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Sam's summary of what Hana is watching: open problems in the owner's live workflows. */
function HanaSummary({ hana, onOpen }: { hana: HanaOverview; onOpen: () => void }) {
  const n = hana.open.length;
  return (
    <section className={`rounded-xl border px-3 py-2 text-sm ${hana.light === "red" ? "border-red-200 bg-red-50" : hana.light === "amber" ? "border-amber-300 bg-amber-50" : "border-emerald-200 bg-emerald-50"}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Your n8n workflows (Hana)</span>
        <span>
          {n === 0 ? "No open problems." : `${n} open problem${n === 1 ? "" : "s"}: ${hana.counts.red} failure${hana.counts.red === 1 ? "" : "s"}, ${hana.counts.amber} warning${hana.counts.amber === 1 ? "" : "s"}.`}
        </span>
        <button type="button" onClick={onOpen} className="ml-auto rounded-lg border border-line bg-panel px-2.5 py-1 text-xs hover:bg-black/[0.03]">
          Open Hana
        </button>
      </div>
      {n > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-xs">
          {hana.open.slice(0, 5).map((i) => (
            <li key={i.id}>
              <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${i.severity === "red" ? "bg-bad" : "bg-warn"}`} />
              <span className="font-medium">{i.workflowName}</span>
              {i.node ? ` · ${i.node}` : ""}: {i.message}
            </li>
          ))}
          {n > 5 && <li className="text-muted">…and {n - 5} more.</li>}
        </ul>
      )}
    </section>
  );
}

/** Sam's view: cost per agent and the job log. */
function JobLog({ live }: { live: JobLive }) {
  const total = live.costs.reduce((s, c) => s + c.cost_usd, 0);
  return (
    <div className="space-y-4 text-sm">
      <section>
        <h3 className="mb-1.5 font-semibold">Cost by agent</h3>
        {live.costs.length === 0 ? (
          <p className="text-muted">No API calls yet.</p>
        ) : (
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="text-muted">
              <tr>
                <th className="py-1 font-medium">Agent</th>
                <th className="py-1 text-right font-medium">Calls</th>
                <th className="py-1 text-right font-medium">Tokens in</th>
                <th className="py-1 text-right font-medium">Tokens out</th>
                <th className="py-1 text-right font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {live.costs.map((c) => (
                <tr key={c.agent_id} className="border-t border-line">
                  <td className="py-1">{AGENT_BY_ID[c.agent_id as AgentId]?.name ?? c.agent_id}</td>
                  <td className="py-1 text-right">{c.calls}</td>
                  <td className="py-1 text-right">{c.input_tokens.toLocaleString()}</td>
                  <td className="py-1 text-right">{c.output_tokens.toLocaleString()}</td>
                  <td className="py-1 text-right">${c.cost_usd.toFixed(4)}</td>
                </tr>
              ))}
              <tr className="border-t border-line font-semibold">
                <td className="py-1" colSpan={4}>
                  Total (cap ${live.job.cost_cap_usd.toFixed(2)})
                </td>
                <td className="py-1 text-right">${total.toFixed(4)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h3 className="mb-1.5 font-semibold">Job log</h3>
        {live.events.length === 0 ? (
          <p className="text-muted">Nothing logged yet.</p>
        ) : (
          <ol className="space-y-1 text-xs">
            {live.events.map((e) => (
              <li key={e.id} className="flex gap-2">
                <span className="shrink-0 tabular-nums text-muted">{new Date(e.created_at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
                <span>
                  <span className="font-medium">{e.agent_id === "owner" ? "You" : (AGENT_BY_ID[e.agent_id as AgentId]?.name ?? e.agent_id)}</span>{" "}
                  <span className={e.type === "error" ? "text-bad" : "text-ink/80"}>{e.message}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function AgentChat({ agent, jobId, pendingQuestion, onChanged }: { agent: AgentDef; jobId: string; pendingQuestion: string | null; onChanged: () => void }) {
  const [items, setItems] = useState<ChatMsg[]>([]);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const url = `/api/jobs/${jobId}/agents/${agent.id}/chat`;

  useEffect(() => {
    fetch(url)
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d) => setItems(d.items ?? []))
      .catch(() => {});
  }, [url]);
  useEffect(() => endRef.current?.scrollIntoView({ block: "end" }), [items, streaming]);

  async function send() {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    setNote(null);
    setDraft("");
    setItems((cur) => [...cur, { id: -Date.now(), role: "user", text }]);
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
      if (res.headers.get("content-type")?.includes("application/json")) {
        // The agent was waiting for this answer: the pipeline resumed.
        setNote(`Answer sent. ${agent.name} is continuing the job.`);
        return;
      }
      setStreaming("");
      let acc = "";
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (!line.startsWith("data: ")) continue;
          const e = JSON.parse(line.slice(6)) as { type: string; delta?: string; message?: string };
          if (e.type === "text") {
            acc += e.delta ?? "";
            setStreaming(acc);
          } else if (e.type === "error") setNote(e.message ?? "Something went wrong.");
        }
      }
      if (acc.trim()) setItems((cur) => [...cur, { id: -Date.now() - 1, role: "assistant", text: acc.trim() }]);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setStreaming(null);
      setBusy(false);
      onChanged();
    }
  }

  return (
    <>
      <div className="flex-1 space-y-2 overflow-y-auto p-4">
        {pendingQuestion && (
          <p className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
            <span className="font-medium">{agent.name} is waiting for your answer:</span> {pendingQuestion}
          </p>
        )}
        {items.length === 0 && !pendingQuestion && (
          <p className="text-sm text-muted">
            Ask {agent.name} about their work on this job. To change their work, use “Request changes” at an approval step.
          </p>
        )}
        {items.map((m) => (
          <div key={m.id} className={`max-w-[88%] rounded-2xl px-3 py-2 text-sm ${m.role === "user" ? "ml-auto bg-accent text-white" : "border border-line bg-paper"}`}>
            {m.role === "assistant" ? <Markdown text={m.text} className="md md-chat" /> : m.text}
          </div>
        ))}
        {streaming !== null && (
          <div className="max-w-[88%] rounded-2xl border border-line bg-paper px-3 py-2 text-sm">
            {streaming ? <Markdown text={streaming} className="md md-chat" /> : <span className="text-muted">{agent.name} is thinking…</span>}
          </div>
        )}
        {note && <p className="text-xs text-muted">{note}</p>}
        <div ref={endRef} />
      </div>
      <form
        className="flex gap-2 border-t border-line p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={pendingQuestion ? `Answer ${agent.name}…` : `Message ${agent.name}…`}
          aria-label={`Message ${agent.name}`}
          className="min-w-0 flex-1 rounded-lg border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-accent"
        />
        <button type="submit" disabled={busy || !draft.trim()} className="rounded-lg bg-accent px-3 text-sm font-medium text-white disabled:opacity-40">
          {busy ? "…" : "Send"}
        </button>
      </form>
    </>
  );
}

export function AgentPanel({
  agent,
  status,
  runs,
  jobId,
  live,
  hana,
  onOpenHana,
  onChanged,
  onClose,
}: {
  agent: AgentDef;
  status: AgentStatus;
  runs: AgentRunRow[];
  jobId: string | null;
  live: JobLive | null;
  /** Hana's overview, for Sam's summary. */
  hana?: HanaOverview | null;
  onOpenHana?: () => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const pendingQuestion = live?.question?.agentId === agent.id ? live.question.question : null;
  const [tab, setTab] = useState<Tab>(pendingQuestion ? "chat" : "output");
  const [view, setView] = useState<"md" | "json">("md");
  // Newest run's summary/error, plus the newest run that produced a document.
  const newest = runs[0];
  const withOutput = runs.find((r) => r.output_md || r.output_json);
  const latest = newest && withOutput ? { ...newest, output_md: withOutput.output_md, output_json: withOutput.output_json } : newest;
  const isSam = agent.id === "sam";

  return (
    <aside aria-label={`${agent.name} panel`} className="flex h-full w-full flex-col border-l border-line bg-panel shadow-xl sm:w-[480px]">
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
            className={`rounded-t-md px-3 py-1.5 ${tab === t ? "border-b-2 border-accent font-medium text-ink" : "text-muted hover:text-ink"}`}
          >
            {t === "output" ? (isSam ? "Job log & costs" : "Latest output") : t === "history" ? `History (${runs.length})` : "Chat"}
          </button>
        ))}
      </div>

      {tab !== "chat" && (
        <div className="flex-1 overflow-y-auto p-4">
          {tab === "output" && isSam && hana && (
            <div className="mb-4">
              <HanaSummary hana={hana} onOpen={onOpenHana ?? (() => {})} />
            </div>
          )}
          {tab === "output" && isSam && (live ? <JobLog live={live} /> : <p className="text-sm text-muted">Select a job to see its log.</p>)}

          {tab === "output" && jobId && live && agent.id === "kai" && (
            <div className="mb-3">
              <PushPanel jobId={jobId} live={live} onChanged={onChanged} />
            </div>
          )}
          {tab === "output" && jobId && live && agent.id === "leo" && (
            <div className="mb-3">
              <ProposalPanel jobId={jobId} live={live} onChanged={onChanged} />
            </div>
          )}
          {tab === "output" && jobId && live && isSam && live.hasFiles && (
            <div className="mb-4">
              <PackagePanel jobId={jobId} live={live} />
            </div>
          )}
          {tab === "output" && jobId && live && agent.id === "rosa" && (
            <div className="mb-3">
              <TestRunPanel jobId={jobId} live={live} onChanged={onChanged} />
            </div>
          )}

          {tab === "output" &&
            !isSam &&
            (latest ? (
              <div className="space-y-3">
                {latest.summary && <p className="rounded-lg bg-paper px-3 py-2 text-sm">{latest.summary}</p>}
                {latest.error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{latest.error}</p>}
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
                {latest.output_md && (view === "md" || !latest.output_json) && <Markdown text={latest.output_md} />}
                {latest.output_json && (view === "json" || !latest.output_md) && <JsonView text={latest.output_json} />}
                {!latest.output_md && !latest.output_json && !latest.error && <p className="text-sm text-muted">Working on it… output will appear here.</p>}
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
                  {r.error && <p className="mt-1 text-xs text-bad">{r.error}</p>}
                  <p className="mt-1 text-xs tabular-nums text-muted">
                    {r.input_tokens.toLocaleString()} in · {r.output_tokens.toLocaleString()} out · ${r.cost_usd.toFixed(4)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === "chat" &&
        (agent.id === "maya" ? (
          <p className="flex-1 p-4 text-sm text-muted">Maya talks with you in the main chat at the bottom of the screen.</p>
        ) : jobId ? (
          <AgentChat agent={agent} jobId={jobId} pendingQuestion={pendingQuestion} onChanged={onChanged} />
        ) : (
          <p className="flex-1 p-4 text-sm text-muted">Select a job first.</p>
        ))}
    </aside>
  );
}
