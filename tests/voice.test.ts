import { describe, expect, it } from "vitest";
import { browserName, HOLD_THRESHOLD_MS, shouldStopOnRelease, voiceErrorMessage } from "@/lib/voice";

describe("voice error messages", () => {
  const codes = [
    "not-allowed", "service-not-allowed", "no-speech", "audio-capture", "network", "language-not-supported",
    "bad-grammar", "unsupported-browser", "insecure-context", "start-failed", "nothing-recognised",
  ];

  it("has a specific, non-generic message for every known error", () => {
    for (const c of codes) {
      const m = voiceErrorMessage(c, "en-IN", "Chrome");
      expect(m, c).not.toMatch(/^Voice error:/);
      expect(m.length, c).toBeGreaterThan(30);
    }
  });

  it("tells the user how to fix the main problems", () => {
    expect(voiceErrorMessage("not-allowed", "en-IN")).toMatch(/Allow/);
    expect(voiceErrorMessage("not-allowed", "en-IN")).toMatch(/Windows Settings/);
    expect(voiceErrorMessage("audio-capture", "en-IN")).toMatch(/microphone/i);
    expect(voiceErrorMessage("network", "en-IN", "Chrome")).toMatch(/internet/);
    expect(voiceErrorMessage("language-not-supported", "gu-IN", "Microsoft Edge")).toMatch(/Microsoft Edge can't recognise Gujarati/);
    expect(voiceErrorMessage("no-speech", "hi-IN")).toMatch(/No speech/);
  });

  it("falls back to a generic message for unknown codes", () => {
    expect(voiceErrorMessage("weird", "en-IN")).toBe("Voice error: weird. Try again, or type your message.");
  });

  it("names common browsers", () => {
    expect(browserName("Mozilla/5.0 ... Chrome/140.0 Safari/537.36 Edg/140.0")).toBe("Microsoft Edge");
    expect(browserName("Mozilla/5.0 ... Chrome/140.0 Safari/537.36")).toBe("Chrome");
    expect(browserName("Mozilla/5.0 ... Gecko/20100101 Firefox/140.0")).toBe("Firefox");
  });
});

describe("mic button tap vs hold", () => {
  it("a short tap keeps recording (toggle); a hold stops on release", () => {
    expect(shouldStopOnRelease(1000, 1000 + 120)).toBe(false);
    expect(shouldStopOnRelease(1000, 1000 + HOLD_THRESHOLD_MS)).toBe(true);
    expect(shouldStopOnRelease(1000, 1000 + 3000)).toBe(true);
  });
});
