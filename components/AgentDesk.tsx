"use client";

import type { AgentDef, AgentStatus } from "@/config/agents";
import { Character } from "./Character";
import { StatusBubble, STATUS_TEXT } from "./StatusBubble";

export function AgentDesk({
  agent,
  status,
  selected,
  onSelect,
  light,
}: {
  agent: AgentDef;
  status: AgentStatus;
  selected: boolean;
  onSelect: () => void;
  /** Hana only: green/amber/red light with the number of open problems. */
  light?: { color: "green" | "amber" | "red"; open: number };
}) {
  const reception = agent.id === "maya";

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={`${agent.name}, ${agent.role}. Status: ${light ? (light.open ? `${light.open} open problem${light.open === 1 ? "" : "s"}` : "all good") : STATUS_TEXT[status]}. Open panel.`}
      className="group absolute -translate-x-1/2 -translate-y-1/2 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-accent"
      style={{ left: `${agent.desk.x}%`, top: `${agent.desk.y}%`, width: "15cqw" }}
    >
      {/* status bubble */}
      <div
        className="pointer-events-none absolute left-1/2 z-10 -translate-x-1/2"
        style={{ top: "-2.2cqw", fontSize: "max(9px, 0.95cqw)" }}
      >
        {light ? (
          <span
            className={`relative inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-medium shadow-sm ${
              light.color === "red" ? "border-red-200 bg-red-50 text-red-700" : light.color === "amber" ? "waiting-pulse border-amber-300 bg-amber-50 text-amber-800" : "border-emerald-200 bg-emerald-50 text-emerald-700"
            }`}
          >
            <span className={`inline-block h-1.5 w-1.5 rounded-full ${light.color === "red" ? "bg-bad" : light.color === "amber" ? "bg-warn" : "bg-ok"}`} />
            {light.open ? `${light.open} problem${light.open === 1 ? "" : "s"}` : "All good"}
          </span>
        ) : (
          <StatusBubble status={status} />
        )}
      </div>

      <svg viewBox="0 0 120 92" className="w-full overflow-visible">
        {/* selection glow */}
        {selected && <ellipse cx="60" cy="62" rx="62" ry="34" fill={agent.color} opacity="0.12" />}
        {/* chair back */}
        <rect x="38" y="22" width="44" height="40" rx="14" fill="#4b5563" opacity="0.85" />
        {/* character */}
        <g className="breathe">
          <svg x="30" y="-2" width="60" height="70" viewBox="0 0 60 70" overflow="visible">
            <Character look={agent.look} title={agent.name} />
          </svg>
        </g>
        {/* desk */}
        {reception ? (
          <path d="M2 62 Q60 46 118 62 L118 88 Q60 74 2 88 Z" fill="#b98f62" stroke="#9c7548" strokeWidth="1.5" />
        ) : (
          <rect x="4" y="58" width="112" height="30" rx="5" fill="var(--color-wood)" stroke="var(--color-wood-dark)" strokeWidth="1.5" />
        )}
        {/* monitor (seen from behind, to the side) */}
        <rect x="80" y="44" width="30" height="19" rx="2.5" fill="#2d3748" />
        <rect x="92" y="62" width="6" height="5" fill="#2d3748" />
        {/* keyboard + mug + papers */}
        <rect x="44" y="66" width="32" height="7" rx="1.5" fill="#e5e7eb" stroke="#cbd5e1" strokeWidth="0.8" />
        <circle cx="16" cy="70" r="4.5" fill={agent.color} />
        <circle cx="16" cy="70" r="2.6" fill="#7b4b2a" />
        <rect x="24" y="67" width="12" height="15" rx="1" fill="#ffffff" stroke="#e2e8f0" strokeWidth="0.8" transform="rotate(-8 30 74)" />
      </svg>

      {/* name tag */}
      <div
        className="mx-auto -mt-[0.4cqw] w-fit rounded-md border border-line bg-white/95 px-2 py-0.5 text-center shadow-sm transition group-hover:shadow"
        style={{ borderTop: `3px solid ${agent.color}` }}
      >
        <div className="font-semibold leading-tight text-ink" style={{ fontSize: "max(10px, 1.05cqw)" }}>
          {agent.name}
        </div>
        <div className="leading-tight text-muted" style={{ fontSize: "max(8.5px, 0.8cqw)" }}>
          {agent.role}
        </div>
      </div>
    </button>
  );
}
