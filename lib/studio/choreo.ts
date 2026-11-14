import type { AgentId } from "@/config/agents";
import { seatOf, type V3 } from "./building";
import { routeLength, routeToDesk } from "./paths";

/**
 * Fetching the job: when work is handed to someone, they stand up, walk to the desk of whoever has
 * the folder, take it, carry it back and sit down. Also: when the team cheers.
 * Pure timing and geometry, so it is unit-tested.
 */

export const WALK_SPEED = 1.9; // metres per second: a brisk walk
export const HURRY_SPEED = 3.2; // when the real job is already further along
const STAND = 0.7; // seconds to get up, and to sit down
const TAKE = 1.2; // seconds at the other desk
const TAKE_AT = 0.65; // the folder changes hands this long into the pause

// ---------- cheering ----------

/** A cheer lasts this long, then the arms come down and stay down. */
export const CHEER_SECONDS = 3;
const CHEER_FADE = 1;

/** How strongly someone cheers `t` seconds after starting: full at first, fading out, and over for good after three seconds. */
export function cheerStrength(t: number): number {
  if (!(t >= 0) || t >= CHEER_SECONDS) return 0;
  return Math.min(1, (CHEER_SECONDS - t) / CHEER_FADE);
}

/**
 * The team's cheer for a finished job. It happens once, at the moment the last holder (Sam) takes
 * the folder: not when the job's stage changes, and not again for as long as the job stays on screen.
 * One shared object: the choreographer writes it, every person reads it each frame.
 */
export interface Party {
  /** Goes up by one each time the team cheers. */
  n: number;
  /** The job has finished but its folder has not been collected yet: nobody cheers for their own part meanwhile. */
  held: boolean;
}
export const newParty = (): Party => ({ n: 0, held: false });

/**
 * Does someone cheer for their own part when their mood turns to "done"?
 * Not while a finished job's folder still waits to be collected (the team cheers together then),
 * and not when they only stopped typing an answer in the chat: that is not finished work.
 */
export function cheersForOwnPart(mood: string, party: Party | undefined, wasChatting: boolean): boolean {
  return mood === "done" && !party?.held && !wasChatting;
}

/** Another job came into focus, or the job in focus has just finished or been reopened. */
export function partyOnJob(party: Party, finished: boolean): void {
  party.held = finished;
}
/** Someone has just taken the folder from a desk. If that is the finished job's last holder, the team cheers. */
export function partyOnTake(party: Party, finished: boolean, who: AgentId, holder: AgentId | null): void {
  if (!finished || who !== holder) return;
  party.n += 1;
  party.held = false;
}
/** The folder already lies where it belongs (a finished job that was opened, or "reduce motion"): nothing to wait for, and no cheer. */
export function partyOnRest(party: Party, finished: boolean, folderAtHolder: boolean): void {
  if (!finished || folderAtHolder) party.held = false;
}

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
