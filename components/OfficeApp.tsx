"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { AGENT_BY_ID, type AgentId, type AgentStatus } from "@/config/agents";
import { deriveStatuses } from "@/lib/agent-status";
import { AgentPanel } from "./AgentPanel";
import { ChatBar } from "./ChatBar";
import { OfficeFloor } from "./OfficeFloor";
import { Sidebar } from "./Sidebar";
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

  const current = allJobs.find((x) => x.job.id === jobId) ?? null;
  const jobRuns = useMemo(() => runs.filter((r) => r.job_id === jobId), [runs, jobId]);
  const statuses: Record<AgentId, AgentStatus> = useMemo(() => {
    const s = deriveStatuses(jobRuns);
    if (mayaBusy) s.maya = "thinking";
    return s;
  }, [jobRuns, mayaBusy]);
  const agentRuns = selectedAgent ? jobRuns.filter((r) => r.agent_id === selectedAgent) : [];
  const refresh = useCallback(() => router.refresh(), [router]);

  return (
    <div className="flex h-dvh flex-col">
      <TopBar
        job={current?.job ?? null}
        clientName={current?.client.name ?? null}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
      />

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
              document.getElementById("main-chat")?.focus();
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
            />
            <p className="mt-3 text-center text-xs text-muted">
              Click a character to see their latest work and history. Talk to Maya in the chat below.
            </p>
          </div>
        </main>

        {/* right side panel */}
        {selectedAgent && (
          <div className="absolute inset-y-0 right-0 z-40 flex w-full justify-end sm:w-auto">
            <AgentPanel
              key={`${selectedAgent}-${jobId}`}
              agent={AGENT_BY_ID[selectedAgent]}
              status={statuses[selectedAgent]}
              runs={agentRuns}
              onClose={() => setSelectedAgent(null)}
            />
          </div>
        )}
      </div>

      <ChatBar
        job={current?.job ?? null}
        onJobCreated={(id) => {
          setJobId(id);
          refresh();
        }}
        onBusyChange={setMayaBusy}
        onChanged={refresh}
        onViewBrief={() => setSelectedAgent("maya")}
      />
    </div>
  );
}
