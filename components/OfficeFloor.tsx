"use client";

import { AGENTS, type AgentId, type AgentStatus } from "@/config/agents";
import { AgentDesk } from "./AgentDesk";

function Plant({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <circle r="22" fill="#e9e2d4" stroke="#d6ccb8" strokeWidth="2" />
      <g fill="#5f9e6e">
        <ellipse cx="-9" cy="-6" rx="11" ry="6" transform="rotate(-35 -9 -6)" />
        <ellipse cx="9" cy="-7" rx="11" ry="6" transform="rotate(35 9 -7)" />
        <ellipse cx="-7" cy="8" rx="11" ry="6" transform="rotate(30 -7 8)" />
        <ellipse cx="8" cy="8" rx="11" ry="6" transform="rotate(-30 8 8)" />
      </g>
      <circle r="7" fill="#4c8a5c" />
    </g>
  );
}

/** Top-down open-plan office. The SVG uses a 1000x600 grid that matches the 5:3 container. */
export function OfficeFloor({
  statuses,
  selected,
  onSelect,
  hanaLight,
}: {
  statuses: Record<AgentId, AgentStatus>;
  selected: AgentId | null;
  onSelect: (id: AgentId) => void;
  hanaLight?: { color: "green" | "amber" | "red"; open: number };
}) {
  return (
    <div className="relative aspect-[5/3] w-full min-w-[760px] [container-type:inline-size]">
      <svg viewBox="0 0 1000 600" className="absolute inset-0 h-full w-full" aria-hidden>
        <defs>
          <pattern id="planks" width="120" height="40" patternUnits="userSpaceOnUse">
            <rect width="120" height="40" fill="#efe7d8" />
            <path d="M0 39.5 H120 M60 0 V40" stroke="#e3d8c4" strokeWidth="1" />
          </pattern>
          <pattern id="rugDots" width="16" height="16" patternUnits="userSpaceOnUse">
            <rect width="16" height="16" fill="#dfe9e6" />
            <circle cx="8" cy="8" r="1.4" fill="#c8d9d4" />
          </pattern>
        </defs>

        {/* floor + walls */}
        <rect x="0" y="0" width="1000" height="600" rx="18" fill="url(#planks)" />
        <rect x="4" y="4" width="992" height="592" rx="16" fill="none" stroke="#cfc4b0" strokeWidth="8" />
        {/* windows along the top wall */}
        {[90, 290, 490, 690, 890].map((x) => (
          <rect key={x} x={x - 60} y="1" width="120" height="7" rx="3" fill="#b9dcef" />
        ))}
        {/* entrance (bottom-left), next to reception */}
        <rect x="230" y="592" width="90" height="8" fill="#efe7d8" />
        <path d="M230 596 A60 60 0 0 1 290 540" stroke="#cfc4b0" strokeWidth="2" fill="none" strokeDasharray="4 4" />

        {/* reception rug */}
        <rect x="40" y="410" width="190" height="165" rx="14" fill="#f3e3d3" opacity="0.8" />

        {/* meeting area */}
        <rect x="330" y="235" width="340" height="140" rx="26" fill="url(#rugDots)" />
        {[390, 450, 510, 570].map((x) => (
          <g key={x}>
            <rect x={x - 14} y="252" width="28" height="18" rx="7" fill="#7d8a99" />
            <rect x={x - 14} y="340" width="28" height="18" rx="7" fill="#7d8a99" />
          </g>
        ))}
        <rect x="350" y="268" width="250" height="72" rx="34" fill="#d7bf9a" stroke="#b89a70" strokeWidth="2" />
        <rect x="430" y="292" width="34" height="22" rx="3" fill="#ffffff" opacity="0.9" />
        <circle cx="520" cy="303" r="7" fill="#9fbfb4" />
        <text x="475" y="398" textAnchor="middle" fontSize="13" fill="#8a7c66" fontWeight="600" letterSpacing="2">
          MEETING TABLE
        </text>

        {/* whiteboard on the left wall */}
        <g>
          <rect x="10" y="218" width="16" height="160" rx="3" fill="#ffffff" stroke="#9aa5b1" strokeWidth="2" />
          <path d="M14 240 h8 M14 250 h6 M14 300 h8 M14 310 h5" stroke="#3d8bfd" strokeWidth="1.6" />
          <rect x="13.5" y="262" width="9" height="22" rx="1.5" fill="none" stroke="#e07a5f" strokeWidth="1.5" />
          <path d="M18 284 v10" stroke="#2f9e6a" strokeWidth="1.5" />
          <rect x="13.5" y="330" width="9" height="22" rx="1.5" fill="none" stroke="#7c5cd6" strokeWidth="1.5" />
          <text x="44" y="303" fontSize="11" fill="#8a7c66" fontWeight="600" transform="rotate(-90 44 303)" textAnchor="middle" letterSpacing="2">
            WHITEBOARD
          </text>
        </g>

        {/* water cooler + bookshelf on the right wall */}
        <g>
          <rect x="940" y="420" width="44" height="120" rx="6" fill="#d7cbb6" stroke="#bfae92" strokeWidth="2" />
          {[440, 470, 500].map((y) => (
            <g key={y}>
              <rect x="946" y={y} width="8" height="22" rx="1" fill="#3d8bfd" opacity="0.7" />
              <rect x="956" y={y + 3} width="8" height="19" rx="1" fill="#e07a5f" opacity="0.7" />
              <rect x="966" y={y} width="10" height="22" rx="1" fill="#2f9e6a" opacity="0.7" />
            </g>
          ))}
          <circle cx="962" cy="140" r="17" fill="#cfe8f5" stroke="#9cc8de" strokeWidth="2" />
          <circle cx="962" cy="140" r="8" fill="#9cc8de" />
        </g>

        {/* plants */}
        <Plant x={48} y={48} />
        <Plant x={952} y={52} s={0.9} />
        <Plant x={952} y={560} s={0.9} />
        <Plant x={290} y={150} s={0.75} />
        <Plant x={710} y={150} s={0.75} />
        <Plant x={290} y={470} s={0.75} />
        <Plant x={500} y={150} s={0.6} />
      </svg>

      {AGENTS.map((agent) => (
        <AgentDesk
          key={agent.id}
          agent={agent}
          status={statuses[agent.id]}
          selected={selected === agent.id}
          onSelect={() => onSelect(agent.id)}
          light={agent.id === "hana" ? hanaLight : undefined}
        />
      ))}
    </div>
  );
}
