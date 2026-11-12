import type { AgentLook } from "@/config/agents";

/** Original, simple character drawn in SVG. viewBox 0 0 60 70 (head + shoulders). */
export function Character({ look, title }: { look: AgentLook; title?: string }) {
  const { skin, hair, hairStyle, shirt, accessory } = look;
  const cap = "M16.5 25 A13.5 13.5 0 0 1 43.5 25 C38 18.5 22 18.5 16.5 25 Z";

  return (
    <svg viewBox="0 0 60 70" className="h-full w-full overflow-visible" role="img" aria-label={title}>
      {/* hair behind head */}
      {hairStyle === "long" && <path d="M15 24 Q14 50 19 58 L41 58 Q46 50 45 24 Z" fill={hair} />}
      {hairStyle === "bob" && <path d="M15.5 24 Q15 36 18 39 L42 39 Q45 36 44.5 24 Z" fill={hair} />}
      {hairStyle === "ponytail" && <ellipse cx="45" cy="30" rx="5" ry="10" fill={hair} transform="rotate(18 45 30)" />}
      {hairStyle === "bun" && <circle cx="30" cy="10.5" r="6" fill={hair} />}

      {/* shoulders / shirt */}
      <path d="M8 70 Q8 50 22 46 L38 46 Q52 50 52 70 Z" fill={shirt} />
      <path d="M25 46 L30 53 L35 46 Z" fill="#ffffff" opacity="0.85" />
      {/* neck */}
      <rect x="26" y="37" width="8" height="10" rx="3" fill={skin} />
      {/* head */}
      <circle cx="30" cy="26" r="13" fill={skin} />
      {/* ears */}
      <circle cx="17" cy="27" r="2.4" fill={skin} />
      <circle cx="43" cy="27" r="2.4" fill={skin} />

      {/* face */}
      <circle cx="25" cy="27.5" r="1.6" fill="#1f2933" />
      <circle cx="35" cy="27.5" r="1.6" fill="#1f2933" />
      <path d="M25.5 32.5 Q30 36 34.5 32.5" stroke="#1f2933" strokeWidth="1.4" fill="none" strokeLinecap="round" />
      <circle cx="22" cy="31.5" r="1.8" fill="#f28b82" opacity="0.35" />
      <circle cx="38" cy="31.5" r="1.8" fill="#f28b82" opacity="0.35" />

      {/* hair on top */}
      {hairStyle === "short" && <path d={cap} fill={hair} />}
      {hairStyle === "crop" && <path d="M17 23 A13 13 0 0 1 43 23 C38 19.5 22 19.5 17 23 Z" fill={hair} />}
      {(hairStyle === "bun" || hairStyle === "long" || hairStyle === "bob" || hairStyle === "ponytail") && (
        <path d={cap} fill={hair} />
      )}
      {hairStyle === "spiky" && (
        <path d="M16.5 25 L18 14 L22 19 L25 11 L29 17 L32 10 L35 17 L39 12 L40 19 L43.5 25 C38 19 22 19 16.5 25 Z" fill={hair} />
      )}
      {hairStyle === "curly" && (
        <g fill={hair}>
          {[
            [18, 21], [21, 16], [26, 13], [31, 12], [36, 13.5], [40, 17], [42.5, 22], [17, 26], [43, 26.5],
          ].map(([cx, cy], i) => (
            <circle key={i} cx={cx} cy={cy} r="4.6" />
          ))}
        </g>
      )}
      {hairStyle === "waves" && (
        <path d="M16.5 25 A13.5 13.5 0 0 1 43.5 25 Q40 21 37 23 Q34 19 30 22 Q26 19 23 23 Q20 21 16.5 25 Z" fill={hair} />
      )}

      {/* accessories */}
      {accessory === "glasses" && (
        <g stroke="#1f2933" strokeWidth="1.1" fill="none">
          <circle cx="25" cy="27.5" r="3.6" />
          <circle cx="35" cy="27.5" r="3.6" />
          <path d="M28.6 27.5 L31.4 27.5" />
        </g>
      )}
      {accessory === "headset" && (
        <g>
          <path d="M16 26 A14 14 0 0 1 44 26" stroke="#2d3748" strokeWidth="2" fill="none" />
          <rect x="13.5" y="24" width="4.5" height="7" rx="2" fill="#2d3748" />
          <path d="M16 31 Q18 37 24 36" stroke="#2d3748" strokeWidth="1.3" fill="none" />
          <circle cx="24.5" cy="36" r="1.4" fill="#2d3748" />
        </g>
      )}
      {accessory === "beanie" && (
        <g>
          <path d="M16 23 A14 14 0 0 1 44 23 L44 24.5 L16 24.5 Z" fill="#3a6ea5" />
          <rect x="15.5" y="22" width="29" height="4" rx="2" fill="#2f5d8c" />
          <circle cx="30" cy="9.5" r="2.6" fill="#2f5d8c" />
        </g>
      )}
      {accessory === "pencil" && (
        <g transform="rotate(-25 44 20)">
          <rect x="41" y="12" width="3" height="13" fill="#f2c94c" />
          <path d="M41 25 L44 25 L42.5 28 Z" fill="#3a2a20" />
        </g>
      )}
      {accessory === "earring" && <circle cx="17" cy="31" r="1.3" fill="#f2c94c" />}
      {accessory === "bowtie" && <path d="M24 47 L30 50 L36 47 L36 53 L30 50 L24 53 Z" fill="#7a2e3a" />}
    </svg>
  );
}
