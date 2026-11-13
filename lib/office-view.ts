/**
 * Which office to draw: the 3D Japanese office or the classic 2D floor plan.
 * The choice logic is pure (tested); the browser helpers below it only read the device and localStorage.
 */

export const OFFICE_VIEW_PREFS = ["auto", "3d", "2d"] as const;
export type OfficeViewPref = (typeof OFFICE_VIEW_PREFS)[number];

export const OFFICE_VIEW_KEY = "ai-office.office-view";
export const OFFICE_SLOW_KEY = "ai-office.office-3d-slow";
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

/** 3D floor size in world units. The 2D desk percentages map onto this rectangle. */
export const FLOOR = { width: 22, depth: 13 } as const;

/** Desk position (percent of the 2D floor) to 3D world x/z. */
export function deskToWorld(desk: { x: number; y: number }): { x: number; z: number } {
  return {
    x: ((desk.x - 50) / 100) * (FLOOR.width - 2),
    z: ((desk.y - 50) / 100) * (FLOOR.depth - 1.5),
  };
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
