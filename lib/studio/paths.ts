import { AGENTS, type AgentId } from "@/config/agents";
import { ROOMS, ROOM_BY_ID, SAM_Y, TERRACE_Y, seatOf, type V3 } from "./building";

/**
 * Where people can walk in the 3D office. Pure geometry (no three.js), so it is unit-tested.
 *
 * Walkways:
 * - the veranda along the open fronts of the front rooms,
 * - four passages between the front rooms, through to the courtyard,
 * - a strip along the courtyard, four sets of steps up to the terrace,
 * - the terrace walkway along the fronts of the back rooms,
 * - the stairs down from Sam's raised office.
 * Inside a room a person leaves their chair to the side, walks round the desk, and out of the open front.
 */

export const WALK = {
  /** z of the veranda walkway in front of the front rooms. */
  veranda: 3.95,
  /** z of the strip between the front rooms' back walls and the courtyard beds. */
  courtyard: -3.95,
  /** z of the walkway on the terrace, in front of the back rooms. */
  terrace: -7.05,
  /** Where the terrace ends (its front edge). */
  terraceEdge: -6.6,
  /** Foot and head of the steps between courtyard and terrace. */
  stepsFoot: -5.55,
  stepsHead: -6.6,
  /** x of the four passages between the front rooms. */
  passages: [-12, -5, 5, 12] as const,
  /** x of the four sets of steps up to the terrace. */
  steps: [-10.5, -3.5, 3.5, 10.5] as const,
  /** Sam's stairs: x, the z of their head on the platform and of their foot on the landing. */
  samStairs: { x: ROOM_BY_ID.sam.x - 2.3, head: 3.05, foot: 4.95 },
} as const;

/** How a person gets round their own desk: which side they leave by, how far out, and how far in front visitors stand. */
const DESK: Record<AgentId, { side: 1 | -1; off: number; front: number; door: number }> = {
  maya: { side: 1, off: 1.66, front: 1.62, door: -0.2 },
  arjun: { side: 1, off: 1.33, front: 1.6, door: 0 },
  lena: { side: 1, off: 1.33, front: 1.6, door: 0 },
  kai: { side: 1, off: 1.33, front: 1.6, door: 0 },
  rosa: { side: 1, off: 1.33, front: 1.6, door: 0 },
  omar: { side: 1, off: 1.33, front: 1.6, door: 0 },
  priya: { side: 1, off: 1.33, front: 1.6, door: 0 },
  // Leo sits at the long meeting table: he leaves by its left end, and visitors stand at its far side.
  leo: { side: -1, off: 2.45, front: 2.1, door: 0 },
  sam: { side: -1, off: 1.48, front: 1.6, door: 0 },
  hana: { side: 1, off: 1.33, front: 1.6, door: 0 },
};

/** The footprint of a desk (or Leo's table with its chairs), for tests: nobody walks through it. */
export function deskRect(id: AgentId): { x0: number; x1: number; z0: number; z1: number } {
  const [sx, , sz] = seatOf(id);
  const half = id === "leo" ? 2.0 : DESK[id].off - 0.42;
  return { x0: sx - half, x1: sx + half, z0: sz + 0.2, z1: sz + (id === "leo" ? 1.45 : 0.98) };
}

/** Where a visitor stands at someone's desk, facing them. */
export function visitSpot(id: AgentId): V3 {
  const [sx, sy, sz] = seatOf(id);
  return [sx, sy, sz + DESK[id].front];
}

/** Where the job folder lies on someone's desk. */
export function folderSpot(id: AgentId): V3 {
  const [sx, sy, sz] = seatOf(id);
  return id === "leo" ? [sx - 0.55, sy + 0.775, sz + 1.05] : [sx - 0.32, sy + 0.775, sz + 0.82];
}

// ---------- the graph ----------

interface Node {
  key: string;
  p: V3;
  links: string[];
}

function buildGraph(): Map<string, Node> {
  const nodes = new Map<string, Node>();
  const add = (key: string, p: V3) => {
    if (!nodes.has(key)) nodes.set(key, { key, p, links: [] });
    return key;
  };
  const link = (a: string, b: string) => {
    nodes.get(a)!.links.push(b);
    nodes.get(b)!.links.push(a);
  };
  const chain = (keys: string[]) => {
    const sorted = [...keys].sort((a, b) => nodes.get(a)!.p[0] - nodes.get(b)!.p[0]);
    for (let i = 0; i < sorted.length - 1; i++) link(sorted[i], sorted[i + 1]);
  };

  const veranda: string[] = [];
  const terrace: string[] = [];
  const courtyard: string[] = [];

  for (const r of ROOMS) {
    const d = DESK[r.id];
    const [sx, sy, sz] = seatOf(r.id);
    const seat = add(`${r.id}:seat`, [sx, sy, sz]);
    const side = add(`${r.id}:side`, [sx + d.side * d.off, sy, sz]);
    const front = add(`${r.id}:front`, [sx + d.side * d.off, sy, sz + d.front]);
    const visit = add(`${r.id}:visit`, [sx, sy, sz + d.front]);
    link(seat, side);
    link(side, front);
    link(front, visit);
    let door: string;
    if (r.id === "sam") {
      // Sam's door is the head of the stairs; they lead down to a landing and round to the veranda.
      door = add("sam:door", [WALK.samStairs.x, SAM_Y, WALK.samStairs.head]);
      const foot = add("sam:foot", [WALK.samStairs.x, 0, WALK.samStairs.foot]);
      const turn = add("sam:turn", [WALK.passages[3] + 0.25, 0, WALK.samStairs.foot - 0.15]);
      link(door, foot);
      link(foot, turn);
      link(turn, add(`pass:${WALK.passages[3]}:front`, [WALK.passages[3], 0, WALK.veranda]));
    } else if (r.z < -5) {
      door = add(`${r.id}:door`, [r.x + d.door, TERRACE_Y, WALK.terrace]);
      terrace.push(door);
    } else {
      door = add(`${r.id}:door`, [r.x + d.door, 0, WALK.veranda]);
      veranda.push(door);
    }
    link(visit, door);
    link(front, door);
  }

  for (const x of WALK.passages) {
    const front = add(`pass:${x}:front`, [x, 0, WALK.veranda]);
    const back = add(`pass:${x}:back`, [x, 0, WALK.courtyard]);
    link(front, back);
    veranda.push(front);
    courtyard.push(back);
  }
  for (const x of WALK.steps) {
    const strip = add(`steps:${x}:strip`, [x, 0, WALK.courtyard]);
    const foot = add(`steps:${x}:foot`, [x, 0, WALK.stepsFoot]);
    const head = add(`steps:${x}:head`, [x, TERRACE_Y, WALK.stepsHead]);
    const top = add(`steps:${x}:top`, [x, TERRACE_Y, WALK.terrace]);
    link(strip, foot);
    link(foot, head);
    link(head, top);
    courtyard.push(strip);
    terrace.push(top);
  }
  chain(veranda);
  chain(courtyard);
  chain(terrace);
  return nodes;
}

let graph: Map<string, Node> | null = null;
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function shortest(from: string, to: string): V3[] {
  graph ??= buildGraph();
  const g = graph;
  const best = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, string>();
  const open = new Set<string>([from]);
  while (open.size) {
    let cur = "";
    for (const k of open) if (!cur || best.get(k)! < best.get(cur)!) cur = k;
    if (cur === to) break;
    open.delete(cur);
    for (const next of g.get(cur)!.links) {
      // Nobody takes a shortcut through someone else's chair.
      if (next.endsWith(":seat") && next !== to) continue;
      const d = best.get(cur)! + dist(g.get(cur)!.p, g.get(next)!.p);
      if (d < (best.get(next) ?? Infinity)) {
        best.set(next, d);
        prev.set(next, cur);
        open.add(next);
      }
    }
  }
  if (!best.has(to)) throw new Error(`No way from ${from} to ${to}`);
  const out: V3[] = [];
  for (let k: string | undefined = to; k; k = prev.get(k)) out.unshift(g.get(k)!.p);
  return out;
}

const routes = new Map<string, V3[]>();

/** The way from one person's chair to the spot in front of another person's desk. */
export function routeToDesk(from: AgentId, to: AgentId): V3[] {
  const key = `${from}>${to}`;
  if (!routes.has(key)) routes.set(key, shortest(`${from}:seat`, `${to}:visit`));
  return routes.get(key)!;
}

/** Length of a route in metres. */
export function routeLength(points: V3[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1], points[i]);
  return total;
}

/** Every pair of people, for tests and for warming up the routes. */
export function allPairs(): [AgentId, AgentId][] {
  return AGENTS.flatMap((a) => AGENTS.filter((b) => b.id !== a.id).map((b): [AgentId, AgentId] => [a.id, b.id]));
}
