"use client";

import Link from "next/link";
import { JOB_STAGES, STAGE_LABEL, type JobStage } from "@/config/agents";
import type { JobRow } from "./types";

export function TopBar({
  job,
  clientName,
  onToggleSidebar,
  onDemoStatuses,
}: {
  job: JobRow | null;
  clientName: string | null;
  onToggleSidebar: () => void;
  onDemoStatuses: () => void;
}) {
  const stageIdx = job ? JOB_STAGES.indexOf(job.stage as JobStage) : -1;
  const pct = job ? Math.min(100, (job.cost_usd / job.cost_cap_usd) * 100) : 0;

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-panel px-4 py-2.5">
      <button
        type="button"
        onClick={onToggleSidebar}
        className="rounded-md border border-line px-2 py-1 text-sm lg:hidden"
        aria-label="Show clients and jobs"
      >
        ☰
      </button>
      <div className="flex items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-accent text-sm font-bold text-white">AI</span>
        <span className="font-semibold">AI Office</span>
      </div>

      {job ? (
        <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-x-5 gap-y-1 text-sm lg:order-none lg:flex-1 lg:basis-auto">
          <div className="min-w-0">
            <span className="text-muted">{clientName} · </span>
            <span className="font-medium">{job.title}</span>
          </div>
          <div className="flex items-center gap-2" title={STAGE_LABEL[job.stage as JobStage]}>
            <span className="text-muted">Stage</span>
            <ol className="flex gap-1" aria-label={`Stage ${stageIdx + 1} of ${JOB_STAGES.length}`}>
              {JOB_STAGES.map((s, i) => (
                <li
                  key={s}
                  title={STAGE_LABEL[s]}
                  className={`h-1.5 w-4 rounded-full ${i < stageIdx ? "bg-accent" : i === stageIdx ? "bg-accent/60" : "bg-line"}`}
                />
              ))}
            </ol>
            <span className="font-medium">{STAGE_LABEL[job.stage as JobStage] ?? job.stage}</span>
          </div>
          <div className="flex items-center gap-2" title="API cost so far for this job">
            <span className="text-muted">Cost</span>
            <span className="font-semibold tabular-nums">${job.cost_usd.toFixed(2)}</span>
            <span className="text-xs text-muted">of ${job.cost_cap_usd.toFixed(2)} cap</span>
            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-line">
              <span className={`block h-full ${pct >= 90 ? "bg-bad" : "bg-ok"}`} style={{ width: `${pct}%` }} />
            </span>
          </div>
        </div>
      ) : (
        <div className="order-last basis-full text-sm text-muted lg:order-none lg:flex-1 lg:basis-auto">No job selected</div>
      )}

      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          onClick={onDemoStatuses}
          className="rounded-md border border-dashed border-line px-2.5 py-1 text-xs text-muted hover:text-ink"
          title="Phase 1 demo: cycle through every status bubble"
        >
          Demo statuses
        </button>
        <Link href="/settings" className="rounded-md border border-line px-2.5 py-1 text-sm hover:bg-black/[0.03]">
          Settings
        </Link>
      </div>
    </header>
  );
}
