"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENT_BY_ID, type AgentId, type AgentStatus } from "@/config/agents";
import { deriveStatuses } from "@/lib/agent-status";
import { isMayaStage } from "@/lib/job-state";
import { AgentPanel } from "./AgentPanel";
import type { HanaOverview } from "@/lib/hana/service";
import { ChatBar } from "./ChatBar";
import { HanaPanel } from "./HanaPanel";
import { OfficeFloor } from "./OfficeFloor";
import { Sidebar } from "./Sidebar";
import { TeamBar, type JobLive } from "./TeamBar";
import { TopBar } from "./TopBar";
import type { AgentRunRow, ClientWithJobs } from "./types";

export function OfficeApp({ clients, runs }: { clients: ClientWithJobs[]; runs: AgentRunRow[] }) {
  const router = useRouter();
  const allJobs = useMemo(() => clients.flatMap((c) => c.jobs.map((j) => ({ job: j, client: c }))), [clients]);
  const [jobId, setJobId] = useState<string | null>(
    (allJobs.find((x) => x.job.status !== "done") ?? allJobs[0])?.job.id ?? null,
  );
  const [selectedAgent, setSelectedAgent] = useState<AgentId | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [mayaBusy, setMayaBusy] = useState(false);
  const [live, setLive] = useState<JobLive | null>(null);
  const [liveMessage, setLiveMessage] = useState<string | null>(null);
  const [hana, setHana] = useState<HanaOverview | null>(null);

  // Hana watches n8n whatever job is selected: refresh her light every minute.
  const loadHana = useCallback(async () => {
    try {
      const res = await fetch("/api/hana");
      if (res.ok) setHana(await res.json());
    } catch {
      /* offline: keep the last state */
    }
  }, []);
  useEffect(() => {
    loadHana();
    const t = setInterval(loadHana, 60_000);
    return () => clearInterval(t);
  }, [loadHana]);

  /** Opens a job that was just created outside the chat ("Start redesign job" on one of Hana's tasks). */
  const openJob = useCallback(
    (id: string) => {
      setJobId(id);
      setSelectedAgent(null);
      setSidebarOpen(false);
      router.refresh(); // bring the new job into the client list
      loadHana();
    },
    [router, loadHana],
  );

  const current = allJobs.find((x) => x.job.id === jobId) ?? null;
  const jobRuns = useMemo(() => runs.filter((r) => r.job_id === jobId), [runs, jobId]);
  const statuses: Record<AgentId, AgentStatus> = useMemo(() => {
    const s = deriveStatuses(jobRuns);
    if (mayaBusy) s.maya = "thinking";
    if (live?.question && live.question.agentId in s) s[live.question.agentId as AgentId] = "waiting";
    // "Test and fix" is running: Rosa is testing in n8n the whole time, except while Kai is fixing the build.
    if (live?.selfFix?.state?.status === "running" && s.kai !== "thinking") s.rosa = "thinking";
    return s;
  }, [jobRuns, mayaBusy, live]);
  const agentRuns = selectedAgent ? jobRuns.filter((r) => r.agent_id === selectedAgent) : [];

  /** Reload server data (runs, job list) and this job's live state. */
  const refresh = useCallback(async () => {
    router.refresh();
    if (!jobId) return setLive(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}/state`);
      if (res.ok) setLive(await res.json());
    } catch {
      /* offline: keep the last state */
    }
  }, [router, jobId]);

  // Load state when the job changes, and follow the team's progress over SSE.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setLive(null);
    setLiveMessage(null);
    if (!jobId) return;
    refresh();
    const es = new EventSource(`/api/jobs/${jobId}/stream`);
    es.onmessage = (ev) => {
      try {
        const e = JSON.parse(ev.data) as { message?: string };
        if (e.message) setLiveMessage(e.message);
      } catch {
        /* ignore malformed events */
      }
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(refresh, 250);
    };
    return () => {
      es.close();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [jobId, refresh]);

  const job = current?.job ?? null;
  const teamHasJob = job !== null && !isMayaStage(job.stage);

  return (
    <div className="flex h-dvh flex-col">
      <TopBar job={job} clientName={current?.client.name ?? null} onToggleSidebar={() => setSidebarOpen((o) => !o)} />

      <div className="relative flex min-h-0 flex-1">
        {/* left sidebar: static on large screens, drawer on small */}
        <div
          className={`${sidebarOpen ? "translate-x-0" : "-translate-x-full"} absolute inset-y-0 left-0 z-30 w-72 border-r border-line bg-panel shadow-lg transition-transform lg:static lg:w-64 lg:translate-x-0 lg:shadow-none`}
        >
          <Sidebar
            clients={clients}
            selectedJobId={jobId}
            onSelectJob={(id) => {
              setJobId(id);
              setSidebarOpen(false);
            }}
            onNewJob={() => {
              setJobId(null);
              setSelectedAgent(null);
              setSidebarOpen(false);
              setTimeout(() => document.getElementById("main-chat")?.focus(), 50);
            }}
            disabled={mayaBusy}
          />
        </div>
        {sidebarOpen && (
          <button
            type="button"
            aria-label="Close clients list"
            className="absolute inset-0 z-20 bg-black/20 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* the office */}
        <main className="min-w-0 flex-1 overflow-auto p-3 sm:p-5">
          <div className="mx-auto max-w-[1200px]">
            <OfficeFloor
              statuses={statuses}
              selected={selectedAgent}
              onSelect={(id) => setSelectedAgent((cur) => (cur === id ? null : id))}
              hanaLight={hana ? { color: hana.light, open: hana.open.length } : undefined}
            />
            <p className="mt-3 text-center text-xs text-muted">
              Click a character to see their latest work and history, or to chat with them.
            </p>
          </div>
        </main>

        {/* right side panel */}
        {selectedAgent === "hana" && (
          <div className="absolute inset-y-0 right-0 z-40 flex w-full justify-end sm:w-auto">
            <HanaPanel agent={AGENT_BY_ID.hana} overview={hana} onChanged={loadHana} onClose={() => setSelectedAgent(null)} onOpenJob={openJob} />
          </div>
        )}
        {selectedAgent && selectedAgent !== "hana" && (
          <div className="absolute inset-y-0 right-0 z-40 flex w-full justify-end sm:w-auto">
            <AgentPanel
              key={`${selectedAgent}-${jobId}`}
              agent={AGENT_BY_ID[selectedAgent]}
              status={statuses[selectedAgent]}
              runs={agentRuns}
              jobId={jobId}
              live={live}
              hana={hana}
              onOpenHana={() => setSelectedAgent("hana")}
              onHanaChanged={loadHana}
              onOpenJob={openJob}
              onChanged={refresh}
              onClose={() => setSelectedAgent(null)}
            />
          </div>
        )}
      </div>

      {teamHasJob ? (
        <TeamBar
          job={job}
          live={live}
          liveMessage={liveMessage}
          onChanged={refresh}
          onOpenAgent={setSelectedAgent}
          onDeleted={() => {
            // The job is gone: back to the empty desk, with the list read again.
            setJobId(null);
            setSelectedAgent(null);
            router.refresh();
            loadHana();
          }}
        />
      ) : (
        <ChatBar
          job={job}
          onJobCreated={(id) => {
            setJobId(id);
            router.refresh();
          }}
          onBusyChange={setMayaBusy}
          onChanged={refresh}
          onViewBrief={() => setSelectedAgent("maya")}
        />
      )}
    </div>
  );
}
