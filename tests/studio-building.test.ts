import { describe, expect, it } from "vitest";
import { AGENTS } from "@/config/agents";
import { FOOTPRINT, INTRO_PATH, OVERVIEW, PIPELINE, ROOMS, ROOM_BY_ID, deskSpot, introAt, labelOf, roomSpot, seatOf } from "@/lib/studio/building";
import { CAST, PROP_LABEL } from "@/lib/studio/cast";

describe("3D office: floor plan", () => {
  it("has exactly one room for each of the ten team members", () => {
    expect(ROOMS.map((r) => r.id).sort()).toEqual(AGENTS.map((a) => a.id).sort());
    expect(new Set(ROOMS.map((r) => r.title)).size).toBe(10);
  });

  it("no two rooms overlap, and there is a walkway of at least 80 cm between neighbours", () => {
    for (let i = 0; i < ROOMS.length; i++) {
      for (let j = i + 1; j < ROOMS.length; j++) {
        const a = ROOMS[i];
        const b = ROOMS[j];
        const gapX = Math.abs(a.x - b.x) - (a.w + b.w) / 2;
        const gapZ = Math.abs(a.z - b.z) - (a.d + b.d) / 2;
        expect(Math.max(gapX, gapZ), `${a.id} and ${b.id}`).toBeGreaterThanOrEqual(0.8);
      }
    }
  });

  it("every room lies inside the building, and its agent sits inside the room", () => {
    for (const r of ROOMS) {
      expect(r.x - r.w / 2).toBeGreaterThanOrEqual(FOOTPRINT.x0);
      expect(r.x + r.w / 2).toBeLessThanOrEqual(FOOTPRINT.x1);
      expect(r.z - r.d / 2).toBeGreaterThanOrEqual(FOOTPRINT.z0);
      expect(r.z + r.d / 2).toBeLessThanOrEqual(FOOTPRINT.z1);
      expect(Math.abs(r.seat[0])).toBeLessThan(r.w / 2 - 1);
      expect(Math.abs(r.seat[1])).toBeLessThan(r.d / 2 - 1);
      const [x, y, z] = seatOf(r.id);
      expect([x, y, z]).toEqual([r.x + r.seat[0], r.floor, r.z + r.seat[1]]);
      expect(labelOf(r.id)[1]).toBeGreaterThan(y + 1.3);
    }
  });

  it("desks are the same size everywhere: the work rooms are all 6 by 6 metres, the reception is the largest", () => {
    const work = ROOMS.filter((r) => r.id !== "maya");
    expect(new Set(work.map((r) => `${r.w}x${r.d}x${r.h}`)).size).toBe(1);
    expect(ROOM_BY_ID.maya.w).toBeGreaterThan(work[0].w);
  });

  it("the back rooms stand on a raised terrace and Sam's office is the highest, overlooking the floor", () => {
    for (const id of ["arjun", "lena", "kai", "rosa", "omar"] as const) expect(ROOM_BY_ID[id].floor).toBeGreaterThan(0);
    expect(ROOM_BY_ID.sam.floor).toBeGreaterThan(ROOM_BY_ID.kai.floor);
    for (const id of ["maya", "priya", "leo", "hana"] as const) expect(ROOM_BY_ID[id].floor).toBe(0);
  });

  it("a job's path visits real rooms, starting at the reception", () => {
    expect(PIPELINE[0]).toBe("maya");
    expect(new Set(PIPELINE).size).toBe(PIPELINE.length);
    for (const id of PIPELINE) expect(ROOM_BY_ID[id]).toBeTruthy();
    // Sam and Hana are not stations of a job.
    expect(PIPELINE).not.toContain("sam");
    expect(PIPELINE).not.toContain("hana");
  });
});

describe("3D office: camera", () => {
  const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  it("the overview stands high in front of the building and looks at its middle", () => {
    expect(OVERVIEW.pos[1]).toBeGreaterThan(15);
    expect(OVERVIEW.pos[2]).toBeGreaterThan(FOOTPRINT.z1);
    expect(OVERVIEW.target[0]).toBeGreaterThan(FOOTPRINT.x0);
    expect(OVERVIEW.target[2]).toBeGreaterThan(FOOTPRINT.z0);
    expect(OVERVIEW.target[2]).toBeLessThan(FOOTPRINT.z1);
  });

  it("every room view stands in front of its own room, above head height, and looks into it", () => {
    for (const r of ROOMS) {
      const spot = roomSpot(r.id);
      expect(spot.pos[2], r.id).toBeGreaterThan(r.z + r.d / 2);
      expect(spot.pos[1], r.id).toBeGreaterThan(r.floor + 2);
      expect(Math.abs(spot.target[0] - r.x), r.id).toBeLessThan(r.w / 2);
      expect(Math.abs(spot.target[2] - r.z), r.id).toBeLessThan(r.d / 2);
      // closer than the overview, so flying in feels like walking up to the room
      expect(dist(spot.pos, spot.target), r.id).toBeLessThan(15);
    }
  });

  it("every desk view is close to its agent and looks at their face", () => {
    for (const r of ROOMS) {
      const seat = seatOf(r.id);
      const spot = deskSpot(r.id);
      expect(dist(spot.pos, seat), r.id).toBeLessThan(3.2);
      expect(spot.target[1] - seat[1], r.id).toBeGreaterThan(1);
      expect(spot.target[1] - seat[1], r.id).toBeLessThan(1.35);
    }
  });

  it("the opening glide starts outside the gate, ends at the reception view, and never jumps", () => {
    expect(introAt(0)).toEqual(INTRO_PATH[0]);
    const end = introAt(1);
    const want = roomSpot("maya");
    expect(dist(end.pos, want.pos)).toBeLessThan(0.001);
    expect(dist(end.target, want.target)).toBeLessThan(0.001);
    expect(INTRO_PATH[0].pos[2]).toBeGreaterThan(10); // outside, beyond the gate
    let prev = introAt(0);
    for (let i = 1; i <= 200; i++) {
      const now = introAt(i / 200);
      expect(dist(now.pos, prev.pos), `step ${i}`).toBeLessThan(0.45);
      expect(now.pos[1], `height at step ${i}`).toBeGreaterThan(1.2); // never dips under eye height
      prev = now;
    }
  });
});

describe("3D office: the cast", () => {
  it("all ten have a look, in one style, each in their own accent colour", () => {
    for (const a of AGENTS) {
      const look = CAST[a.id];
      expect(look, a.id).toBeTruthy();
      expect(look.top, a.id).toBe(a.color);
      for (const c of [look.skin, look.hair, look.iris, look.lips, look.top, look.collar, look.sash, look.trousers, look.jacket]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(new Set(AGENTS.map((a) => CAST[a.id].top)).size).toBe(10);
  });

  it("each role has its own prop, as the owner listed them", () => {
    expect(Object.fromEntries(AGENTS.map((a) => [a.id, CAST[a.id].prop]))).toEqual({
      maya: "headset", arjun: "charts", lena: "blueprints", kai: "laptop", rosa: "checklist",
      omar: "badge", priya: "notebook", leo: "folder", sam: "clipboard", hana: "toolkit",
    });
    for (const a of AGENTS) expect(PROP_LABEL[CAST[a.id].prop]).toBeTruthy();
  });

  it("hair and skin are varied", () => {
    expect(new Set(AGENTS.map((a) => CAST[a.id].hairStyle)).size).toBeGreaterThanOrEqual(8);
    expect(new Set(AGENTS.map((a) => CAST[a.id].skin)).size).toBeGreaterThanOrEqual(8);
    const broad = AGENTS.filter((a) => CAST[a.id].build === "broad").length;
    expect(broad).toBeGreaterThanOrEqual(3);
    expect(10 - broad).toBeGreaterThanOrEqual(3);
  });
});
