import { describe, expect, it } from "vitest";
import {
  chooseOfficeView,
  parseOfficeViewPref,
  slowDeviceReason,
  type DeviceCaps,
} from "@/lib/office-view";

const good: DeviceCaps = { webgl: true, softwareRenderer: false, cores: 8, memoryGb: 8 };

describe("office view preference", () => {
  it("defaults to the classic 2D office for missing or unknown values", () => {
    expect(parseOfficeViewPref(null)).toBe("2d");
    expect(parseOfficeViewPref("hologram")).toBe("2d");
    expect(parseOfficeViewPref("auto")).toBe("auto");
    expect(parseOfficeViewPref("2d")).toBe("2d");
    expect(parseOfficeViewPref("3d")).toBe("3d");
  });
});

describe("chooseOfficeView", () => {
  it("shows 3D on a capable device", () => {
    expect(chooseOfficeView("auto", good)).toEqual({ view: "3d", fallbackReason: null });
  });

  it("respects the 2D setting without calling it a fallback", () => {
    expect(chooseOfficeView("2d", good)).toEqual({ view: "2d", fallbackReason: null });
  });

  it("falls back to 2D without WebGL, even when 3D is forced", () => {
    const caps = { ...good, webgl: false };
    expect(chooseOfficeView("auto", caps).view).toBe("2d");
    const forced = chooseOfficeView("3d", caps);
    expect(forced.view).toBe("2d");
    expect(forced.fallbackReason).toMatch(/WebGL/);
  });

  it("auto avoids 3D on slow devices, but the owner can force it", () => {
    for (const caps of [
      { ...good, softwareRenderer: true },
      { ...good, cores: 2 },
      { ...good, memoryGb: 2 },
    ]) {
      expect(slowDeviceReason(caps)).not.toBeNull();
      expect(chooseOfficeView("auto", caps).view).toBe("2d");
      expect(chooseOfficeView("3d", caps).view).toBe("3d");
    }
  });

  it("does not treat unknown device details as slow", () => {
    expect(chooseOfficeView("auto", { ...good, cores: null, memoryGb: null }).view).toBe("3d");
  });

  it("auto drops to 2D after a slow 3D session; forced 3D stays", () => {
    expect(chooseOfficeView("auto", good, { slowThisSession: true }).view).toBe("2d");
    expect(chooseOfficeView("3d", good, { slowThisSession: true }).view).toBe("3d");
  });

  it("drops to 2D when the 3D scene failed", () => {
    const c = chooseOfficeView("3d", good, { failed: "the 3D office could not start" });
    expect(c).toEqual({ view: "2d", fallbackReason: "the 3D office could not start" });
  });
});
