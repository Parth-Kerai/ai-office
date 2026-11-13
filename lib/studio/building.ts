import type { AgentId } from "@/config/agents";

/**
 * The floor plan of the 3D office. Pure data and pure helpers (no three.js), so it is unit-tested.
 *
 * Seen from above (the viewer stands at the front):
 *
 *   back terrace (raised):   Arjun   Lena   Kai   Rosa   Omar
 *   courtyard garden
 *   front:            Hana   Priya   Maya (reception)   Leo   Sam (raised, overlooking the floor)
 *
 * A job walks the same way round: reception, then the back terrace from left to right, then Leo and
 * Priya at the front. Every room is open towards the viewer, like a paper diorama.
 */

export type V3 = [number, number, number];

export interface RoomDef {
  id: AgentId;
  /** Name of the room, for labels. */
  title: string;
  /** One line that says what happens here. */
  about: string;
  /** Centre of the room on the ground plan, in metres. x runs to the right, z towards the viewer. */
  x: number;
  z: number;
  /** Width (x), depth (z) and wall height. */
  w: number;
  d: number;
  h: number;
  /** Height of the room's floor above the front deck. */
  floor: number;
  /** Where the agent sits, relative to the room's centre. Everyone faces the viewer. */
  seat: [number, number];
}

const ROOM = { w: 6, d: 6, h: 2.8 } as const;
const BACK_Z = -10.6;
export const TERRACE_Y = 0.6;
export const SAM_Y = 1.0;

export const ROOMS: RoomDef[] = [
  { id: "maya", title: "Reception", about: "Maya welcomes each new job and writes the brief.", x: 0, z: 0, w: 9, d: 7, h: 3, floor: 0, seat: [0, -0.96] },
  { id: "arjun", title: "Analysis room", about: "Arjun turns the brief into requirements.", x: -14, z: BACK_Z, ...ROOM, floor: TERRACE_Y, seat: [-0.2, -0.9] },
  { id: "lena", title: "Architecture studio", about: "Lena designs the workflow.", x: -7, z: BACK_Z, ...ROOM, floor: TERRACE_Y, seat: [0.2, -0.9] },
  { id: "kai", title: "Build workshop", about: "Kai builds the n8n workflow.", x: 0, z: BACK_Z, ...ROOM, floor: TERRACE_Y, seat: [0, -0.9] },
  { id: "rosa", title: "Testing lab", about: "Rosa checks and tests the build.", x: 7, z: BACK_Z, ...ROOM, floor: TERRACE_Y, seat: [-0.2, -0.9] },
  { id: "omar", title: "Security room", about: "Omar reviews safety and privacy.", x: 14, z: BACK_Z, ...ROOM, floor: TERRACE_Y, seat: [0.2, -0.9] },
  { id: "priya", title: "Library", about: "Priya writes the guides.", x: -8.5, z: 0, ...ROOM, floor: 0, seat: [0.3, -0.7] },
  { id: "leo", title: "Proposal room", about: "Leo prepares the proposal.", x: 8.5, z: 0, ...ROOM, floor: 0, seat: [0, -0.75] },
  { id: "sam", title: "Manager's office", about: "Sam keeps the whole floor in view.", x: 15.5, z: 0, ...ROOM, floor: SAM_Y, seat: [0, -0.8] },
  { id: "hana", title: "Repair workshop", about: "Hana watches your live workflows and fixes them.", x: -15.5, z: 0, ...ROOM, floor: 0, seat: [0.2, -0.8] },
];

export const ROOM_BY_ID = Object.fromEntries(ROOMS.map((r) => [r.id, r])) as Record<AgentId, RoomDef>;

/** The whole building on the ground plan, with a margin. */
export const FOOTPRINT = { x0: -19.2, x1: 19.2, z0: -14.4, z1: 4.4 } as const;

/** Where an agent sits in the building: [x, floor height, z]. */
export function seatOf(id: AgentId): V3 {
  const r = ROOM_BY_ID[id];
  return [r.x + r.seat[0], r.floor, r.z + r.seat[1]];
}

/** The point above an agent's head where the name label hangs. */
export function labelOf(id: AgentId): V3 {
  const [x, y, z] = seatOf(id);
  return [x, y + 1.52, z];
}

// ---------- camera ----------

export interface CameraSpot {
  pos: V3;
  target: V3;
}

/** The whole floor at a glance. */
export const OVERVIEW: CameraSpot = { pos: [0, 24.5, 27], target: [0, 0.2, -4.6] };

/** One room: the viewer stands in front of it, a little to the right and above. */
export function roomSpot(id: AgentId): CameraSpot {
  const r = ROOM_BY_ID[id];
  const k = r.w / 9; // the reception is the widest room; smaller rooms are framed closer
  if (r.z < -5) {
    // A back room is seen from above the courtyard, looking over the front row's roofs.
    return { pos: [r.x + 2.4, r.floor + 4.4, r.z + r.d / 2 + 4.1], target: [r.x, r.floor + 0.95, r.z - 0.3] };
  }
  return {
    pos: [r.x + 4.7 * k, r.floor + 3.0 + 0.7 * k, r.z + r.d / 2 + 4.2 + 3.5 * k],
    target: [r.x - 0.1, r.floor + 1.15, r.z + 0.5 * k],
  };
}

/** Close to the agent at the desk. */
export function deskSpot(id: AgentId): CameraSpot {
  const [x, y, z] = seatOf(id);
  return { pos: [x + 0.85, y + 1.5, z + 2.46], target: [x + 0.05, y + 1.14, z + 0.12] };
}

/** The opening glide: through the gate, past the koi pond, into the reception. */
export const INTRO_PATH: CameraSpot[] = [
  { pos: [-1.6, 1.7, 15.5], target: [-1.6, 1.9, 6.6] },
  { pos: [-1.6, 1.6, 8.6], target: [-0.6, 1.4, 0.5] },
  { pos: [0.6, 1.9, 5.2], target: [0, 1.25, -0.9] },
  roomSpot("maya"),
];

/** A point on the opening glide, t from 0 to 1 (smooth through all the stops). */
export function introAt(t: number): CameraSpot {
  const n = INTRO_PATH.length - 1;
  const clamped = Math.min(1, Math.max(0, t));
  const eased = clamped * clamped * (3 - 2 * clamped);
  const f = eased * n;
  const i = Math.min(n - 1, Math.floor(f));
  const u = f - i;
  const at = (k: number) => INTRO_PATH[Math.min(n, Math.max(0, k))];
  const cr = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
  const mix = (pick: (s: CameraSpot) => V3): V3 =>
    [0, 1, 2].map((k) => cr(pick(at(i - 1))[k], pick(at(i))[k], pick(at(i + 1))[k], pick(at(i + 2))[k])) as V3;
  return { pos: mix((s) => s.pos), target: mix((s) => s.target) };
}

/** The order in which a job visits the rooms. */
export const PIPELINE: AgentId[] = ["maya", "arjun", "lena", "kai", "rosa", "omar", "priya", "leo"];
