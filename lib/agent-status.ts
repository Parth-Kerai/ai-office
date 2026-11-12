import { AGENTS, AGENT_STATUSES, type AgentId, type AgentStatus } from "../config/agents";

interface RunLike {
  agent_id: string;
  status: string;
  started_at: string;
}

function isStatus(s: string): s is AgentStatus {
  return (AGENT_STATUSES as readonly string[]).includes(s);
}

/** Each agent's status = status of its most recent run in the job; no run = idle. */
export function deriveStatuses(runs: RunLike[]): Record<AgentId, AgentStatus> {
  const out = Object.fromEntries(AGENTS.map((a) => [a.id, "idle"])) as Record<AgentId, AgentStatus>;
  const latest = new Map<string, RunLike>();
  for (const r of runs) {
    const prev = latest.get(r.agent_id);
    if (!prev || r.started_at > prev.started_at) latest.set(r.agent_id, r);
  }
  for (const [agentId, run] of latest) {
    if (agentId in out && isStatus(run.status)) out[agentId as AgentId] = run.status;
  }
  return out;
}

/** Phase 1 demo: spread all five statuses across the team, shifted by `step`. */
export function demoStatuses(step: number): Record<AgentId, AgentStatus> {
  return Object.fromEntries(
    AGENTS.map((a, i) => [a.id, AGENT_STATUSES[(i + step) % AGENT_STATUSES.length]]),
  ) as Record<AgentId, AgentStatus>;
}
