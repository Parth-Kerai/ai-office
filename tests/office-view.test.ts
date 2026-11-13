import { describe, expect, it } from "vitest";
import { AGENTS } from "@/config/agents";
import {
  FLOOR,
  chooseOfficeView,
  deskToWorld,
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

describe("deskToWorld", () => {
  it("puts every desk on the floor, each in its own spot", () => {
    const spots = AGENTS.map((a) => deskToWorld(a.desk));
    expect(spots).toHaveLength(AGENTS.length);
    for (const s of spots) {
      expect(Math.abs(s.x)).toBeLessThan(FLOOR.width / 2 - 1);
      expect(Math.abs(s.z)).toBeLessThan(FLOOR.depth / 2 - 1);
    }
    for (let i = 0; i < spots.length; i++) {
      for (let j = i + 1; j < spots.length; j++) {
        const d = Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z);
        expect(d).toBeGreaterThan(2.5);
      }
    }
  });

  it("keeps the 2D layout: centre maps to the origin, top row is at the back", () => {
    expect(deskToWorld({ x: 50, y: 50 })).toEqual({ x: 0, z: 0 });
    expect(deskToWorld({ x: 18, y: 26 }).z).toBeLessThan(0);
    expect(deskToWorld({ x: 13, y: 80 }).z).toBeGreaterThan(0);
  });
});
