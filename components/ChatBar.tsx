"use client";

import { useState } from "react";

export const VOICE_LANGUAGES = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "हिन्दी Hindi" },
  { code: "gu-IN", label: "ગુજરાતી Gujarati" },
] as const;

/** Main chat with Maya. Phase 1: layout only; Maya goes live in Phase 2. */
export function ChatBar() {
  const [text, setText] = useState("");
  const [lang, setLang] = useState<string>("en-IN");
  const [note, setNote] = useState<string | null>(null);

  return (
    <div className="border-t border-line bg-panel px-3 py-2.5 sm:px-4">
      {note && <p className="mb-1.5 text-xs text-muted">{note}</p>}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setNote("Maya starts answering in Phase 2. Your message wasn't sent.");
        }}
      >
        <div className="hidden shrink-0 items-center gap-2 sm:flex">
          <span className="grid h-9 w-9 place-items-center rounded-full text-sm font-semibold text-white" style={{ background: "#e07a5f" }}>
            M
          </span>
        </div>
        <label className="sr-only" htmlFor="main-chat">
          Message Maya
        </label>
        <textarea
          id="main-chat"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder="Describe your client's problem to Maya…"
          className="max-h-40 min-h-[40px] min-w-0 flex-1 resize-y rounded-xl border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
        />
        <label className="sr-only" htmlFor="voice-lang">
          Voice language
        </label>
        <select
          id="voice-lang"
          value={lang}
          onChange={(e) => setLang(e.target.value)}
          className="h-10 w-[4.5rem] shrink-0 rounded-xl border border-line bg-panel px-1 text-sm sm:w-auto sm:px-2"
        >
          {VOICE_LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setNote("Push-to-talk arrives in Phase 2.")}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line text-lg hover:bg-black/[0.03]"
          aria-label="Hold to talk (Phase 2)"
          title="Hold to talk (Phase 2)"
        >
          🎙
        </button>
        <button
          type="submit"
          disabled={!text.trim()}
          className="h-10 shrink-0 rounded-xl bg-accent px-3 sm:px-4 text-sm font-medium text-white disabled:opacity-40"
        >
          Send
        </button>
      </form>
    </div>
  );
}
