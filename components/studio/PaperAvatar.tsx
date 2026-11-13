"use client";

import { useId } from "react";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import { CAST } from "@/lib/studio/cast";
import { mixHex } from "@/lib/studio/clock";

/**
 * Small cut-paper portraits, drawn as layered shapes with a soft shadow under each layer.
 * One drawing for all ten: the look comes from the same data as the 3D figure.
 */
export function Portrait({ id, size = 36 }: { id: AgentId; size?: number }) {
  const look = CAST[id];
  const name = AGENT_BY_ID[id].name;
  const layer = { filter: "drop-shadow(0 0.7px 0.5px rgba(40,24,16,0.28))" } as const;
  const hair = look.hair;
  const hairLight = mixHex(look.hair, "#c9a57a", 0.2);
  const broad = look.build === "broad";
  const style = look.hairStyle;
  // every copy of a portrait needs its own clip shape: the same face is on the label, in the row and in the panel
  const clip = `clip-${id}-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const lips = broad ? mixHex(look.lips, look.skin, 0.35) : look.lips;
  const hanging = style === "long" || style === "bob" || style === "sweep";
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label={name} className="st-avatar">
      <defs>
        <clipPath id={clip}>
          <circle cx="32" cy="32" r="32" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect width="64" height="64" fill={mixHex(look.top, "#fbf4e6", 0.74)} />
        <circle cx="50" cy="12" r="15" fill={mixHex(look.top, "#ffffff", 0.86)} />

        {/* hair behind the head */}
        <g style={layer}>
          {style === "bun" && <circle cx="33" cy="9.5" r="6.8" fill={hair} />}
          {style === "ponytail" && <path d="M41 16 C52 18 53 34 47 44 C46 34 45 26 40 22 Z" fill={hair} />}
          {style === "curls" && [[19, 22], [24, 14], [32, 11], [40, 14], [45, 22], [17, 31], [47, 31]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r="7" fill={hair} />)}
          {hanging ? (
            <path d={style === "long" ? "M15 30 C13 12 51 12 49 30 L51 62 L13 62 Z" : style === "bob" ? "M15 28 C14 11 50 11 49 28 L50 42 C44 46 20 46 14 42 Z" : "M15 29 C13 11 51 11 49 29 L51 50 C45 53 19 53 13 50 Z"} fill={hair} />
          ) : (
            <ellipse cx="32" cy="27" rx="16.5" ry="17.5" fill={hair} />
          )}
        </g>

        {/* shoulders, wrap top, collar, neck */}
        <g style={layer}>
          <path d={broad ? "M5 66 C7 50 22 47 32 47 C42 47 57 50 59 66 Z" : "M8 66 C10 51 23 47.5 32 47.5 C41 47.5 54 51 56 66 Z"} fill={look.jacket} />
          <path d="M19 66 C20 53 26 48.5 32 48.5 C38 48.5 44 53 45 66 Z" fill={look.top} />
          <path d="M26.5 48.5 L32 58 L37.5 48.5 L35.4 47.6 L32 53.6 L28.6 47.6 Z" fill={look.collar} />
          <path d={broad ? "M26.6 41 h10.8 v7.2 c-3 2.4 -7.8 2.4 -10.8 0 Z" : "M27.6 41 h8.8 v7.2 c-2.6 2.4 -6.2 2.4 -8.8 0 Z"} fill={mixHex(look.skin, "#7a3b2a", 0.14)} />
        </g>

        {/* face */}
        <g style={layer}>
          <path
            d={broad
              ? "M19.4 28.5 C19.4 19 25 15.5 32 15.5 C39 15.5 44.6 19 44.6 28.5 C44.6 38 40 45.6 32 45.6 C24 45.6 19.4 38 19.4 28.5 Z"
              : "M19.8 28.5 C19.8 19 25 15.5 32 15.5 C39 15.5 44.2 19 44.2 28.5 C44.2 37.5 39 45.2 32 45.2 C25 45.2 19.8 37.5 19.8 28.5 Z"}
            fill={look.skin}
          />
        </g>
        {look.beard && <path d="M20.4 32 C21 42 26 46.4 32 46.4 C38 46.4 43 42 43.6 32 C41.6 37 37.6 38.2 32 38.2 C26.4 38.2 22.4 37 20.4 32 Z" fill={hair} />}
        <path d="M24.2 29.4 q2.6 -2.1 5.2 0 q-2.6 1.9 -5.2 0 Z" fill="#fbf7ef" />
        <path d="M34.6 29.4 q2.6 -2.1 5.2 0 q-2.6 1.9 -5.2 0 Z" fill="#fbf7ef" />
        <circle cx="26.9" cy="29.3" r="1.55" fill={mixHex(look.iris, "#000000", 0.35)} />
        <circle cx="37.3" cy="29.3" r="1.55" fill={mixHex(look.iris, "#000000", 0.35)} />
        <circle cx="27.4" cy="28.8" r="0.45" fill="#fff" />
        <circle cx="37.8" cy="28.8" r="0.45" fill="#fff" />
        <path d="M23.8 28.9 q2.9 -2.6 5.9 -0.1" stroke="#1f1714" strokeWidth={broad ? 0.7 : 0.9} fill="none" strokeLinecap="round" />
        <path d="M34.3 28.8 q3 -2.5 5.9 0.1" stroke="#1f1714" strokeWidth={broad ? 0.7 : 0.9} fill="none" strokeLinecap="round" />
        <path d="M23.4 25.6 q3 -1.9 6.2 -0.6" stroke={mixHex(hair, "#000000", 0.3)} strokeWidth={broad ? 1.6 : 1.15} fill="none" strokeLinecap="round" />
        <path d="M34.4 25 q3.2 -1.3 6.2 0.6" stroke={mixHex(hair, "#000000", 0.3)} strokeWidth={broad ? 1.6 : 1.15} fill="none" strokeLinecap="round" />
        <path d="M31.4 30.5 L30.6 35.2 q1.4 0.8 2.8 0" stroke={mixHex(look.skin, "#7a3b2a", 0.3)} strokeWidth="0.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M28.2 38.6 q3.8 2.6 7.6 0 q-3.8 3.6 -7.6 0 Z" fill={lips} />
        <path d="M28.2 38.6 q1.9 -1 3.8 -0.2 q1.9 -0.8 3.8 0.2 q-3.8 1.3 -7.6 0 Z" fill={mixHex(lips, "#5a2420", 0.25)} />
        {look.beard && <path d="M27 37.4 q5 -2.6 10 0 q-5 -0.6 -10 0 Z" fill={hair} />}

        {/* hair over the forehead */}
        <g style={layer}>
          {style === "bun" && <path d="M19.4 29.5 C18.6 18 26 13 33.5 13.6 C41 14.2 45.6 19.5 44.8 29 C43.6 23.6 40.6 20.2 36.8 19.2 C30 19.6 23.4 22.6 19.4 29.5 Z" fill={hairLight} />}
          {style === "sweep" && <path d="M44.6 29.5 C45.4 18 38 13 30.5 13.6 C23 14.2 18.4 19.5 19.2 29 C20.4 23.6 23.4 20.2 27.2 19.2 C34 19.6 40.6 22.6 44.6 29.5 Z" fill={hairLight} />}
          {style === "bob" && <path d="M18.6 27 C18.4 15 25 13 32 13 C39 13 45.6 15 45.4 27 C41 23.4 23 23.4 18.6 27 Z" fill={hairLight} />}
          {style === "long" && <path d="M19 30 C18.6 17 26 13.4 32 13.4 C38 13.4 45.4 17 45 30 C43.6 22 38 18 32 17.4 C26 18 20.4 22 19 30 Z" fill={hairLight} />}
          {style === "ponytail" && <path d="M19.4 26 C19.4 16 26 13.4 32 13.4 C38 13.4 44.6 16 44.6 26 C40 19.6 26 18 19.4 26 Z" fill={hairLight} />}
          {(style === "crop" || style === "curls") && <path d="M19.6 25.4 C19.4 15.6 26 13 32 13 C38 13 44.6 15.6 44.4 25.4 C40.4 19.4 23.6 19.4 19.6 25.4 Z" fill={hairLight} />}
          {style === "waves" && <path d="M19 26 C18.4 14.6 26 11.6 32.5 12 C40 11.6 46 15.4 45 26 C42.6 21.6 40 20 36.6 21 C33.6 18.4 29 18.6 26.6 21 C23.4 20 20.6 22 19 26 Z" fill={hairLight} />}
          {style === "beanie" && (
            <>
              <path d="M18.4 24.6 C18 13 25 9.6 32 9.6 C39 9.6 46 13 45.6 24.6 Z" fill={look.hat ?? hair} />
              <path d="M17.6 22.6 h28.8 v4.6 h-28.8 Z" fill={mixHex(look.hat ?? hair, "#ffffff", 0.18)} />
            </>
          )}
        </g>

        {look.glasses && (
          <g fill="none" stroke="#2c2c33" strokeWidth="1.1">
            <circle cx="26.9" cy="29.4" r="4.3" />
            <circle cx="37.3" cy="29.4" r="4.3" />
            <path d="M31.2 29 h1.8 M22.6 28.6 L19.6 27.6 M41.6 28.6 L44.6 27.6" />
          </g>
        )}
        {look.headset && (
          <>
            <path d="M17.6 30 C16.6 9.5 47.4 9.5 46.4 30" stroke="#2c2c33" strokeWidth="2.1" fill="none" strokeLinecap="round" />
            <rect x="14.6" y="26.4" width="5" height="8.6" rx="2.3" fill="#2c2c33" />
            <rect x="44.4" y="26.4" width="5" height="8.6" rx="2.3" fill="#2c2c33" />
            <rect x="46.9" y="28.6" width="1.6" height="4.2" rx="0.8" fill={look.top} />
            <path d="M16.6 34.6 C17 39.4 21 41.6 25.6 41.4" stroke="#2c2c33" strokeWidth="1.2" fill="none" strokeLinecap="round" />
            <circle cx="26.2" cy="41.3" r="1.5" fill="#2c2c33" />
          </>
        )}
        {look.earrings && (
          <>
            <circle cx="19.4" cy="35.4" r="1.2" fill="#d9a938" />
            <circle cx="44.6" cy="35.4" r="1.2" fill="#d9a938" />
          </>
        )}
        {look.badge && <rect x="29.4" y="57" width="5.2" height="6.6" rx="0.8" fill="#fbf7ef" stroke="#2c2c33" strokeWidth="0.5" />}
      </g>
      <circle cx="32" cy="32" r="31.25" fill="none" stroke="rgba(42,42,51,0.12)" strokeWidth="1.5" />
    </svg>
  );
}

export function OwnerAvatar({ size = 30 }: { size?: number }) {
  return (
    <span className="st-avatar st-avatar-owner" style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden>
      You
    </span>
  );
}
