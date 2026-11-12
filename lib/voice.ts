/**
 * Voice input helpers (no browser APIs here, so they can be unit-tested).
 * The hook in components/useSpeech.ts uses these.
 */

export type VoiceErrorCode =
  | "not-allowed"
  | "service-not-allowed"
  | "no-speech"
  | "audio-capture"
  | "network"
  | "language-not-supported"
  | "aborted"
  | "bad-grammar"
  | "unsupported-browser"
  | "insecure-context"
  | "start-failed"
  | "nothing-recognised";

export interface VoiceError {
  code: VoiceErrorCode | string;
  message: string;
}

const LANG_NAME: Record<string, string> = { "en-IN": "English (India)", "hi-IN": "Hindi", "gu-IN": "Gujarati" };

/** Plain-English, actionable message for each SpeechRecognition error. */
export function voiceErrorMessage(code: string, lang: string, browser: string = "this browser"): string {
  const langName = LANG_NAME[lang] ?? lang;
  switch (code) {
    case "not-allowed":
      return "Microphone permission is blocked. Click the lock/tune icon left of the address bar → Site permissions → Microphone → Allow, then reload the page. Also check Windows Settings → Privacy & security → Microphone → \"Let desktop apps access your microphone\" is On.";
    case "service-not-allowed":
      return `${browser} doesn't allow its speech service on this page. Use Google Chrome or Microsoft Edge (not Brave, Firefox, or an incognito/InPrivate window).`;
    case "no-speech":
      return "No speech was heard. Check the right microphone is selected (Windows sound settings), speak a bit louder, and try again.";
    case "audio-capture":
      return "No microphone found, or another app is using it. Plug in / unmute your mic, close apps like Zoom or Teams that may hold it, then try again.";
    case "network":
      return `${browser}'s speech service couldn't be reached. Voice typing in the browser needs internet (audio is sent to Google/Microsoft for recognition). Check your connection or VPN; Brave and some privacy extensions block this service.`;
    case "language-not-supported":
      return `${browser} can't recognise ${langName}. Pick English in the language menu, or use Chrome, which supports Hindi and Gujarati.`;
    case "bad-grammar":
      return "The browser's speech service rejected the request (grammar error). Reload the page and try again.";
    case "unsupported-browser":
      // Not naming the browser: Brave reports itself as Chrome.
      return "This browser has no built-in voice input (Firefox and some privacy browsers don't). Use Google Chrome or Microsoft Edge, or type your message.";
    case "insecure-context":
      return "Voice input only works on a secure page. Open the app at http://127.0.0.1:3000 or http://localhost:3000.";
    case "start-failed":
      return "The microphone couldn't start. Wait a second and try again; if it keeps failing, reload the page.";
    case "nothing-recognised":
      return `Recording stopped, but no words were recognised. Speak a little longer, and check the language menu matches what you speak (${langName}).`;
    case "aborted":
      return "Recording was cancelled.";
    default:
      return `Voice error: ${code}. Try again, or type your message.`;
  }
}

/** Best-effort browser name for messages (not used for any logic). */
export function browserName(ua: string): string {
  if (/Edg\//.test(ua)) return "Microsoft Edge";
  if (/OPR\//.test(ua)) return "Opera";
  if (/Firefox\//.test(ua)) return "Firefox";
  if (/Chrome\//.test(ua)) return "Chrome"; // Brave also reports Chrome
  if (/Safari\//.test(ua)) return "Safari";
  return "this browser";
}

/**
 * Mic button: a short tap toggles recording (tap to start, tap to stop);
 * holding it longer than this works as push-to-talk (stops on release).
 */
export const HOLD_THRESHOLD_MS = 400;

export function shouldStopOnRelease(pressedAtMs: number, releasedAtMs: number): boolean {
  return releasedAtMs - pressedAtMs >= HOLD_THRESHOLD_MS;
}
