"use client";

import { useState } from "react";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import { isPipelineStage } from "@/lib/job-state";
import type { ChangeState } from "@/lib/job-tools";
import type { TableOfferView } from "@/lib/save-words";
import { JobTools } from "./JobTools";
import type { JobRow } from "./types";

export interface JobLive {
  job: { id: string; stage: string; status: string; cost_usd: number; cost_cap_usd: number; title: string };
  running: boolean;
  gate: null | "architecture" | "qa_stuck";
  question: null | { agentId: string; question: string };
  error: null | { agentId: string; message: string };
  qaLoops: number;
  events: Array<{ id: number; agent_id: string; type: string; message: string; created_at: string }>;
  costs: Array<{ agent_id: string; calls: number; input_tokens: number; output_tokens: number; cost_usd: number }>;
  folder: string;
  hasBuild: boolean;
  hasFiles: boolean;
  proposal: null | { tierIsCurrent: boolean };
  n8n: null | { workflowId: string; url: string; errorWorkflowId: string | null; errorUrl: string | null; verified: boolean; pushedAt: string };
  testRun: null | {
    workflowId: string; url: string; trigger: "webhook" | "manual"; webhookPath: string | null; changes: string[]; todo?: string[]; createdAt: string;
    results: Record<string, { status: "pass" | "fail" | "not_run"; message: string; executionId: string | null; failedNode: string | null; nodesRun: string[]; at: string }>;
  };
  testable: { ok: true; trigger: "webhook" | "manual" } | { ok: false; reason: string };
  /** Kai's check of every step: the owner's list, the data tables the office could make ("Create missing tables") and the address to paste. */
  handover?: null | { checkedAt?: string; live?: boolean; steps?: number; owner?: string[]; later?: string[]; make?: TableOfferView[]; addresses?: Array<{ step: string; method: string; url: string }> };
  /** The job's own data tables in n8n: the ones the office made, and the owner's own that nothing else uses. */
  tables?: Array<{ name: string; made: boolean }>;
  /** The "[TEST]" data tables the office made in n8n for this job's test copies (it never deletes one). */
  testTables?: string[];
  /** Tables the office made for its tests that something else uses now: never the office's again, and not to be deleted. */
  testTablesUsed?: Array<{ name: string; by: string[] }>;
  /** "Test and fix": the office runs the tests in n8n by itself and fixes what fails. */
  selfFix?: {
    available: boolean;
    ask: null | {
      writes: Array<{ step: string; app: string }>;
      messages: Array<{ nodeType: string; app: string; steps: string[]; param: string | null; login: string | null; choices: Array<{ name: string; value: string }> }>;
    };
    answered: null | { allowWrites: boolean; testChannels: Array<{ nodeType: string; label: string }> };
    state: null | {
      status: "running" | "passed" | "needs_owner" | "stopped" | "paused" | "failed";
      spentUsd: number; limitUsd: number; now: string; summary: string; ownerSteps: string[]; notTested: string[];
      tries: Array<{ test: string; run: number; status: "pass" | "fail" | "not_run"; message: string; executionId: string | null; step?: string | null; cause?: string; fixBy?: string; fix?: string }>;
    };
  };
  /** The finish line: the tested build in the real workflow (or why not yet), and the go-live list. */
  finish?: null | {
    status: "applied" | "needs_approval" | "not_pushed" | "rolled_back";
    at: string; url: string | null; created: boolean; wasLive: boolean; reasons: string[]; changes: string[]; backups: Array<{ workflowId: string }>; list: string[];
  };
  /** "Fix or change this job": the owner's last change request and where it stands. */
  change?: null | ChangeState;
  /** Is the job's build the one its tests passed on? "not_passed": Push asks first, and the bar says so. */
  tested?: "passed" | "not_passed" | "never";
  payloads: Array<{ fileName: string; description: string }>;
  ownerEmailSet: boolean;
  testSheetSet: boolean;
}

async function post(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

const nameOf = (id: string) => AGENT_BY_ID[id as AgentId]?.name ?? "The team";

/**
 * Bottom bar while the team (not Maya) has the job: live status, human gates
 * (Approve / Request changes), agent questions, failures and the cost cap.
 */
export function TeamBar({
  job,
  live,
  liveMessage,
  onChanged,
  onOpenAgent,
  onDeleted,
}: {
  job: JobRow;
  live: JobLive | null;
  liveMessage: string | null;
  onChanged: () => void;
  onOpenAgent: (id: AgentId) => void;
  /** The job was deleted: it is no longer in the office. */
  onDeleted: () => void;
}) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"idle" | "changes">("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setText("");
      setMode("idle");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const base = `/api/jobs/${job.id}`;
  const nextCap = Math.ceil(job.cost_cap_usd + 2);

  const btn = "rounded-lg border border-line bg-panel px-3 py-1.5 text-sm hover:bg-black/[0.03] disabled:opacity-40";
  const primary = "rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";
  const good = "rounded-lg bg-ok px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";
  const input = "min-h-[40px] w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20";

  let body: React.ReactNode;

  if (!live) {
    body = <p className="text-sm text-muted">Loading job status…</p>;
  } else if (live.running) {
    body = (
      <div className="flex items-center gap-2 text-sm" role="status">
        <span className="flex gap-0.5" aria-hidden>
          <span className="think-dot h-1.5 w-1.5 rounded-full bg-accent" />
          <span className="think-dot h-1.5 w-1.5 rounded-full bg-accent" />
          <span className="think-dot h-1.5 w-1.5 rounded-full bg-accent" />
        </span>
        <span className="font-medium">{liveMessage ?? "The team is working…"}</span>
        <span className="text-xs text-muted">You can close this tab; work continues.</span>
      </div>
    );
  } else if (job.status === "paused") {
    body = (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>
          <span className="font-medium">Paused.</span> This job reached its ${job.cost_cap_usd.toFixed(2)} cost cap (spent ${job.cost_usd.toFixed(2)}).
        </span>
        <button
          type="button"
          disabled={busy}
          className={`ml-auto ${primary}`}
          onClick={() =>
            act(async () => {
              await post(`${base}/cap`, { capUsd: nextCap });
              if (isPipelineStage(job.stage) && !live.gate && !live.question) await post(`${base}/resume`);
            })
          }
        >
          Raise cap to ${nextCap.toFixed(2)} and continue
        </button>
      </div>
    );
  } else if (live.question) {
    const who = nameOf(live.question.agentId);
    body = (
      <form
        className="space-y-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) act(() => post(`${base}/answer`, { text }));
        }}
      >
        <p>
          <span className="font-medium">{who} asks:</span> {live.question.question}
        </p>
        <div className="flex items-end gap-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} placeholder={`Answer ${who}…`} className={input} aria-label={`Answer ${who}`} />
          <button type="submit" disabled={busy || !text.trim()} className={primary}>
            Send answer
          </button>
        </div>
      </form>
    );
  } else if (live.gate) {
    const arch = live.gate === "architecture";
    body = (
      <div className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            <span className="font-medium">{arch ? "Lena's architecture is ready." : `Kai and Rosa didn't agree after ${live.qaLoops} rounds.`}</span>{" "}
            <span className="text-muted">
              {arch ? "Read it, then approve or say what to change." : "Deliver the workflow with Rosa's open issues, or give Kai guidance for another try."}
            </span>
          </span>
          <span className="ml-auto flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => onOpenAgent(arch ? "lena" : "rosa")}>
              {arch ? "View architecture" : "View Rosa's issues"}
            </button>
            <button type="button" className={btn} disabled={busy} onClick={() => setMode(mode === "changes" ? "idle" : "changes")}>
              {arch ? "Request changes" : "Give Kai guidance"}
            </button>
            <button type="button" className={good} disabled={busy} onClick={() => act(() => post(`${base}/gate`, { action: "approve" }))}>
              {arch ? "Approve" : "Deliver as is"}
            </button>
          </span>
        </div>
        {mode === "changes" && (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) act(() => post(`${base}/gate`, { action: "changes", text }));
            }}
          >
            <textarea
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={2}
              placeholder={arch ? "What should change? Sam sends it to Arjun or Lena." : "What should Kai do differently?"}
              className={input}
              aria-label="Requested changes"
            />
            <button type="submit" disabled={busy || text.trim().length < 3} className={primary}>
              Send
            </button>
          </form>
        )}
      </div>
    );
  } else if (live.error) {
    body = (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="min-w-0 flex-1">
          <span className="font-medium text-bad">{nameOf(live.error.agentId)} hit a problem.</span> {live.error.message}
        </span>
        <button type="button" className={btn} onClick={() => onOpenAgent((live.error!.agentId in AGENT_BY_ID ? live.error!.agentId : "sam") as AgentId)}>
          Details
        </button>
        <button type="button" disabled={busy} className={primary} onClick={() => act(() => post(`${base}/resume`))}>
          Try again
        </button>
      </div>
    );
  } else if (job.status === "done") {
    body = (
      <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium text-ok">✓ Job done.</span>
        {live.tested === "not_passed" && <span className="text-xs text-warn">The build in this package has not passed its tests: run “Test and fix” first.</span>}
        <span className="text-muted">Package saved in</span>
        <code className="max-w-full truncate rounded bg-paper px-1.5 py-0.5 text-xs" title={live.folder}>
          {live.folder}
        </code>
        <span className="ml-auto flex flex-wrap gap-2">
          <a className={primary} href={`${base}/package`} download>
            Download package
          </a>
          {live.proposal && (
            <button type="button" className={btn} onClick={() => onOpenAgent("leo")}>
              Proposal PDF
            </button>
          )}
          <button type="button" className={btn} onClick={() => onOpenAgent("kai")}>
            {live.n8n ? "Pushed to n8n ✓" : "Push to my n8n"}
          </button>
          <button type="button" className={btn} onClick={() => onOpenAgent("rosa")}>
            Test run
          </button>
          <button type="button" className={btn} onClick={() => onOpenAgent("sam")}>
            Job log &amp; costs
          </button>
        </span>
      </div>
      <JobTools key={job.id} jobId={job.id} live={live} onChanged={onChanged} onDeleted={onDeleted} />
      </>
    );
  } else if (isPipelineStage(job.stage)) {
    body = (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>
          <span className="font-medium">The team isn&apos;t working right now.</span>{" "}
          <span className="text-muted">This happens if the app was restarted mid-job.</span>
        </span>
        <button type="button" disabled={busy} className={`ml-auto ${primary}`} onClick={() => act(() => post(`${base}/resume`))}>
          Continue the job
        </button>
      </div>
    );
  } else {
    body = <p className="text-sm text-muted">Nothing to do here right now.</p>;
  }

  return (
    <div className="border-t border-line bg-panel px-3 py-3 sm:px-4">
      {error && <p className="mb-1.5 text-xs text-bad">{error}</p>}
      {body}
      <p className="mt-2 text-xs text-muted">Click a character to read their work or chat with them. Use “+ New” in the sidebar to start another job with Maya.</p>
    </div>
  );
}
