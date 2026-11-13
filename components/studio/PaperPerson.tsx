"use client";

import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mixHex } from "@/lib/studio/clock";
import { Box, type V3 } from "./bits";
import { useEnv } from "./env";
import { cut, ellipseShape, loft, matte, paper, shell, smoothRings, surfaceNormal, surfacePoint, type Ring } from "./paper";

/**
 * A papercraft person: washi-paper skin, layered cut-paper hair and face, folded-paper clothes.
 * Natural adult proportions. Built from a few dozen small paper pieces, each with real thickness,
 * so the light makes soft shadows between the layers.
 */

export type Mood = "idle" | "working" | "done" | "problem";

export interface PersonLook {
  skin: string;
  hair: string;
  iris: string;
  lips: string;
  /** Main colour of the top (the agent's accent colour). */
  top: string;
  collar: string;
  sash: string;
  trousers: string;
  /** Outer winter layer. */
  jacket: string;
  headset: boolean;
}

const SEAT_Y = 0.495;
const FRONT = Math.PI / 2;

// ---------- the head ----------

/** Head slices from the chin (y = 0) to the crown. Width 14.4 cm, depth 18 cm, height 22.5 cm. */
const HEAD: Ring[] = smoothRings(
  [
    { y: 0.0, rx: 0.021, rz: 0.018, cz: 0.038 },
    { y: 0.011, rx: 0.038, rz: 0.037, cz: 0.026 },
    { y: 0.033, rx: 0.056, rz: 0.057, cz: 0.012 },
    { y: 0.062, rx: 0.064, rz: 0.071, cz: 0.004 },
    { y: 0.092, rx: 0.069, rz: 0.08, cz: 0.0 },
    { y: 0.122, rx: 0.072, rz: 0.085, cz: -0.002 },
    { y: 0.152, rx: 0.073, rz: 0.088, cz: -0.004 },
    { y: 0.182, rx: 0.069, rz: 0.087, cz: -0.006 },
    { y: 0.205, rx: 0.056, rz: 0.074, cz: -0.008 },
    { y: 0.219, rx: 0.034, rz: 0.046, cz: -0.008 },
    { y: 0.225, rx: 0.006, rz: 0.008, cz: -0.008 },
  ],
  2,
);
const HEAD_POWER = 2.25;

/** Where a face piece sits: on the skin at height y, x metres from the middle, lifted `lift` metres. */
function onFace(y: number, x: number, lift: number): { p: V3; q: THREE.Quaternion } {
  let lo = 0.02;
  let hi = Math.PI - 0.02;
  for (let i = 0; i < 26; i++) {
    const mid = (lo + hi) / 2;
    if (surfacePoint(HEAD, y, mid, 0, HEAD_POWER).x > x) lo = mid;
    else hi = mid;
  }
  const theta = (lo + hi) / 2;
  const n = surfaceNormal(HEAD, y, theta, HEAD_POWER);
  const p = surfacePoint(HEAD, y, theta, 0, HEAD_POWER).addScaledVector(n, lift);
  return { p: [p.x, p.y, p.z], q: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n) };
}

// ---------- cut-paper face pieces (2D outlines, in metres) ----------

const EYE_W = 0.0138;
const EYE_H = 0.0072;

/** The almond of an open eye. Drawn for the eye on the viewer's right; the other is mirrored. */
function eyeShape(grow = 1): THREE.Shape {
  const w = EYE_W * grow;
  const h = EYE_H * grow;
  const s = new THREE.Shape();
  s.moveTo(-w, -h * 0.1);
  s.bezierCurveTo(-w * 0.55, h * 1.2, w * 0.4, h * 1.3, w, h * 0.3);
  s.bezierCurveTo(w * 0.45, -h * 0.95, -w * 0.5, -h * 0.9, -w, -h * 0.1);
  return s;
}

/** The dark upper lash line, a little thicker towards the outer corner, with a short wing. */
function lashShape(): THREE.Shape {
  const w = EYE_W;
  const h = EYE_H;
  const s = new THREE.Shape();
  s.moveTo(-w * 1.02, -h * 0.15);
  s.bezierCurveTo(-w * 0.55, h * 1.28, w * 0.4, h * 1.4, w * 1.16, h * 0.62);
  s.lineTo(w * 1.02, h * 0.28);
  s.bezierCurveTo(w * 0.4, h * 1.02, -w * 0.5, h * 0.95, -w * 0.98, -h * 0.2);
  return s;
}

/** The closed lid: skin that comes down over the eye, with a dark lash line at its lower edge. */
function lidShape(): THREE.Shape {
  const w = EYE_W * 1.04;
  const h = EYE_H;
  const s = new THREE.Shape();
  s.moveTo(-w, 0);
  s.bezierCurveTo(-w * 0.55, h * 1.3, w * 0.4, h * 1.4, w, h * 0.4);
  s.bezierCurveTo(w * 0.45, -h * 1.0, -w * 0.5, -h * 0.95, -w, 0);
  return s;
}

function browShape(): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(-0.0128, -0.0008);
  s.bezierCurveTo(-0.006, 0.0034, 0.004, 0.0046, 0.0148, 0.0008);
  s.bezierCurveTo(0.005, 0.0016, -0.005, -0.0008, -0.0118, -0.0046);
  return s;
}

/** Lips for a given smile (0 = calm, 1 = warm smile, -0.6 = worried). */
function lipShapes(smile: number): { upper: THREE.Shape; lower: THREE.Shape } {
  const w = 0.0175 * (1 + 0.16 * Math.max(0, smile));
  const c = 0.0042 * smile; // corners go up with a smile
  const dip = -0.0006 - 0.0016 * Math.max(0, smile); // the line between the lips curves down in the middle
  const upper = new THREE.Shape();
  upper.moveTo(-w, c);
  upper.bezierCurveTo(-w * 0.55, 0.0026 + c * 0.4, -0.0045, 0.0042, -0.0016, 0.0034);
  upper.quadraticCurveTo(0, 0.0024, 0.0016, 0.0034);
  upper.bezierCurveTo(0.0045, 0.0042, w * 0.55, 0.0026 + c * 0.4, w, c);
  upper.quadraticCurveTo(0, dip * 2 - c * 0.2, -w, c);
  const lower = new THREE.Shape();
  lower.moveTo(-w * 0.9, c * 0.86);
  lower.quadraticCurveTo(0, dip * 2 - c * 0.2, w * 0.9, c * 0.86);
  lower.bezierCurveTo(w * 0.5, -0.0064 + c * 0.2, -w * 0.5, -0.0064 + c * 0.2, -w * 0.9, c * 0.86);
  return { upper, lower };
}

/** A folded-paper nose: two side planes meeting at a ridge, and a small plane underneath. */
const NOSE = (() => {
  const v = {
    bl: [-0.0042, 0.037, 0.0], br: [0.0042, 0.037, 0.0], bt: [0, 0.037, 0.0026],
    l: [-0.0098, 0.001, 0.0006], r: [0.0098, 0.001, 0.0006], tip: [0, 0.0045, 0.0122], under: [0, -0.0018, 0.003],
  };
  const tris = [
    v.bl, v.l, v.tip, v.bl, v.tip, v.bt, // left plane
    v.bt, v.tip, v.br, v.br, v.tip, v.r, // right plane
    v.l, v.under, v.tip, v.under, v.r, v.tip, // underside
  ].flat();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(tris.flatMap((_, i) => (i % 3 === 0 ? [0.5, 0.5] : [])), 2));
  g.computeVertexNormals();
  return g;
})();

// ---------- body pieces ----------

const TORSO: Ring[] = smoothRings(
  [
    { y: 0.0, rx: 0.15, rz: 0.1 },
    { y: 0.1, rx: 0.132, rz: 0.09 },
    { y: 0.2, rx: 0.118, rz: 0.082 },
    { y: 0.32, rx: 0.136, rz: 0.097, cz: 0.006 },
    { y: 0.42, rx: 0.148, rz: 0.088 },
    { y: 0.472, rx: 0.14, rz: 0.074 },
    { y: 0.503, rx: 0.074, rz: 0.056 },
    { y: 0.522, rx: 0.04, rz: 0.04 },
  ],
  1,
);
const TORSO_POWER = 2.3;
const SHOULDER_X = 0.156;
/** The head is a touch larger than life, so the face reads well from across the room. */
const HEAD_SCALE = 1.07;

const UPPER_ARM = loft([{ y: -0.27, rx: 0.035, rz: 0.037 }, { y: -0.14, rx: 0.039, rz: 0.041 }, { y: -0.02, rx: 0.043, rz: 0.046 }, { y: 0.012, rx: 0.03, rz: 0.034 }], 9, 2.2);
const SLEEVE_LONG = loft([{ y: -0.215, rx: 0.043, rz: 0.034 }, { y: -0.19, rx: 0.041, rz: 0.033 }, { y: 0.005, rx: 0.036, rz: 0.038 }], 9, 2.2);
const FOREARM_SKIN = loft([{ y: -0.245, rx: 0.023, rz: 0.02 }, { y: -0.12, rx: 0.028, rz: 0.027 }, { y: 0.0, rx: 0.033, rz: 0.034 }], 10);
const HAND = loft([{ y: -0.088, rx: 0.024, rz: 0.007 }, { y: -0.05, rx: 0.036, rz: 0.012 }, { y: -0.012, rx: 0.031, rz: 0.015 }, { y: 0.008, rx: 0.025, rz: 0.02 }], 10, 2.6);
const THUMB = loft([{ y: -0.046, rx: 0.008, rz: 0.007 }, { y: 0, rx: 0.011, rz: 0.01 }], 6);
const NECK = loft([{ y: 0, rx: 0.031, rz: 0.034 }, { y: 0.085, rx: 0.027, rz: 0.03 }], 12, 2, "none");
const BUN = new THREE.IcosahedronGeometry(0.043, 1);

/** A thin strip between two points (collars, straps, the headset's microphone arm). */
function Strip({ from, to, w, t, mat, roll = 0 }: { from: V3; to: V3; w: number; t: number; mat: THREE.Material; roll?: number }) {
  const { pos, quat, len } = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const dir = b.clone().sub(a);
    const len = dir.length();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), roll));
    return { pos: a.add(b).multiplyScalar(0.5), quat, len };
  }, [from, to, roll]);
  return (
    <mesh position={pos} quaternion={quat} scale={[w, len, t]} material={mat} castShadow>
      <boxGeometry args={[1, 1, 1]} />
    </mesh>
  );
}

/** Joint angles for each mood: shoulder pitch, elbow bend, forearm turn-in, hand tilt (radians). */
interface ArmPose {
  shoulder: number;
  elbow: number;
  turn: number;
  hand: number;
}
const POSES: Record<Mood, { left: ArmPose; right: ArmPose; headPitch: number; headRoll: number; smile: number; brow: number }> = {
  idle: { left: { shoulder: -0.36, elbow: -1.64, turn: 0.3, hand: 0.5 }, right: { shoulder: -0.36, elbow: -1.64, turn: 0.3, hand: 0.5 }, headPitch: 0.1, headRoll: 0, smile: 0.35, brow: 0 },
  working: { left: { shoulder: -0.36, elbow: -1.66, turn: 0.24, hand: 0.52 }, right: { shoulder: -0.36, elbow: -1.66, turn: 0.24, hand: 0.52 }, headPitch: 0.2, headRoll: 0, smile: 0.15, brow: -0.1 },
  done: { left: { shoulder: -0.62, elbow: -2.25, turn: 0.5, hand: 0.1 }, right: { shoulder: -0.62, elbow: -2.25, turn: 0.5, hand: 0.1 }, headPitch: -0.06, headRoll: 0.05, smile: 1, brow: 0.5 },
  problem: { left: { shoulder: -0.36, elbow: -1.64, turn: 0.3, hand: 0.5 }, right: { shoulder: -0.78, elbow: -2.52, turn: 0.62, hand: -0.2 }, headPitch: 0.12, headRoll: -0.14, smile: -0.6, brow: -1 },
};

export function PaperPerson({ at, look, mood, attention, onPick }: { at: V3; look: PersonLook; mood: Mood; attention: number; onPick?: () => void }) {
  const { look: season, still } = useEnv();
  const warm = season.warmClothes;
  const longSleeves = warm >= 0.3;
  const jacket = warm >= 0.62;
  const scarf = warm >= 0.85;

  // ----- materials -----
  const skin = paper(look.skin, { smooth: true });
  const skinThin = paper(look.skin, { thin: true, smooth: true });
  const hairBase = paper(look.hair, { thin: true, grain: 0.9 });
  const hairMid = paper(mixHex(look.hair, "#8a5a3a", 0.14), { thin: true, grain: 0.9 });
  const hairHi = paper(mixHex(look.hair, "#b07a4e", 0.24), { thin: true, grain: 0.9 });
  const top = paper(look.top, { folded: true });
  const collar = paper(look.collar, { thin: true });
  const collarInner = paper(mixHex(look.top, "#ffffff", 0.45), { thin: true });
  const jacketMat = paper(look.jacket, { folded: true, thin: true });
  const jacketTrim = paper(mixHex(look.jacket, "#ffffff", 0.28), { thin: true });
  const white = paper("#fbf7ef", { thin: true, grain: 0.3 });
  const dark = paper("#1f1714", { thin: true, grain: 0.3 });
  const iris = paper(look.iris, { thin: true, grain: 0.3 });
  const irisRim = paper(mixHex(look.iris, "#000000", 0.5), { thin: true, grain: 0.3 });
  const lipUpper = paper(mixHex(look.lips, "#5a2420", 0.25), { thin: true, grain: 0.3 });
  const lipLower = paper(look.lips, { thin: true, grain: 0.3 });
  const blush = useMemo(() => new THREE.MeshStandardMaterial({ color: "#ee8f86", transparent: true, opacity: 0.17, roughness: 1, depthWrite: false }), []);
  const sparkle = useMemo(() => new THREE.MeshBasicMaterial({ color: "#ffffff" }), []);
  const plastic = matte("#2c2c33", { roughness: 0.5 });

  // ----- geometry, built once -----
  const geo = useMemo(() => {
    const head = loft(HEAD, 26, HEAD_POWER);
    const torso = loft(TORSO, 14, TORSO_POWER);
    const sash = loft([{ y: 0.145, rx: 0.129, rz: 0.091 }, { y: 0.19, rx: 0.125, rz: 0.089 }, { y: 0.235, rx: 0.128, rz: 0.09 }], 14, TORSO_POWER, "none");
    const scarfRing = loft([{ y: 0.47, rx: 0.07, rz: 0.066 }, { y: 0.5, rx: 0.078, rz: 0.072 }, { y: 0.535, rx: 0.066, rz: 0.062 }, { y: 0.555, rx: 0.046, rz: 0.046 }], 10, 2.2, "none");

    // signed angle from the front: positive towards the viewer's right
    const fromFront = (theta: number) => {
      let d = FRONT - theta;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      return d;
    };
    // 0 at a, 1 at b, smooth in between (a may be larger than b)
    const ss = (a: number, b: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const onTorso = { power: TORSO_POWER };
    const onHead = { power: HEAD_POWER };

    // the neckline: a V of skin, a pale inner collar along its edge, and the cream collar of the wrap top, left over right
    const vLine = (s: number) => 0.34 + 0.172 * Math.min(1, Math.abs(s) / 0.6);
    const neckSkin = shell(TORSO, { ...onTorso, from: FRONT - 0.6, to: FRONT + 0.6, top: 0.517, edge: (th) => vLine(fromFront(th)), out: 0.0025, cols: 18, rows: 5 });
    const collarIn = shell(TORSO, { ...onTorso, from: FRONT - 0.62, to: FRONT + 0.62, top: (th) => Math.min(0.517, vLine(fromFront(th)) + 0.013), edge: (th) => vLine(fromFront(th)) - 0.004, out: 0.0045, cols: 20, rows: 2 });
    const wrapLine = (s: number) => 0.34 + 0.172 * (s / 0.6);
    const collarR = shell(TORSO, { ...onTorso, from: FRONT - 0.66, to: FRONT + 0.16, top: (th) => wrapLine(fromFront(th)) - 0.001, edge: (th) => wrapLine(fromFront(th)) - 0.03, out: 0.0078, cols: 16, rows: 2 });
    const collarL = shell(TORSO, { ...onTorso, from: FRONT - 0.02, to: FRONT + 0.66, top: (th) => wrapLine(-fromFront(th)) - 0.001, edge: (th) => wrapLine(-fromFront(th)) - 0.03, out: 0.006, cols: 14, rows: 2 });

    // winter jacket: open at the front, with a paler band down each front edge
    const jacketShell = shell(TORSO, { ...onTorso, from: FRONT + 0.48, to: FRONT + Math.PI * 2 - 0.48, top: 0.494, edge: () => -0.02, out: 0.012, cols: 26, rows: 7 });
    const jacketEdgeL = shell(TORSO, { ...onTorso, from: FRONT + 0.44, to: FRONT + 0.62, top: 0.496, edge: () => -0.02, out: 0.0145, cols: 3, rows: 7 });
    const jacketEdgeR = shell(TORSO, { ...onTorso, from: FRONT - 0.62, to: FRONT - 0.44, top: 0.496, edge: () => -0.02, out: 0.0145, cols: 3, rows: 7 });
    // base layer: the whole scalp, hairline at the forehead, down in front of the ears, up at the nape (hair is tied up)
    const hairlineBase = (theta: number) => {
      const a = Math.abs(fromFront(theta));
      const forehead = 0.188 - 0.01 * ss(0.2, 0.8, a);
      const side = forehead - (forehead - 0.098) * ss(0.82, 1.22, a);
      return side + (0.06 - 0.098) * ss(1.5, 2.0, a) + 0.014 * ss(2.4, 3.1, a);
    };
    const base = shell(HEAD, { ...onHead, from: FRONT, to: FRONT + Math.PI * 2, top: 0.2247, edge: hairlineBase, out: 0.003, cols: 64, rows: 10 });
    // fringe: parted on her left, swept across the forehead and down to the temple
    const fringe = shell(HEAD, {
      ...onHead, from: FRONT - 0.74, to: FRONT + 1.32, top: 0.222, out: 0.007, cols: 40, rows: 9,
      edge: (theta) => {
        const s = fromFront(theta); // 0.74 at the parting ... -1.32 in front of the far ear
        // stays above the eyebrows across the forehead, then falls past the temple
        return 0.186 - 0.012 * ss(0.74, 0.2, s) - 0.014 * ss(0.2, -0.45, s) - 0.01 * ss(-0.45, -0.85, s) - 0.062 * ss(-0.85, -1.32, s);
      },
    });
    // the smaller piece on the other side of the parting
    const fringeSide = shell(HEAD, {
      ...onHead, from: FRONT - 1.34, to: FRONT - 0.6, top: 0.222, out: 0.006, cols: 18, rows: 9,
      edge: (theta) => 0.185 - 0.006 * ss(0.6, 0.85, fromFront(theta)) - 0.07 * ss(0.85, 1.34, fromFront(theta)),
    });
    // a lighter top layer that follows the sweep of the fringe, for depth
    const strandA = shell(HEAD, {
      ...onHead, from: FRONT + 0.1, to: FRONT + 1.2, top: 0.2215, out: 0.0105, cols: 22, rows: 9,
      edge: (theta) => { const s = fromFront(theta); return 0.196 - 0.016 * ss(-0.1, -0.7, s) - 0.05 * ss(-0.8, -1.2, s); },
    });
    const strandB = shell(HEAD, { ...onHead, from: FRONT - 1.1, to: FRONT - 0.66, top: 0.2215, out: 0.0095, cols: 10, rows: 9, edge: (theta) => 0.198 - 0.05 * ss(0.66, 1.1, fromFront(theta)) });
    // a loose lock in front of each ear
    const lockL = shell(HEAD, { ...onHead, from: FRONT + 1.12, to: FRONT + 1.3, top: 0.15, out: 0.009, cols: 5, rows: 8, edge: () => 0.058 });
    const lockR = shell(HEAD, { ...onHead, from: FRONT - 1.3, to: FRONT - 1.14, top: 0.15, out: 0.009, cols: 5, rows: 8, edge: () => 0.07 });

    const eye = cut(eyeShape(), 0.0012, 14);
    const lash = cut(lashShape(), 0.0012, 14);
    const lid = cut(lidShape(), 0.001, 14);
    const lidLine = cut(lashShape(), 0.0008, 14);
    const brow = cut(browShape(), 0.0016, 10);
    const lips = [-0.6, 0.15, 0.35, 1].map((s) => {
      const l = lipShapes(s);
      return { smile: s, upper: cut(l.upper, 0.0012, 12), lower: cut(l.lower, 0.0016, 12) };
    });
    const disc = (r: number, t = 0.0008) => cut(ellipseShape(r, r), t, 18);
    const ear = cut(ellipseShape(0.0085, 0.0155), 0.004, 12);
    const earIn = cut(ellipseShape(0.0045, 0.0095), 0.0008, 10);
    const cheek = new THREE.CircleGeometry(0.015, 24);
    const noseBall = new THREE.SphereGeometry(1, 14, 10);
    return {
      head, torso, sash, jacketShell, jacketEdgeL, jacketEdgeR, neckSkin, collarIn, collarR, collarL, scarfRing, base, fringe, fringeSide, strandA, strandB, lockL, lockR, eye, lash, lid, lidLine, brow, lips,
      irisRim: disc(0.0063), iris: disc(0.0054, 0.0012), pupil: disc(0.0026, 0.0016), glint: disc(0.0013, 0.002), glintSmall: disc(0.0007, 0.002), ear, earIn, cheek, noseBall,
    };
  }, []);

  const spots = useMemo(
    () => ({
      eyeR: onFace(0.117, 0.0305, 0.0006),
      eyeL: onFace(0.117, -0.0305, 0.0006),
      browR: onFace(0.1345, 0.031, 0.001),
      browL: onFace(0.1345, -0.031, 0.001),
      nose: onFace(0.079, 0, -0.0004),
      mouth: onFace(0.0525, 0, 0.0005),
      cheekR: onFace(0.078, 0.039, 0.0009),
      cheekL: onFace(0.078, -0.039, 0.0009),
      earR: onFace(0.104, 0.0716, -0.001),
      earL: onFace(0.104, -0.0716, -0.001),
    }),
    [],
  );

  // ----- moving parts -----
  const torsoRef = useRef<THREE.Group>(null);
  const headRef = useRef<THREE.Group>(null);
  const lidRefs = useRef<(THREE.Group | null)[]>([]);
  const irisRefs = useRef<(THREE.Group | null)[]>([]);
  const browRefs = useRef<(THREE.Group | null)[]>([]);
  const lipRefs = useRef<(THREE.Group | null)[]>([]);
  const arm = useRef<Record<string, THREE.Group | null>>({});
  const state = useRef({
    pose: structuredClone(POSES.idle), blinkAt: 2.5, blink: 0, lookUntil: 0, lookYaw: 0, lookPitch: 0, glanceAt: 6, glance: 0, moodSince: 0, lastMood: mood as Mood, t: 0,
  });

  // A click: look up at the visitor and smile for a moment.
  useEffect(() => {
    if (attention > 0) state.current.lookUntil = state.current.t + 3.2;
  }, [attention]);

  const tmp = useMemo(() => ({ v: new THREE.Vector3(), m: new THREE.Matrix4() }), []);

  useFrame(({ camera }, dtRaw) => {
    const s = state.current;
    const dt = Math.min(dtRaw, 0.05);
    s.t += dt;
    const t = s.t;
    if (s.lastMood !== mood) {
      s.lastMood = mood;
      s.moodSince = t;
    }
    const target = POSES[mood];
    const looking = t < s.lookUntil;
    const k = 1 - Math.exp(-dt * (still ? 60 : 6));
    const mixTo = (a: number, b: number) => a + (b - a) * k;

    // blend the pose
    for (const side of ["left", "right"] as const) {
      for (const key of ["shoulder", "elbow", "turn", "hand"] as const) s.pose[side][key] = mixTo(s.pose[side][key], target[side][key]);
    }
    const smileTarget = looking ? Math.max(0.9, target.smile) : target.smile;
    s.pose.smile = mixTo(s.pose.smile, smileTarget);
    s.pose.brow = mixTo(s.pose.brow, looking ? 0.6 : target.brow);

    // breathing
    const breath = still ? 0 : Math.sin(t * 1.25);
    if (torsoRef.current) {
      torsoRef.current.scale.set(1 + breath * 0.004, 1 + breath * 0.007, 1 + breath * 0.012);
      torsoRef.current.rotation.x = 0.03 + (mood === "working" ? 0.035 : 0);
    }

    // arms: typing taps when working, a small cheer when just done
    const typing = mood === "working" && !still;
    const cheer = mood === "done" && !still ? Math.max(0, 1 - (t - s.moodSince) / 2.4) : 0;
    for (const [side, sign] of [["left", -1], ["right", 1]] as const) {
      const p = s.pose[side];
      const sh = arm.current[`${side}Shoulder`];
      const el = arm.current[`${side}Elbow`];
      const ha = arm.current[`${side}Hand`];
      const bounce = cheer * Math.abs(Math.sin(t * 9)) * 0.22;
      if (sh) sh.rotation.set(p.shoulder - bounce, 0, sign * 0.13 + breath * 0.004 * sign);
      if (el) el.rotation.set(p.elbow - bounce * 0.6, -sign * p.turn, 0);
      if (ha) ha.rotation.set(p.hand + (typing ? Math.max(0, Math.sin(t * (sign > 0 ? 13 : 11) + sign)) * 0.2 : 0), 0, -sign * 0.1);
    }

    // head: look at the visitor when clicked, otherwise rest, with a small glance now and then
    const head = headRef.current;
    if (head) {
      let yaw = 0;
      let pitch = target.headPitch;
      if (looking && head.parent) {
        tmp.m.copy(head.parent.matrixWorld).invert();
        tmp.v.copy(camera.position).applyMatrix4(tmp.m);
        yaw = THREE.MathUtils.clamp(Math.atan2(tmp.v.x, tmp.v.z), -0.6, 0.6);
        pitch = THREE.MathUtils.clamp(-Math.atan2(tmp.v.y - 0.1, Math.hypot(tmp.v.x, tmp.v.z)), -0.4, 0.3);
      } else if (!still) {
        if (t > s.glanceAt) {
          s.glance = (Math.random() - 0.5) * 0.5;
          s.glanceAt = t + 4 + Math.random() * 5;
        }
        yaw = s.glance + Math.sin(t * 0.4) * 0.03;
        pitch += Math.sin(t * 0.55) * 0.015 + (typing ? Math.sin(t * 2.1) * 0.012 : 0);
      }
      s.lookYaw = mixTo(s.lookYaw, yaw);
      s.lookPitch = mixTo(s.lookPitch, pitch);
      head.rotation.set(s.lookPitch, s.lookYaw, mixTo(head.rotation.z, looking ? 0.05 : target.headRoll));
    }

    // blink
    if (!still && t > s.blinkAt) {
      s.blink = 1;
      s.blinkAt = t + 2.6 + Math.random() * 3.4;
    }
    s.blink = Math.max(0, s.blink - dt / 0.16);
    const closed = Math.sin(Math.min(1, s.blink) * Math.PI); // down and up
    const squint = Math.max(0, s.pose.smile - 0.6) * 0.45; // smiling eyes
    for (const lid of lidRefs.current) {
      if (!lid) continue;
      const down = Math.max(closed, squint);
      lid.visible = down > 0.04;
      lid.scale.y = Math.max(0.04, down);
    }
    // eyes follow the head's glance a little
    const eyeX = THREE.MathUtils.clamp(s.lookYaw * 0.004, -0.0018, 0.0018);
    for (const g of irisRefs.current) if (g) g.position.x = eyeX;

    // brows: up when pleased, inner ends up when worried
    browRefs.current.forEach((b, i) => {
      if (!b) return;
      const sign = i === 0 ? 1 : -1;
      b.position.y = s.pose.brow > 0 ? s.pose.brow * 0.0022 : 0;
      b.rotation.z = s.pose.brow < 0 ? sign * s.pose.brow * 0.26 : 0;
    });

    // mouth: show the lips closest to the current smile
    let best = 0;
    geo.lips.forEach((l, i) => {
      if (Math.abs(l.smile - s.pose.smile) < Math.abs(geo.lips[best].smile - s.pose.smile)) best = i;
    });
    lipRefs.current.forEach((g, i) => {
      if (g) g.visible = i === best;
    });
  });

  const hover = (over: boolean) => (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    document.body.style.cursor = over && onPick ? "pointer" : "";
  };
  const pick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    onPick?.();
  };

  const eye = (side: 1 | -1, i: number) => {
    const spot = side === 1 ? spots.eyeR : spots.eyeL;
    return (
      <group position={spot.p} quaternion={spot.q} scale={[side, 1, 1]}>
        <mesh geometry={geo.eye} material={white} />
        <group ref={(g) => void (irisRefs.current[i] = g)}>
          <mesh geometry={geo.irisRim} position={[0, 0.0004, 0.0012]} material={irisRim} />
          <mesh geometry={geo.iris} position={[0, 0.0004, 0.0014]} material={iris} />
          <mesh geometry={geo.pupil} position={[0, 0.0004, 0.0018]} material={dark} />
          <mesh geometry={geo.glint} position={[0.0019 * side, 0.0022, 0.0022]} material={sparkle} />
          <mesh geometry={geo.glintSmall} position={[-0.0017 * side, -0.0012, 0.0022]} material={sparkle} />
        </group>
        {/* the lid comes down from the top of the eye when blinking */}
        <group position={[0, EYE_H * 1.25, 0.0034]} ref={(g) => void (lidRefs.current[i] = g)} scale={[1, 0.04, 1]} visible={false}>
          <group position={[0, -EYE_H * 1.25, 0]}>
            <mesh geometry={geo.lid} material={skinThin} />
            <mesh geometry={geo.lidLine} position={[0, -EYE_H * 1.45, 0.0008]} scale={[1, -0.7, 1]} material={dark} />
          </group>
        </group>
        <mesh geometry={geo.lash} position={[0, 0, 0.0044]} material={dark} />
      </group>
    );
  };

  const armSide = (side: "left" | "right") => {
    const sign = side === "left" ? -1 : 1;
    return (
      <group position={[sign * SHOULDER_X, 0.452, 0.004]} ref={(g) => void (arm.current[`${side}Shoulder`] = g)}>
        <mesh geometry={UPPER_ARM} material={top} castShadow />
        {jacket && <mesh geometry={UPPER_ARM} scale={[1.13, 1.03, 1.13]} material={paper(look.jacket, { folded: true })} castShadow />}
        <group position={[0, -0.27, 0]} ref={(g) => void (arm.current[`${side}Elbow`] = g)}>
          <mesh geometry={FOREARM_SKIN} material={skin} castShadow />
          {longSleeves && <mesh geometry={SLEEVE_LONG} material={top} castShadow />}
          {jacket && <mesh geometry={SLEEVE_LONG} scale={[1.15, 0.82, 1.18]} material={paper(look.jacket, { folded: true })} castShadow />}
          <group position={[0, -0.245, 0]} ref={(g) => void (arm.current[`${side}Hand`] = g)}>
            <mesh geometry={HAND} material={skin} castShadow />
            <mesh geometry={THUMB} position={[-sign * 0.03, -0.012, 0.004]} rotation={[0, 0, -sign * 0.55]} material={skin} />
          </group>
        </group>
      </group>
    );
  };

  return (
    <group position={at} onClick={pick} onPointerOver={hover(true)} onPointerOut={hover(false)}>
      <group position={[0, SEAT_Y, 0]}>
        {/* seated legs */}
        {[-1, 1].map((s) => (
          <group key={s}>
            <Box size={[0.135, 0.125, 0.43]} at={[s * 0.088, 0.062, 0.2]} mat={paper(look.trousers, { folded: true })} />
            <Box size={[0.11, 0.44, 0.115]} at={[s * 0.088, -0.215, 0.375]} mat={paper(look.trousers, { folded: true })} />
            <Box size={[0.095, 0.055, 0.21]} at={[s * 0.088, -0.462, 0.42]} mat={matte("#2a2320")} />
          </group>
        ))}

        <group ref={torsoRef}>
          <mesh geometry={geo.torso} material={top} castShadow receiveShadow />
          <mesh geometry={geo.sash} material={paper(look.sash, { folded: true })} castShadow />
          <Box size={[0.06, 0.045, 0.016]} at={[0.045, 0.19, 0.088]} rot={[0, 0, 0.3]} mat={paper(look.sash, { folded: true })} />

          {/* layered neckline: skin, a pale inner collar, and the cream collar of the wrap top, left over right */}
          <mesh geometry={geo.neckSkin} material={skinThin} />
          <mesh geometry={geo.collarIn} material={collarInner} />
          <mesh geometry={geo.collarL} material={collar} castShadow />
          <mesh geometry={geo.collarR} material={collar} castShadow />

          {jacket && (
            <>
              <mesh geometry={geo.jacketShell} material={jacketMat} castShadow />
              <mesh geometry={geo.jacketEdgeL} material={jacketTrim} />
              <mesh geometry={geo.jacketEdgeR} material={jacketTrim} />
            </>
          )}
          {scarf && (
            <>
              <mesh geometry={geo.scarfRing} material={paper("#f3e6d2", { folded: true, thin: true })} castShadow />
              <Box size={[0.07, 0.2, 0.014]} at={[0.05, 0.4, 0.108]} rot={[0.08, 0, -0.06]} mat={paper("#f3e6d2", { folded: true })} />
            </>
          )}

          {armSide("left")}
          {armSide("right")}

          {/* neck and head; the head turns around the top of the neck */}
          <mesh geometry={NECK} position={[0, 0.5, -0.004]} material={skin} castShadow />
          <group position={[0, 0.568, -0.008]} ref={headRef}>
            <group position={[0, -0.022, 0.006]} scale={HEAD_SCALE}>
              <mesh geometry={geo.head} material={skin} castShadow />

              {/* ears */}
              {([[spots.earR, 1], [spots.earL, -1]] as const).map(([spot, sgn]) => (
                <group key={sgn} position={spot.p} quaternion={spot.q}>
                  <mesh geometry={geo.ear} position={[0, 0, -0.002]} rotation={[0, 0, -sgn * 0.12]} material={skinThin} />
                  <mesh geometry={geo.earIn} position={[0, -0.001, 0.0022]} material={paper(mixHex(look.skin, "#7a3b2a", 0.22), { thin: true, smooth: true })} />
                </group>
              ))}

              {/* face */}
              {eye(1, 0)}
              {eye(-1, 1)}
              {([[spots.browR, 1], [spots.browL, -1]] as const).map(([spot, sgn], i) => (
                <group key={sgn} position={spot.p} quaternion={spot.q} scale={[sgn, 1, 1]}>
                  <group ref={(g) => void (browRefs.current[i] = g)}>
                    <mesh geometry={geo.brow} material={paper(mixHex(look.hair, "#000000", 0.15), { thin: true, grain: 0.3 })} />
                  </group>
                </group>
              ))}
              {/* nose: a folded ridge, a soft tip and two small wings */}
              <group position={spots.nose.p} quaternion={spots.nose.q}>
                <mesh geometry={NOSE} material={paper(look.skin, { folded: true, thin: true, smooth: true })} />
                <mesh geometry={geo.noseBall} position={[0, 0.0052, 0.0064]} scale={[0.0056, 0.0044, 0.005]} material={skin} />
                <mesh geometry={geo.noseBall} position={[0.0068, 0.0034, 0.0012]} scale={[0.0038, 0.0032, 0.0034]} material={skin} />
                <mesh geometry={geo.noseBall} position={[-0.0068, 0.0034, 0.0012]} scale={[0.0038, 0.0032, 0.0034]} material={skin} />
              </group>
              <group position={spots.mouth.p} quaternion={spots.mouth.q}>
                {geo.lips.map((l, i) => (
                  <group key={i} ref={(g) => void (lipRefs.current[i] = g)} visible={i === 2}>
                    <mesh geometry={l.lower} position={[0, 0, 0]} material={lipLower} />
                    <mesh geometry={l.upper} position={[0, 0, 0.0006]} material={lipUpper} />
                  </group>
                ))}
              </group>
              <mesh geometry={geo.cheek} position={spots.cheekR.p} quaternion={spots.cheekR.q} material={blush} />
              <mesh geometry={geo.cheek} position={spots.cheekL.p} quaternion={spots.cheekL.q} material={blush} />

              {/* hair: three cut-paper layers, loose locks, and a bun */}
              <mesh geometry={geo.base} material={hairBase} castShadow />
              <mesh geometry={geo.fringe} material={hairMid} castShadow />
              <mesh geometry={geo.fringeSide} material={hairMid} castShadow />
              <mesh geometry={geo.strandA} material={hairHi} castShadow />
              <mesh geometry={geo.strandB} material={hairHi} castShadow />
              <mesh geometry={geo.lockL} material={hairHi} castShadow />
              <mesh geometry={geo.lockR} material={hairMid} castShadow />
              <mesh geometry={BUN} position={[0, 0.224, -0.062]} scale={[1, 0.92, 1]} material={paper(look.hair, { folded: true, grain: 0.9 })} castShadow />
              <mesh position={[0, 0.204, -0.05]} rotation={[1.0, 0, 0]} material={paper(look.top, { folded: true })}>
                <torusGeometry args={[0.03, 0.0045, 5, 14]} />
              </mesh>

              {/* headset: band over the hair, two ear cups, microphone arm */}
              {look.headset && (
                <group position={[0, 0.106, -0.004]}>
                  <mesh scale={[1, 1.6, 1]} material={plastic} castShadow>
                    <torusGeometry args={[0.0815, 0.0038, 6, 28, Math.PI]} />
                  </mesh>
                  {[-1, 1].map((sgn) => (
                    <group key={sgn} position={[sgn * 0.08, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
                      <mesh material={plastic} castShadow>
                        <cylinderGeometry args={[0.021, 0.021, 0.014, 14]} />
                      </mesh>
                      <mesh position={[0, -sgn * 0.008, 0]} material={paper(look.top)}>
                        <cylinderGeometry args={[0.012, 0.012, 0.004, 12]} />
                      </mesh>
                    </group>
                  ))}
                  <Strip from={[-0.081, -0.012, 0.008]} to={[-0.05, -0.05, 0.068]} w={0.0045} t={0.0045} mat={plastic} />
                  <mesh position={[-0.048, -0.052, 0.071]} material={plastic}>
                    <sphereGeometry args={[0.0075, 10, 8]} />
                  </mesh>
                </group>
              )}
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}

/** Maya, the receptionist: warm brown skin, dark hair in a bun, a headset, a terracotta wrap top. */
export const MAYA_LOOK: PersonLook = {
  skin: "#d39c78",
  hair: "#2b1c15",
  iris: "#5b3a22",
  lips: "#b9645a",
  top: "#e07a5f",
  collar: "#f6ead6",
  sash: "#2f3a66",
  trousers: "#2f3558",
  jacket: "#3b4a7a",
  headset: true,
};
