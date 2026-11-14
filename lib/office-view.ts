/**
 * Which office to draw: the 3D Japanese office or the classic 2D floor plan.
 * The choice logic is pure (tested); the browser helpers below it only read the device and localStorage.
 */

export const OFFICE_VIEW_PREFS = ["auto", "3d", "2d"] as const;
export type OfficeViewPref = (typeof OFFICE_VIEW_PREFS)[number];

export const OFFICE_VIEW_KEY = "ai-office.office-view";
export const OFFICE_SLOW_KEY = "ai-office.office-3d-slow";
export const OFFICE_FAILED_KEY = "ai-office.office-3d-failed";
const PREF_EVENT = "ai-office:office-view";

export interface DeviceCaps {
  /** A WebGL context can be created at all. */
  webgl: boolean;
  /** WebGL works, but only through a software renderer (no usable GPU). */
  softwareRenderer: boolean;
  /** navigator.hardwareConcurrency, when the browser reports it. */
  cores: number | null;
  /** navigator.deviceMemory in GB, when the browser reports it. */
  memoryGb: number | null;
}

export interface OfficeViewChoice {
  view: "3d" | "2d";
  /** Set only when 2D is shown although the owner did not pick it. */
  fallbackReason: string | null;
}

export function parseOfficeViewPref(raw: unknown): OfficeViewPref {
  // The classic 2D office stays the default until the owner approves the 3D office as finished.
  return OFFICE_VIEW_PREFS.includes(raw as OfficeViewPref) ? (raw as OfficeViewPref) : "2d";
}

/** Why "Auto" would avoid 3D on this device, or null when the device looks fine. */
export function slowDeviceReason(caps: DeviceCaps): string | null {
  if (caps.softwareRenderer) return "this browser has no graphics acceleration";
  if (caps.cores !== null && caps.cores <= 2) return "this device has a small processor";
  if (caps.memoryGb !== null && caps.memoryGb <= 2) return "this device is low on memory";
  return null;
}

export function chooseOfficeView(
  pref: OfficeViewPref,
  caps: DeviceCaps,
  opts: { slowThisSession?: boolean; failed?: string | null } = {},
): OfficeViewChoice {
  if (pref === "2d") return { view: "2d", fallbackReason: null };
  if (!caps.webgl) return { view: "2d", fallbackReason: "WebGL is not available in this browser" };
  if (opts.failed) return { view: "2d", fallbackReason: opts.failed };
  if (pref === "3d") return { view: "3d", fallbackReason: null };
  // auto
  const slow = slowDeviceReason(caps);
  if (slow) return { view: "2d", fallbackReason: slow };
  if (opts.slowThisSession) return { view: "2d", fallbackReason: "the 3D office was running slowly" };
  return { view: "3d", fallbackReason: null };
}

/** What each choice means, for the settings. */
export const OFFICE_VIEW_LABEL: Record<OfficeViewPref, { title: string; about: string }> = {
  "2d": { title: "Classic 2D office", about: "The app opens in the 2D office. The 3D office is one click away." },
  "3d": { title: "3D office", about: "The app opens in the 3D office. The 2D office is used if this browser cannot show 3D." },
  auto: { title: "Automatic", about: "The 3D office when this computer can show it smoothly, otherwise the 2D office by itself." },
};

/**
 * Does the app's first address ("/") open the 3D office? Only when the owner chose 3D or Automatic,
 * the computer can show it, and the visit did not ask for the 2D office itself (`/?view=2d`).
 * With the default choice (2D) nothing ever changes.
 */
export function startsIn3d(pref: OfficeViewPref, caps: DeviceCaps, opts: { slowThisSession?: boolean; failed?: string | null; askedFor2d?: boolean } = {}): boolean {
  if (opts.askedFor2d) return false;
  return chooseOfficeView(pref, caps, opts).view === "3d";
}

/** What the 3D office does when it runs slowly: with "Automatic" it goes to the 2D office by itself, otherwise it asks. */
export function whenSlow(pref: OfficeViewPref): "switch" | "ask" {
  return pref === "auto" ? "switch" : "ask";
}

// ---------- browser helpers ----------

export function readOfficeViewPref(): OfficeViewPref {
  try {
    return parseOfficeViewPref(window.localStorage.getItem(OFFICE_VIEW_KEY));
  } catch {
    return "2d";
  }
}

export function writeOfficeViewPref(pref: OfficeViewPref): void {
  try {
    window.localStorage.setItem(OFFICE_VIEW_KEY, pref);
    // A new explicit choice gives 3D another chance.
    window.sessionStorage.removeItem(OFFICE_SLOW_KEY);
    window.sessionStorage.removeItem(OFFICE_FAILED_KEY);
  } catch {
    /* storage blocked: the choice lasts until reload */
  }
  window.dispatchEvent(new Event(PREF_EVENT));
}

export function subscribeOfficeViewPref(onChange: () => void): () => void {
  window.addEventListener(PREF_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(PREF_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function readSlowThisSession(): boolean {
  try {
    return window.sessionStorage.getItem(OFFICE_SLOW_KEY) === "1";
  } catch {
    return false;
  }
}

export function markSlowThisSession(): void {
  try {
    window.sessionStorage.setItem(OFFICE_SLOW_KEY, "1");
  } catch {
    /* ignore */
  }
}

/** The 3D office could not start in this browser tab: do not send the owner back to it for the rest of the session. */
export function readFailedThisSession(): string | null {
  try {
    return window.sessionStorage.getItem(OFFICE_FAILED_KEY);
  } catch {
    return null;
  }
}

export function markFailedThisSession(reason: string): void {
  try {
    window.sessionStorage.setItem(OFFICE_FAILED_KEY, reason || "the 3D office could not start");
  } catch {
    /* ignore */
  }
}

export function detectDeviceCaps(): DeviceCaps {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const caps: DeviceCaps = {
    webgl: false,
    softwareRenderer: false,
    cores: typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : null,
    memoryGb: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
  };
  try {
    const canvas = document.createElement("canvas");
    const fast = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: true });
    const gl = fast ?? document.createElement("canvas").getContext("webgl2");
    if (!gl) return caps;
    caps.webgl = true;
    caps.softwareRenderer = !fast;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    if (info) {
      const renderer = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
      if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) caps.softwareRenderer = true;
    }
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    /* treat as no WebGL */
  }
  return caps;
}
