import type { AgentId } from "@/config/agents";
import { seatOf, type V3 } from "./building";
import { routeLength, routeToDesk } from "./paths";

/**
 * Fetching the job: when work is handed to someone, they stand up, walk to the desk of whoever has
 * the folder, take it, carry it back and sit down. Pure timing and geometry, so it is unit-tested.
 */

export const WALK_SPEED = 1.9; // metres per second: a brisk walk
export const HURRY_SPEED = 3.2; // when the real job is already further along
const STAND = 0.7; // seconds to get up, and to sit down
const TAKE = 1.2; // seconds at the other desk
const TAKE_AT = 0.65; // the folder changes hands this long into the pause

export interface FetchPlan {
  who: AgentId;
  from: AgentId;
  route: V3[];
  length: number;
  speed: number;
  /** Total time in seconds. */
  seconds: number;
}

export function planFetch(who: AgentId, from: AgentId, speed = WALK_SPEED): FetchPlan {
  const route = routeToDesk(who, from);
  const length = routeLength(route);
  return { who, from, route, length, speed, seconds: STAND + length / speed + TAKE + length / speed + STAND };
}

export type FetchPhase = "stand" | "out" | "take" | "back" | "sit" | "done";

export interface Motion {
  pos: V3;
  /** Which way the person faces, in radians: 0 looks at the viewer (the way everyone sits). */
  heading: number;
  /** 0 seated, 1 standing. */
  stand: number;
  /** Metres walked so far: drives the steps. */
  walked: number;
  /** True from the moment the folder is taken until it is put down on the own desk. */
  carrying: boolean;
  phase: FetchPhase;
}

/** The point `d` metres along a route, and the direction of travel there. */
function along(route: V3[], d: number): { pos: V3; heading: number } {
  let left = Math.max(0, d);
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1];
    const b = route[i];
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (left <= seg || i === route.length - 1) {
      const t = seg === 0 ? 0 : Math.min(1, left / seg);
      return { pos: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], heading: Math.atan2(b[0] - a[0], b[2] - a[2]) };
    }
    left -= seg;
  }
  return { pos: route[route.length - 1], heading: 0 };
}

const smooth = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/** Where the fetcher is, `t` seconds into the plan. */
export function motionAt(plan: FetchPlan, t: number): Motion {
  const walk = plan.length / plan.speed;
  const seat = seatOf(plan.who);
  if (t <= 0) return { pos: seat, heading: 0, stand: 0, walked: 0, carrying: false, phase: "stand" };
  if (t >= plan.seconds - 1e-6) return { pos: seat, heading: 0, stand: 0, walked: plan.length * 2, carrying: false, phase: "done" };
  if (t < STAND) return { pos: seat, heading: 0, stand: smooth(t / STAND), walked: 0, carrying: false, phase: "stand" };
  t -= STAND;
  if (t < walk) {
    const at = along(plan.route, t * plan.speed);
    return { pos: at.pos, heading: at.heading, stand: 1, walked: t * plan.speed, carrying: false, phase: "out" };
  }
  t -= walk;
  if (t < TAKE) {
    // at the other desk, facing the person who sits there
    return { pos: plan.route[plan.route.length - 1], heading: Math.PI, stand: 1, walked: plan.length, carrying: t >= TAKE_AT, phase: "take" };
  }
  t -= TAKE;
  if (t < walk) {
    const at = along(plan.route, plan.length - t * plan.speed);
    return { pos: at.pos, heading: at.heading + Math.PI, stand: 1, walked: plan.length + t * plan.speed, carrying: true, phase: "back" };
  }
  t -= walk;
  if (t < STAND) return { pos: seat, heading: 0, stand: 1 - smooth(t / STAND), walked: plan.length * 2, carrying: true, phase: "sit" };
  return { pos: seat, heading: 0, stand: 0, walked: plan.length * 2, carrying: false, phase: "done" };
}
