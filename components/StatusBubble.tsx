import type { AgentStatus } from "@/config/agents";

export const STATUS_TEXT: Record<AgentStatus, string> = {
  idle: "Idle",
  thinking: "Thinking",
  waiting: "Waiting for you",
  done: "Done",
  error: "Error",
};

export function StatusBubble({ status }: { status: AgentStatus }) {
  const base =
    "relative inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-medium shadow-sm";
  const tail = "absolute left-1/2 top-full h-1.5 w-1.5 -translate-x-1/2 -translate-y-[3px] rotate-45 border-b border-r";

  switch (status) {
    case "thinking":
      return (
        <span className={`${base} border-line bg-white text-ink`} aria-label="Thinking">
          <span className="think-dot inline-block h-1.5 w-1.5 rounded-full bg-ink" />
          <span className="think-dot inline-block h-1.5 w-1.5 rounded-full bg-ink" />
          <span className="think-dot inline-block h-1.5 w-1.5 rounded-full bg-ink" />
          <span className={`${tail} border-line bg-white`} />
        </span>
      );
    case "waiting":
      return (
        <span className={`${base} waiting-pulse border-amber-300 bg-amber-50 text-amber-800`}>
          <span aria-hidden>✋</span> Needs you
          <span className={`${tail} border-amber-300 bg-amber-50`} />
        </span>
      );
    case "done":
      return (
        <span className={`${base} border-emerald-200 bg-emerald-50 text-emerald-700`}>
          <span aria-hidden>✓</span> Done
          <span className={`${tail} border-emerald-200 bg-emerald-50`} />
        </span>
      );
    case "error":
      return (
        <span className={`${base} border-red-200 bg-red-50 text-red-700`}>
          <span aria-hidden>!</span> Error
          <span className={`${tail} border-red-200 bg-red-50`} />
        </span>
      );
    default:
      return (
        <span className={`${base} border-line bg-white/80 text-muted`}>
          Idle
          <span className={`${tail} border-line bg-white`} />
        </span>
      );
  }
}
