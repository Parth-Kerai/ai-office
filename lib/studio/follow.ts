import type { AgentId } from "@/config/agents";
import { WALK } from "./paths";
import type { CameraSpot, V3 } from "./building";

/**
 * "Follow the job": the camera stays with whoever has the job folder. While the folder lies on a desk
 * that is the person at that desk; from the moment the next person stands up to fetch it, it is them,
 * all the way to the other desk and back. Visual only: it reads where people are and changes nothing.
 * Pure helpers (no three.js), so they are unit-tested.
 */

/** One shared object: the choreographer writes who has the job, the camera reads it each frame. */
export interface Tracker {
  who: AgentId | null;
}
export const newTracker = (): Tracker => ({ who: null });

/** Who the camera stays with: the person fetching the folder, or else the person whose desk it lies on. */
export function followSubject(fetching: AgentId | null, restingAt: AgentId | null): AgentId | null {
  return fetching ?? restingAt;
}

/** The camera looks at a point this far above the floor the person is on (about chest height, seated or standing). */
export const FOLLOW_LOOK_UP = 1.0;

/** From the front, a little to the right and above: the way a room is seen. Every room is open on this side. */
const OFFSET_ROOM: V3 = [1.2, 3.0, 7.6];
/** From high above: for the strip behind the front rooms, where their back walls would hide a person. */
const OFFSET_HIGH: V3 = [0.4, 12.5, 5.6];
/** Closer and steeper: on the veranda, so the camera stays inside the front garden and looks over the gate. */
const OFFSET_VERANDA: V3 = [0.8, 5.6, 4.2];

/** 0 at or below `a`, 1 at or above `b`, smooth in between. */
function ramp(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Where the camera is, measured from the point it looks at, for a person at `p`.
 * Behind the front rooms (the courtyard strip and the steps) the camera rises, so the person is seen
 * over those rooms' walls; on the veranda it comes closer, so the gate and the garden trees are not in the way.
 */
export function followOffset(p: V3): V3 {
  // 1 in the middle of the hidden strip, 0 on the terrace walkway and inside the front rooms
  const hidden = ramp(WALK.terrace + 0.3, WALK.stepsFoot, p[2]) * (1 - ramp(WALK.courtyard, WALK.courtyard + 2.45, p[2]));
  const veranda = ramp(WALK.veranda - 1.35, WALK.veranda - 0.05, p[2]);
  return [0, 1, 2].map((k) => OFFSET_ROOM[k] + (OFFSET_HIGH[k] - OFFSET_ROOM[k]) * hidden + (OFFSET_VERANDA[k] - OFFSET_ROOM[k]) * veranda) as V3;
}

/** The whole view for a person at `p`. */
export function followSpot(p: V3): CameraSpot {
  const o = followOffset(p);
  const target: V3 = [p[0], p[1] + FOLLOW_LOOK_UP, p[2]];
  return { pos: [target[0] + o[0], target[1] + o[1], target[2] + o[2]], target };
}

/** A far jump (the job went to another room) is given more time than a step, so the camera never snaps. */
export function followTime(distance: number): number {
  return Math.min(1.1, Math.max(0.4, 0.35 + distance / 16));
}

/**
 * Moves `cur` towards `target` like a soft spring that never swings past it: slow start, slow stop.
 * `time` is roughly how long it takes to arrive. Returns the new value and the new speed.
 */
export function smoothDamp(cur: number, target: number, vel: number, time: number, dt: number): [number, number] {
  const omega = 2 / Math.max(0.0001, time);
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = cur - target;
  const temp = (vel + omega * change) * dt;
  let next = target + (change + temp) * decay;
  let nextVel = (vel - omega * temp) * decay;
  // never past the target
  if (target - cur > 0 === next > target) {
    next = target;
    nextVel = 0;
  }
  return [next, nextVel];
}
