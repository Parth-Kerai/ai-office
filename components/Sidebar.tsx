"use client";

import { STAGE_LABEL, type JobStage } from "@/config/agents";
import type { ClientWithJobs } from "./types";

export function Sidebar({
  clients,
  selectedJobId,
  onSelectJob,
  onNewJob,
  disabled,
}: {
  clients: ClientWithJobs[];
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
  onNewJob: () => void;
  /** True while Maya is answering: switching jobs mid-reply is blocked. */
  disabled: boolean;
}) {
  return (
    <nav aria-label="Clients and jobs" className="flex h-full flex-col">
      <div className="flex items-center justify-between px-4 pb-2 pt-4">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Clients</h2>
        <button
          type="button"
          onClick={onNewJob}
          disabled={disabled}
          title="Start a new job: describe the problem to Maya"
          className="rounded-md border border-line px-2 py-0.5 text-xs text-ink hover:bg-black/[0.03] disabled:cursor-not-allowed disabled:opacity-60"
        >
          + New
        </button>
      </div>
      <ul className="flex-1 space-y-3 overflow-y-auto px-2 pb-4">
        {clients.length === 0 && <li className="px-2 text-sm text-muted">No clients yet.</li>}
        {clients.map((c) => (
          <li key={c.id}>
            <div className="px-2 py-1 text-sm font-semibold text-ink">{c.name}</div>
            <ul className="space-y-1">
              {c.jobs.map((j) => {
                const active = j.id === selectedJobId;
                return (
                  <li key={j.id}>
                    <button
                      type="button"
                      onClick={() => onSelectJob(j.id)}
                      disabled={disabled}
                      aria-current={active ? "true" : undefined}
                      className={`w-full rounded-lg px-3 py-2 text-left text-sm transition ${
                        active ? "bg-accent-soft text-ink ring-1 ring-accent/30" : "text-ink/80 hover:bg-black/[0.03]"
                      }`}
                    >
                      <div className="truncate">{j.title}</div>
                      <div className="mt-0.5 flex items-center justify-between text-xs text-muted">
                        <span className="truncate">{STAGE_LABEL[j.stage as JobStage] ?? j.stage}</span>
                        <span className="tabular-nums">${j.cost_usd.toFixed(2)}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </nav>
  );
}
