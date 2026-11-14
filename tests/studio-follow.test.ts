import { describe, expect, it } from "vitest";
import { AGENTS } from "@/config/agents";
import { ROOM_BY_ID, seatOf } from "@/lib/studio/building";
import { motionAt, planFetch } from "@/lib/studio/choreo";
import { FOLLOW_LOOK_UP, followOffset, followSpot, followSubject, followTime, smoothDamp } from "@/lib/studio/follow";
import { WALK } from "@/lib/studio/paths";

describe("Follow the job: who the camera stays with", () => {
  it("is the person whose desk the folder lies on", () => {
    expect(followSubject(null, "kai")).toBe("kai");
  });
  it("is the person fetching the folder, from the moment they stand up", () => {
    expect(followSubject("rosa", "kai")).toBe("rosa");
  });
  it("is nobody when there is no job", () => {
    expect(followSubject(null, null)).toBeNull();
  });
});

describe("Follow the job: where the camera is", () => {
  it("looks at the person from the open front of the building, from above", () => {
    for (const a of AGENTS) {
      const seat = seatOf(a.id);
      const view = followSpot(seat);
      expect(view.target).toEqual([seat[0], seat[1] + FOLLOW_LOOK_UP, seat[2]]);
      expect(view.pos[2]).toBeGreaterThan(seat[2] + 4); // in front (towards the viewer)
      expect(view.pos[1]).toBeGreaterThan(view.target[1] + 2); // above
    }
  });
  it("sees a person at a front desk through the open front, not through a side wall", () => {
    for (const a of AGENTS) {
      const r = ROOM_BY_ID[a.id];
      if (r.z < -5) continue;
      const view = followSpot(seatOf(a.id));
      const front = r.z + r.d / 2;
      // where the line from the person to the camera crosses the room's open front
      const t = (front - view.target[2]) / (view.pos[2] - view.target[2]);
      const x = view.target[0] + (view.pos[0] - view.target[0]) * t;
      expect(Math.abs(x - r.x)).toBeLessThan(r.w / 2 - 0.3);
    }
  });
  it("rises behind the front rooms, where their back walls would hide a walker", () => {
    const strip = followOffset([-8, 0, WALK.courtyard]);
    const room = followOffset(seatOf("maya"));
    const terrace = followOffset([-8, 0.6, WALK.terrace]);
    expect(strip[1]).toBeGreaterThan(room[1] + 4);
    // steep enough to look over a 3 metre wall one metre in front of the person
    expect(strip[1] / Math.hypot(strip[0], strip[2])).toBeGreaterThan(1.7);
    expect(terrace).toEqual(room);
  });
  it("comes closer on the veranda, and still looks over the entrance gate", () => {
    const view = followSpot([-1.6, 0, WALK.veranda]); // in line with the gate, which stands at z 6.6 and is 3.25 high
    expect(view.pos[2]).toBeLessThan(9);
    const t = (6.6 - view.target[2]) / (view.pos[2] - view.target[2]);
    expect(view.target[1] + (view.pos[1] - view.target[1]) * t).toBeGreaterThan(3.6);
  });
  it("changes smoothly along a whole walk: no jump between two steps", () => {
    for (const [who, from] of [["arjun", "maya"], ["sam", "priya"], ["priya", "omar"]] as const) {
      const plan = planFetch(who, from);
      let last = followSpot(motionAt(plan, 0).pos);
      for (let t = 0.05; t < plan.seconds; t += 0.05) {
        const now = followSpot(motionAt(plan, t).pos);
        const moved = Math.hypot(now.pos[0] - last.pos[0], now.pos[1] - last.pos[1], now.pos[2] - last.pos[2]);
        expect(moved).toBeLessThan(1.3); // before the camera adds its own smoothing (about a second)
        last = now;
      }
    }
  });
});

describe("Follow the job: smooth movement", () => {
  it("arrives without swinging past the target", () => {
    let x = 0;
    let v = 0;
    let max = 0;
    for (let i = 0; i < 400; i++) {
      [x, v] = smoothDamp(x, 14, v, followTime(Math.abs(14 - x)), 1 / 60);
      max = Math.max(max, x);
    }
    expect(max).toBeLessThanOrEqual(14);
    expect(x).toBeCloseTo(14, 2);
  });
  it("starts gently: the first frame of a far jump moves only a little", () => {
    const [x] = smoothDamp(0, 14, 0, followTime(14), 1 / 60);
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(0.05);
  });
  it("keeps up with a walking person, a short way behind", () => {
    let x = 0;
    let v = 0;
    let person = 0;
    for (let i = 0; i < 600; i++) {
      person += 1.9 / 60; // walking speed
      [x, v] = smoothDamp(x, person, v, followTime(person - x), 1 / 60);
    }
    expect(person - x).toBeGreaterThan(0);
    expect(person - x).toBeLessThan(1.2);
  });
  it("gives a far jump more time than a step", () => {
    expect(followTime(0.5)).toBeLessThan(followTime(14));
    expect(followTime(100)).toBeLessThanOrEqual(1.1);
  });
});
