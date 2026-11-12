"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { browserName, voiceErrorMessage, type VoiceError } from "@/lib/voice";

/** Minimal typing for the Web Speech API (Chrome/Edge: webkitSpeechRecognition). */
interface RecognitionResultList {
  length: number;
  [i: number]: { isFinal: boolean; 0: { transcript: string } };
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((e: { resultIndex: number; results: RecognitionResultList }) => void) | null;
  onerror: ((e: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;

function getCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const log = (...args: unknown[]) => console.info("[voice]", ...args);

/** idle → starting (waiting for mic/permission) → listening → idle */
export type SpeechPhase = "idle" | "starting" | "listening";

/**
 * Browser speech-to-text. `onText` receives the full transcript of the
 * current recording (final + interim). Every error is shown via `error` and
 * logged to the browser console with a "[voice]" prefix.
 */
export function useSpeech(lang: string, onText: (transcript: string) => void) {
  const [phase, setPhase] = useState<SpeechPhase>("idle");
  const [error, setError] = useState<VoiceError | null>(null);
  const [heardSpeech, setHeardSpeech] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const onTextRef = useRef(onText);
  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);
  useEffect(() => () => rec.current?.abort(), []);

  const fail = useCallback(
    (code: string, detail?: string) => {
      const browser = typeof navigator === "undefined" ? undefined : browserName(navigator.userAgent);
      const err: VoiceError = { code, message: voiceErrorMessage(code, lang, browser) };
      console.warn("[voice] error:", code, detail ? `(${detail})` : "", { lang, browser, message: err.message });
      setError(err);
    },
    [lang],
  );

  const start = useCallback(() => {
    if (rec.current) return;
    setError(null);
    setHeardSpeech(false);
    if (typeof window !== "undefined" && !window.isSecureContext) return fail("insecure-context");
    const Ctor = getCtor();
    if (!Ctor) return fail("unsupported-browser", "no SpeechRecognition / webkitSpeechRecognition on window");

    const r = new Ctor();
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    let finalText = "";
    let gotText = false;
    let hadError = false;

    r.onstart = () => {
      log("started, listening in", lang);
      setPhase("listening");
    };
    r.onaudiostart = () => log("microphone audio started");
    r.onspeechstart = () => {
      log("speech detected");
      setHeardSpeech(true);
    };
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript + " ";
        else interim += res[0].transcript;
      }
      const t = (finalText + interim).replace(/\s+/g, " ").trim();
      if (t) gotText = true;
      onTextRef.current(t);
    };
    r.onerror = (e) => {
      hadError = true;
      if (e.error === "aborted") return log("aborted");
      fail(e.error, e.message);
    };
    r.onend = () => {
      log("ended", gotText ? "with text" : "without text");
      if (!gotText && !hadError) fail("nothing-recognised");
      rec.current = null;
      setPhase("idle");
    };

    rec.current = r;
    setPhase("starting");
    log("starting…", { lang });
    try {
      r.start();
    } catch (err) {
      rec.current = null;
      setPhase("idle");
      fail("start-failed", err instanceof Error ? err.message : String(err));
    }
  }, [lang, fail]);

  const stop = useCallback(() => {
    if (!rec.current) return;
    log("stopping (button released/clicked)");
    rec.current.stop();
  }, []);

  return { phase, listening: phase === "listening", active: phase !== "idle", heardSpeech, error, clearError: () => setError(null), start, stop };
}
