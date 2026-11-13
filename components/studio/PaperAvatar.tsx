/** Small cut-paper portraits for the chat, drawn as layered shapes with a soft shadow under each layer. */

export function MayaAvatar({ size = 36 }: { size?: number }) {
  const layer = { filter: "drop-shadow(0 0.7px 0.5px rgba(40,24,16,0.28))" } as const;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="Maya" className="st-avatar">
      <defs>
        <clipPath id="maya-clip">
          <circle cx="32" cy="32" r="32" />
        </clipPath>
      </defs>
      <g clipPath="url(#maya-clip)">
        <rect width="64" height="64" fill="#f6dccf" />
        <circle cx="50" cy="12" r="15" fill="#f9e9dc" />
        {/* bun and back hair */}
        <g style={layer}>
          <circle cx="33" cy="9.5" r="6.8" fill="#2b1c15" />
          <ellipse cx="32" cy="27" rx="16.5" ry="17.5" fill="#2b1c15" />
        </g>
        {/* shoulders and neck */}
        <g style={layer}>
          <path d="M8 66 C10 51 23 47.5 32 47.5 C41 47.5 54 51 56 66 Z" fill="#3b4a7a" />
          <path d="M19 66 C20 53 26 48.5 32 48.5 C38 48.5 44 53 45 66 Z" fill="#e07a5f" />
          <path d="M26.5 48.5 L32 58 L37.5 48.5 L35.4 47.6 L32 53.6 L28.6 47.6 Z" fill="#f6ead6" />
          <path d="M27.6 41 h8.8 v7.2 c-2.6 2.4 -6.2 2.4 -8.8 0 Z" fill="#c58e6b" />
        </g>
        {/* face */}
        <g style={layer}>
          <path d="M19.8 28.5 C19.8 19 25 15.5 32 15.5 C39 15.5 44.2 19 44.2 28.5 C44.2 37.5 39 45.2 32 45.2 C25 45.2 19.8 37.5 19.8 28.5 Z" fill="#d39c78" />
        </g>
        <path d="M24.2 29.4 q2.6 -2.1 5.2 0 q-2.6 1.9 -5.2 0 Z" fill="#fbf7ef" />
        <path d="M34.6 29.4 q2.6 -2.1 5.2 0 q-2.6 1.9 -5.2 0 Z" fill="#fbf7ef" />
        <circle cx="26.9" cy="29.3" r="1.55" fill="#3a2416" />
        <circle cx="37.3" cy="29.3" r="1.55" fill="#3a2416" />
        <circle cx="27.4" cy="28.8" r="0.45" fill="#fff" />
        <circle cx="37.8" cy="28.8" r="0.45" fill="#fff" />
        <path d="M23.8 28.9 q2.9 -2.6 5.9 -0.1" stroke="#1f1714" strokeWidth="0.9" fill="none" strokeLinecap="round" />
        <path d="M34.3 28.8 q3 -2.5 5.9 0.1" stroke="#1f1714" strokeWidth="0.9" fill="none" strokeLinecap="round" />
        <path d="M23.4 25.6 q3 -1.9 6.2 -0.6" stroke="#241711" strokeWidth="1.15" fill="none" strokeLinecap="round" />
        <path d="M34.4 25 q3.2 -1.3 6.2 0.6" stroke="#241711" strokeWidth="1.15" fill="none" strokeLinecap="round" />
        <path d="M31.4 30.5 L30.6 35.2 q1.4 0.8 2.8 0" stroke="#b47f5d" strokeWidth="0.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M28.2 38.6 q3.8 2.6 7.6 0 q-3.8 3.6 -7.6 0 Z" fill="#b9645a" />
        <path d="M28.2 38.6 q1.9 -1 3.8 -0.2 q1.9 -0.8 3.8 0.2 q-3.8 1.3 -7.6 0 Z" fill="#9c4c45" />
        {/* swept fringe, over the face */}
        <g style={layer}>
          <path d="M19.4 29.5 C18.6 18 26 13 33.5 13.6 C41 14.2 45.6 19.5 44.8 29 C43.6 23.6 40.6 20.2 36.8 19.2 C30 19.6 23.4 22.6 19.4 29.5 Z" fill="#3a271d" />
        </g>
        {/* headset */}
        <path d="M17.6 30 C16.6 9.5 47.4 9.5 46.4 30" stroke="#2c2c33" strokeWidth="2.1" fill="none" strokeLinecap="round" />
        <rect x="14.6" y="26.4" width="5" height="8.6" rx="2.3" fill="#2c2c33" />
        <rect x="44.4" y="26.4" width="5" height="8.6" rx="2.3" fill="#2c2c33" />
        <rect x="46.9" y="28.6" width="1.6" height="4.2" rx="0.8" fill="#e07a5f" />
        <path d="M16.6 34.6 C17 39.4 21 41.6 25.6 41.4" stroke="#2c2c33" strokeWidth="1.2" fill="none" strokeLinecap="round" />
        <circle cx="26.2" cy="41.3" r="1.5" fill="#2c2c33" />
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
