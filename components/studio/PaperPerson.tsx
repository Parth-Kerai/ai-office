"use client";

import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { memo, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { HairStyle, PersonLook } from "@/lib/studio/cast";
import { cheerStrength, cheersForOwnPart, type Motion, type Party } from "@/lib/studio/choreo";
import { mixHex } from "@/lib/studio/clock";
import type { Mood } from "@/lib/studio/live";
import { Box, Cyl, Instances, StaticBatch, type Item, type V3 } from "./bits";
import { useEnv } from "./env";
import { INK, cut, ellipseShape, loft, matte, paper, shell, smoothRings, surfaceNormal, surfacePoint, type Ring } from "./paper";

/**
 * A papercraft person: washi-paper skin, layered cut-paper hair and face, folded-paper clothes.
 * Natural adult proportions. All ten team members are this one figure with different looks, so the
 * style is the same everywhere. Parts that never move against each other are drawn as one piece.
 */

export type { Mood };

/** Height of the hips above the floor: on the chair, and standing. */
const SEAT_Y = 0.495;
const STAND_Y = 0.895;
/** One full walking cycle (two steps) covers this many metres. */
const STRIDE = 1.3;
const FRONT = Math.PI / 2;
const HEAD_SCALE = 1.07;
const HEAD_POWER = 2.25;
const TORSO_POWER = 2.3;

const cache = new Map<string, unknown>();
function once<T>(key: string, make: () => T): T {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key) as T;
}
/** 0 at a, 1 at b, smooth in between (a may be larger than b). */
const ss = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Angle from the front of the head: 0 at the nose, positive towards the viewer's right, in (-pi, pi]. */
const fromFront = (theta: number) => {
  let d = FRONT - theta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d <= -Math.PI) d += Math.PI * 2;
  return d;
};

// ---------- head and body shapes, for the two builds ----------

type Build = PersonLook["build"];

/** Head slices from the chin (y = 0) to the crown. Width about 14.5 cm, depth 18 cm, height 22.5 cm. */
const headRaw = (build: Build): Ring[] => {
  const j = build === "broad" ? 1 : 0; // a broader jaw and chin
  return [
    { y: 0.0, rx: 0.021 + 0.005 * j, rz: 0.018, cz: 0.038 },
    { y: 0.011, rx: 0.038 + 0.006 * j, rz: 0.037, cz: 0.026 },
    { y: 0.033, rx: 0.056 + 0.005 * j, rz: 0.057, cz: 0.012 },
    { y: 0.062, rx: 0.064 + 0.003 * j, rz: 0.071, cz: 0.004 },
    { y: 0.092, rx: 0.069 + 0.002 * j, rz: 0.08, cz: 0.0 },
    { y: 0.122, rx: 0.072 + 0.001 * j, rz: 0.085, cz: -0.002 },
    { y: 0.152, rx: 0.073 + 0.001 * j, rz: 0.088, cz: -0.004 },
    { y: 0.182, rx: 0.069, rz: 0.087, cz: -0.006 },
    { y: 0.205, rx: 0.056, rz: 0.074, cz: -0.008 },
    { y: 0.219, rx: 0.034, rz: 0.046, cz: -0.008 },
    { y: 0.225, rx: 0.006, rz: 0.008, cz: -0.008 },
  ];
};
const headRings = (build: Build) => once(`head:${build}`, () => smoothRings(headRaw(build), 2));
/** Like the head down to the cheeks, then straight down past the shoulders: the surface that long hair hangs on. */
const hangRings = (build: Build) =>
  once(`hang:${build}`, () =>
    smoothRings(
      [
        { y: -0.22, rx: 0.078, rz: 0.062, cz: -0.024 },
        { y: -0.1, rx: 0.073, rz: 0.068, cz: -0.018 },
        { y: -0.02, rx: 0.069, rz: 0.073, cz: -0.012 },
        { y: 0.04, rx: 0.069, rz: 0.077, cz: -0.006 },
        ...headRaw(build).filter((r) => r.y >= 0.092),
      ],
      2,
    ),
  );

const torsoRings = (build: Build) =>
  once(`torso:${build}`, () =>
    smoothRings(
      build === "broad"
        ? [
            { y: 0.0, rx: 0.16, rz: 0.105 }, { y: 0.1, rx: 0.15, rz: 0.1 }, { y: 0.2, rx: 0.142, rz: 0.096 }, { y: 0.32, rx: 0.156, rz: 0.1, cz: 0.002 },
            { y: 0.42, rx: 0.172, rz: 0.094 }, { y: 0.472, rx: 0.163, rz: 0.078 }, { y: 0.503, rx: 0.08, rz: 0.06 }, { y: 0.522, rx: 0.045, rz: 0.045 },
          ]
        : [
            { y: 0.0, rx: 0.15, rz: 0.1 }, { y: 0.1, rx: 0.132, rz: 0.09 }, { y: 0.2, rx: 0.118, rz: 0.082 }, { y: 0.32, rx: 0.136, rz: 0.097, cz: 0.006 },
            { y: 0.42, rx: 0.148, rz: 0.088 }, { y: 0.472, rx: 0.14, rz: 0.074 }, { y: 0.503, rx: 0.074, rz: 0.056 }, { y: 0.522, rx: 0.04, rz: 0.04 },
          ],
      1,
    ),
  );
const shoulderX = (build: Build) => (build === "broad" ? 0.178 : 0.156);

const UPPER_ARM = loft([{ y: -0.27, rx: 0.035, rz: 0.037 }, { y: -0.14, rx: 0.039, rz: 0.041 }, { y: -0.02, rx: 0.043, rz: 0.046 }, { y: 0.012, rx: 0.03, rz: 0.034 }], 9, 2.2);
const SLEEVE_LONG = loft([{ y: -0.215, rx: 0.043, rz: 0.034 }, { y: -0.19, rx: 0.041, rz: 0.033 }, { y: 0.005, rx: 0.036, rz: 0.038 }], 9, 2.2);
const FOREARM_SKIN = loft([{ y: -0.245, rx: 0.023, rz: 0.02 }, { y: -0.12, rx: 0.028, rz: 0.027 }, { y: 0.0, rx: 0.033, rz: 0.034 }], 10);
const HAND = loft([{ y: -0.088, rx: 0.024, rz: 0.007 }, { y: -0.05, rx: 0.036, rz: 0.012 }, { y: -0.012, rx: 0.031, rz: 0.015 }, { y: 0.008, rx: 0.025, rz: 0.02 }], 10, 2.6);
const THUMB = loft([{ y: -0.046, rx: 0.008, rz: 0.007 }, { y: 0, rx: 0.011, rz: 0.01 }], 6);
const NECK = loft([{ y: 0, rx: 0.031, rz: 0.034 }, { y: 0.085, rx: 0.027, rz: 0.03 }], 12, 2, "none");
const BLOB = new THREE.IcosahedronGeometry(1, 1);
const BALL = new THREE.SphereGeometry(1, 14, 10);

// ---------- cut-paper face pieces (2D outlines, in metres) ----------

const EYE_W = 0.0138;
const EYE_H = 0.0072;

function eyeShape(): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(-EYE_W, -EYE_H * 0.1);
  s.bezierCurveTo(-EYE_W * 0.55, EYE_H * 1.2, EYE_W * 0.4, EYE_H * 1.3, EYE_W, EYE_H * 0.3);
  s.bezierCurveTo(EYE_W * 0.45, -EYE_H * 0.95, -EYE_W * 0.5, -EYE_H * 0.9, -EYE_W, -EYE_H * 0.1);
  return s;
}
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
  const c = 0.0042 * smile;
  const dip = -0.0006 - 0.0016 * Math.max(0, smile);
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
const SMILES = [-0.6, 0.15, 0.35, 1];

/** A folded-paper nose ridge: two side planes meeting at a ridge, and a small plane underneath. */
const NOSE = (() => {
  const v = {
    bl: [-0.0042, 0.037, 0.0], br: [0.0042, 0.037, 0.0], bt: [0, 0.037, 0.0026],
    l: [-0.0098, 0.001, 0.0006], r: [0.0098, 0.001, 0.0006], tip: [0, 0.0045, 0.0122], under: [0, -0.0018, 0.003],
  };
  const tris = [v.bl, v.l, v.tip, v.bl, v.tip, v.bt, v.bt, v.tip, v.br, v.br, v.tip, v.r, v.l, v.under, v.tip, v.under, v.r, v.tip].flat();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((tris.length / 3) * 2).fill(0.5), 2));
  g.computeVertexNormals();
  return g;
})();

/** The small face pieces, shared by everyone. */
const facePieces = () =>
  once("face", () => {
    const disc = (r: number, t = 0.0008) => cut(ellipseShape(r, r), t, 18);
    return {
      eye: cut(eyeShape(), 0.0012, 14),
      lash: cut(lashShape(), 0.0012, 14),
      lid: cut(lidShape(), 0.001, 14),
      lidLine: cut(lashShape(), 0.0008, 14),
      brow: cut(browShape(), 0.0016, 10),
      lips: SMILES.map((s) => {
        const l = lipShapes(s);
        return { upper: cut(l.upper, 0.0012, 12), lower: cut(l.lower, 0.0016, 12) };
      }),
      iris: disc(0.0056, 0.0012),
      pupil: disc(0.0026, 0.0016),
      glint: disc(0.0013, 0.002),
      ear: cut(ellipseShape(0.0085, 0.0155), 0.004, 12),
      earIn: cut(ellipseShape(0.0045, 0.0095), 0.0008, 10),
      cheek: new THREE.CircleGeometry(0.015, 24),
      moustache: cut(
        (() => {
          const s = new THREE.Shape();
          s.moveTo(-0.0165, 0.0002);
          s.bezierCurveTo(-0.01, 0.0056, -0.003, 0.006, 0, 0.0046);
          s.bezierCurveTo(0.003, 0.006, 0.01, 0.0056, 0.0165, 0.0002);
          s.bezierCurveTo(0.01, 0.0024, 0.004, 0.0022, 0, 0.0014);
          s.bezierCurveTo(-0.004, 0.0022, -0.01, 0.0024, -0.0165, 0.0002);
          return s;
        })(),
        0.0018,
        10,
      ),
    };
  });

/** Where a face piece sits: on the skin at height y, x metres from the middle, lifted `lift` metres. */
function onFace(rings: Ring[], y: number, x: number, lift: number): { p: V3; q: THREE.Quaternion } {
  let lo = 0.02;
  let hi = Math.PI - 0.02;
  for (let i = 0; i < 26; i++) {
    const mid = (lo + hi) / 2;
    if (surfacePoint(rings, y, mid, 0, HEAD_POWER).x > x) lo = mid;
    else hi = mid;
  }
  const theta = (lo + hi) / 2;
  const n = surfaceNormal(rings, y, theta, HEAD_POWER);
  const p = surfacePoint(rings, y, theta, 0, HEAD_POWER).addScaledVector(n, lift);
  return { p: [p.x, p.y, p.z], q: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n) };
}

const faceSpots = (build: Build) =>
  once(`spots:${build}`, () => {
    const rings = headRings(build);
    return {
      eyeR: onFace(rings, 0.117, 0.0305, 0.0006), eyeL: onFace(rings, 0.117, -0.0305, 0.0006),
      browR: onFace(rings, 0.1345, 0.031, 0.001), browL: onFace(rings, 0.1345, -0.031, 0.001),
      nose: onFace(rings, 0.079, 0, -0.0004), mouth: onFace(rings, 0.0525, 0, 0.0005), lip: onFace(rings, 0.066, 0, 0.0012),
      cheekR: onFace(rings, 0.078, 0.039, 0.0009), cheekL: onFace(rings, 0.078, -0.039, 0.0009),
      earR: onFace(rings, 0.104, 0.0716, -0.001), earL: onFace(rings, 0.104, -0.0716, -0.001),
    };
  });

// ---------- hair: layered cut-paper sheets, one recipe per style ----------

interface HairPiece {
  geo: THREE.BufferGeometry;
  /** 0 = base colour, 1 = a little lighter, 2 = lightest, 3 = hat, 4 = hat brim. */
  tone: 0 | 1 | 2 | 3 | 4;
}

function hairFor(style: HairStyle, build: Build): HairPiece[] {
  return once(`hair:${style}:${build}`, () => {
    const HEAD = headRings(build);
    const HANG = hangRings(build);
    // a sheet from angle sA to sB (measured from the front), on the head or on the hanging surface
    const piece = (
      on: "head" | "hang", sA: number, sB: number, top: number | ((s: number) => number), edge: (s: number, a: number) => number,
      out: number, tone: HairPiece["tone"], cols = 24, rows = 9,
    ): HairPiece => ({
      tone,
      geo: shell(on === "head" ? HEAD : HANG, {
        power: HEAD_POWER, from: FRONT - sB, to: FRONT - sA, out, cols, rows,
        top: typeof top === "number" ? top : (th) => top(fromFront(th)),
        edge: (th) => { const s = fromFront(th); return edge(s, Math.abs(s)); },
      }),
    });
    const short = style === "crop" || style === "beanie" || style === "waves";
    const hairline = (_s: number, a: number) => {
      const forehead = (style === "ponytail" ? 0.192 : short ? 0.186 : 0.188) - 0.01 * ss(0.2, 0.8, a);
      const sideLow = short ? 0.108 : 0.098;
      const side = forehead - (forehead - sideLow) * ss(0.82, 1.22, a);
      const back = short ? 0.072 : 0.06;
      return side + (back - sideLow) * ss(1.5, 2.0, a) + 0.014 * ss(2.4, 3.1, a);
    };
    const full = Math.PI * 2;
    const out: HairPiece[] = [piece("head", 0, full, 0.2247, hairline, 0.003, 0, 64, 10)];

    if (style === "bun") {
      out.push(
        piece("head", -1.32, 0.74, 0.222, (s) => 0.186 - 0.012 * ss(0.74, 0.2, s) - 0.014 * ss(0.2, -0.45, s) - 0.01 * ss(-0.45, -0.85, s) - 0.062 * ss(-0.85, -1.32, s), 0.007, 1, 40),
        piece("head", 0.6, 1.34, 0.222, (s) => 0.185 - 0.006 * ss(0.6, 0.85, s) - 0.07 * ss(0.85, 1.34, s), 0.006, 1, 18),
        piece("head", -1.2, -0.1, 0.2215, (s) => 0.196 - 0.016 * ss(-0.1, -0.7, s) - 0.05 * ss(-0.8, -1.2, s), 0.0105, 2, 22),
        piece("head", 0.66, 1.1, 0.2215, (s) => 0.198 - 0.05 * ss(0.66, 1.1, s), 0.0095, 2, 10),
        piece("head", -1.3, -1.12, 0.15, () => 0.058, 0.009, 2, 5),
        piece("head", 1.14, 1.3, 0.15, () => 0.07, 0.009, 1, 5),
      );
    } else if (style === "sweep") {
      // the same swept fringe, parted on the other side, over shoulder-length waves
      out.push(
        piece("head", -0.74, 1.32, 0.222, (s) => 0.186 - 0.012 * ss(-0.74, -0.2, s) - 0.014 * ss(-0.2, 0.45, s) - 0.01 * ss(0.45, 0.85, s) - 0.062 * ss(0.85, 1.32, s), 0.007, 1, 40),
        piece("head", -1.34, -0.6, 0.222, (s) => 0.185 - 0.006 * ss(-0.6, -0.85, s) - 0.07 * ss(-0.85, -1.34, s), 0.006, 1, 18),
        piece("hang", 0.92, full - 0.92, 0.2247, (s) => -0.03 + 0.012 * Math.sin(s * 7), 0.009, 0, 52, 13),
        piece("hang", 0.96, 1.5, 0.2, (s) => 0.0 + 0.01 * Math.sin(s * 9), 0.0125, 2, 10, 12),
        piece("hang", -1.5, -0.96, 0.2, (s) => -0.01 + 0.01 * Math.sin(s * 9), 0.0125, 1, 10, 12),
      );
    } else if (style === "crop") {
      out.push(
        piece("head", -1.15, 1.15, 0.2247, (s) => 0.194 - 0.004 * Math.cos(s * 2), 0.009, 1, 30),
        piece("head", -0.5, 0.95, 0.2247, (s) => 0.202 - 0.006 * ss(0.95, -0.5, s), 0.0135, 2, 18),
      );
    } else if (style === "waves") {
      out.push(
        piece("head", -1.2, 1.2, 0.2247, (s) => 0.172 + 0.007 * Math.sin(s * 9), 0.011, 1, 40),
        piece("head", -0.45, 1.05, 0.2247, (s) => 0.187 + 0.006 * Math.sin(s * 11 + 1), 0.017, 2, 26),
      );
    } else if (style === "bob") {
      out.push(
        piece("head", -0.98, 0.98, 0.222, (s) => 0.154 + 0.003 * Math.cos(s * 5), 0.007, 1, 34),
        piece("hang", 0.82, full - 0.82, 0.2247, (s) => 0.032 + 0.006 * Math.sin(s * 3), 0.0085, 0, 52, 13),
        piece("hang", 0.86, 1.45, 0.21, () => 0.05, 0.012, 2, 9, 12),
        piece("hang", -1.45, -0.86, 0.21, () => 0.05, 0.012, 2, 9, 12),
      );
    } else if (style === "long") {
      out.push(
        piece("head", 0.1, 1.0, 0.222, (s) => 0.18 - 0.1 * ss(0.45, 1.0, s), 0.007, 1, 18),
        piece("head", -1.0, -0.1, 0.222, (s) => 0.18 - 0.1 * ss(-0.45, -1.0, s), 0.007, 1, 18),
        piece("hang", 0.8, full - 0.8, 0.2247, (s) => -0.18 + 0.01 * Math.sin(s * 4), 0.009, 0, 56, 15),
        piece("hang", 0.82, 1.2, 0.13, () => -0.2, 0.013, 2, 8, 12),
        piece("hang", -1.2, -0.82, 0.13, () => -0.2, 0.013, 2, 8, 12),
      );
    } else if (style === "ponytail") {
      out.push(piece("head", -0.95, 0.35, 0.222, (s) => 0.178 - 0.014 * ss(0.35, -0.95, s), 0.007, 1, 24));
    } else if (style === "beanie") {
      const brim = (_s: number, a: number) => 0.174 - 0.034 * ss(0.9, 2.2, a);
      out.push(
        piece("head", -0.7, 0.6, 0.18, () => 0.164, 0.006, 1, 14, 3),
        piece("head", 0, full, 0.2249, brim, 0.011, 3, 56, 9),
        piece("head", 0, full, (s) => brim(s, Math.abs(s)) + 0.026, (s, a) => brim(s, a) - 0.004, 0.0165, 4, 56, 2),
      );
    }
    return out;
  });
}

/** Curls: a crown of small paper tufts all over the scalp. */
const curlsFor = (build: Build) =>
  once(`curls:${build}`, () => {
    const HEAD = headRings(build);
    const items: Item[] = [];
    let seed = 5;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    // five rings of tufts from the ears up to the crown, evenly spaced, each a little different
    [0.118, 0.146, 0.174, 0.2, 0.218].forEach((ringY, row) => {
      const n = [13, 14, 13, 9, 4][row];
      for (let i = 0; i < n; i++) {
        const s = -Math.PI + ((i + (row % 2) * 0.5) / n) * Math.PI * 2 + (rnd() - 0.5) * 0.12;
        const y = ringY + (rnd() - 0.5) * 0.008;
        if (Math.abs(s) < 0.95 && y < 0.18) continue; // leave the face free
        const p = surfacePoint(HEAD, y, FRONT - s, 0.012 + rnd() * 0.006, HEAD_POWER);
        items.push({ p: [p.x, p.y, p.z], r: [rnd() * 3, rnd() * 3, 0], s: 0.022 + rnd() * 0.009 });
      }
    });
    return items;
  });

// ---------- poses ----------

/** Joint angles of the right arm (the left arm mirrors them): shoulder pitch, elbow bend, turn, roll, hand tilt. */
interface Arm { p: number; e: number; t: number; r: number; h: number }
type PoseName = "rest" | "type" | "cheer" | "chin" | "grab" | "sip" | "water";
/** Standing: arms loose at the sides, or both hands holding the job folder in front. */
const ARM_LOOSE: Arm = { p: 0, e: -0.32, t: 0, r: 0.1, h: 0.1 };
const ARM_CARRY: Arm = { p: -0.42, e: -1.72, t: -0.5, r: 0.28, h: 0.25 };
// Worked out so the hand lands where it should: on the keys, under the chin, at the lips, over the desk plant.
const ARM: Record<Build, Record<PoseName, Arm>> = {
  slim: {
    rest: { p: -0.36, e: -1.71, t: -0.39, r: 0.48, h: 0.46 }, type: { p: -0.36, e: -1.71, t: -0.39, r: 0.48, h: 0.5 },
    cheer: { p: -0.55, e: -2.32, t: 0.28, r: 0.25, h: 0.1 }, chin: { p: -0.89, e: -2.55, t: -0.92, r: 0.12, h: -0.35 },
    grab: { p: -0.28, e: -1.73, t: 0.6, r: 0.06, h: 0.3 }, sip: { p: -1.09, e: -2.4, t: -0.47, r: 0.24, h: 0.05 },
    water: { p: -1.03, e: -1.18, t: 1.06, r: 0.5, h: 0.2 },
  },
  broad: {
    rest: { p: -0.22, e: -1.76, t: -0.23, r: 0.06, h: 0.46 }, type: { p: -0.22, e: -1.76, t: -0.23, r: 0.06, h: 0.5 },
    cheer: { p: -0.55, e: -2.32, t: 0.28, r: 0.25, h: 0.1 }, chin: { p: -1.13, e: -2.51, t: -0.78, r: 0.38, h: -0.35 },
    grab: { p: -0.28, e: -1.73, t: 0.6, r: 0.06, h: 0.3 }, sip: { p: -1.15, e: -2.38, t: -0.3, r: 0.56, h: 0.05 },
    water: { p: -0.92, e: -1.24, t: 0.9, r: 0.59, h: 0.2 },
  },
};
/** The face while cheering: a wide smile, brows up, the head a little back. It relaxes into the calmer "done" face when the cheer is over. */
const FACE_CHEER = { headPitch: -0.06, headRoll: 0.05, smile: 1, brow: 0.5 };
const FACE: Record<Mood, { headPitch: number; headRoll: number; smile: number; brow: number }> = {
  idle: { headPitch: 0.03, headRoll: 0, smile: 0.35, brow: 0 },
  working: { headPitch: 0.17, headRoll: 0, smile: 0.15, brow: -0.1 },
  done: { headPitch: 0, headRoll: 0.02, smile: 0.7, brow: 0.2 },
  problem: { headPitch: 0.1, headRoll: -0.1, smile: -0.6, brow: -1 },
};
/** Where the cup and the little watering can stand on the desk, measured from the seat. */
const CUP_REST: V3 = [0.31, 0.742, 0.31];
const CAN_REST: V3 = [0.41, 0.742, 0.2];

/** A thin strip between two points (straps, the headset's microphone arm, glasses). */
function Strip({ from, to, w, t, mat }: { from: V3; to: V3; w: number; t: number; mat: THREE.Material }) {
  const { pos, quat, len } = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const dir = b.clone().sub(a);
    const len = dir.length();
    return { pos: a.add(b).multiplyScalar(0.5), quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()), len };
  }, [from, to]);
  return (
    <mesh position={pos} quaternion={quat} scale={[w, len, t]} material={mat}>
      <boxGeometry args={[1, 1, 1]} />
    </mesh>
  );
}

export interface PaperPersonProps {
  at: V3;
  look: PersonLook;
  mood: Mood;
  /** Goes up by one each time the person is clicked: they look up and smile. */
  attention: number;
  /** Preview: do one of the idle habits now instead of waiting for it. `n` goes up by one for each request. */
  act?: { kind: "sip" | "water"; n: number };
  /** While the person is away from the desk, `walk.m` says where they are. Read every frame; null means seated. */
  walk?: { m: Motion | null };
  /** The team's cheer for a finished job. Read every frame; when its count goes up, this person cheers. */
  party?: Party;
  /** They are writing an answer in the chat: they type, but stopping is no reason to cheer. */
  chatting?: boolean;
  onPick?: () => void;
}

export const PaperPerson = memo(function PaperPerson({ at, look, mood, attention, act, walk, party, chatting = false, onPick }: PaperPersonProps) {
  const { look: season, still } = useEnv();
  const warm = season.warmClothes;
  const longSleeves = warm >= 0.3;
  const jacket = warm >= 0.62;
  const scarf = warm >= 0.85;
  const build = look.build;
  const broad = build === "broad";
  const HEAD = headRings(build);
  const TORSO = torsoRings(build);
  const spots = faceSpots(build);
  const face = facePieces();
  const hair = hairFor(look.hairStyle, build);
  const sx = shoulderX(build);

  // ----- materials (shared between people wherever the colour is the same) -----
  const skin = paper(look.skin, { smooth: true });
  const skinThin = paper(look.skin, { thin: true, smooth: true });
  const hairTones = [
    paper(look.hair, { thin: true, grain: 0.9 }),
    paper(mixHex(look.hair, "#b08a62", 0.14), { thin: true, grain: 0.9 }),
    paper(mixHex(look.hair, "#c9a57a", 0.24), { thin: true, grain: 0.9 }),
    paper(look.hat ?? look.hair, { thin: true, folded: true }),
    paper(mixHex(look.hat ?? look.hair, "#ffffff", 0.18), { thin: true, folded: true }),
  ];
  const top = paper(look.top, { folded: true });
  const collar = paper(look.collar, { thin: true });
  const collarInner = paper(mixHex(look.top, "#ffffff", 0.45), { thin: true });
  const jacketMat = paper(look.jacket, { folded: true, thin: true });
  const jacketSolid = paper(look.jacket, { folded: true });
  const jacketTrim = paper(mixHex(look.jacket, "#ffffff", 0.28), { thin: true });
  const white = paper("#fbf7ef", { thin: true, smooth: true });
  const dark = paper("#1f1714", { thin: true, smooth: true });
  const iris = paper(look.iris, { thin: true, smooth: true });
  const lipLower = paper(broad ? mixHex(look.lips, look.skin, 0.35) : look.lips, { thin: true, smooth: true });
  const lipUpper = paper(mixHex(broad ? mixHex(look.lips, look.skin, 0.35) : look.lips, "#5a2420", 0.25), { thin: true, smooth: true });
  const browMat = paper(mixHex(look.hair, "#000000", look.hairStyle === "ponytail" ? 0.45 : 0.15), { thin: true, smooth: true });
  // a blush that suits the skin: a warmer shade of the same colour, never a pink patch
  const blush = once(`blush:${look.skin}`, () => new THREE.MeshStandardMaterial({ color: mixHex(look.skin, "#e0584e", 0.42), transparent: true, opacity: 0.3, roughness: 1, depthWrite: false }));
  const sparkle = once("sparkle", () => new THREE.MeshBasicMaterial({ color: "#ffffff" }));
  const plastic = matte("#2c2c33", { roughness: 0.5 });

  // ----- clothes that follow the body (made once per build) -----
  const body = once(`body:${build}`, () => {
    const onTorso = { power: TORSO_POWER };
    const vLine = (s: number) => 0.34 + 0.172 * Math.min(1, Math.abs(s) / 0.6);
    const wrapLine = (s: number) => 0.34 + 0.172 * (s / 0.6);
    const sashRing = (y: number) => {
      const r = TORSO.reduce((best, ring) => (Math.abs(ring.y - y) < Math.abs(best.y - y) ? ring : best), TORSO[0]);
      return { y, rx: r.rx + 0.009, rz: r.rz + 0.008, cz: r.cz };
    };
    return {
      head: loft(HEAD, 26, HEAD_POWER),
      torso: loft(TORSO, 14, TORSO_POWER),
      sash: loft([sashRing(0.145), sashRing(0.19), sashRing(0.235)], 14, TORSO_POWER, "none"),
      scarf: loft([{ y: 0.47, rx: 0.07, rz: 0.066 }, { y: 0.5, rx: 0.08, rz: 0.072 }, { y: 0.535, rx: 0.068, rz: 0.062 }, { y: 0.555, rx: 0.048, rz: 0.046 }], 10, 2.2, "none"),
      neckSkin: shell(TORSO, { ...onTorso, from: FRONT - 0.6, to: FRONT + 0.6, top: 0.517, edge: (th) => vLine(fromFront(th)), out: 0.0025, cols: 18, rows: 5 }),
      collarIn: shell(TORSO, { ...onTorso, from: FRONT - 0.62, to: FRONT + 0.62, top: (th) => Math.min(0.517, vLine(fromFront(th)) + 0.013), edge: (th) => vLine(fromFront(th)) - 0.004, out: 0.0045, cols: 20, rows: 2 }),
      collarR: shell(TORSO, { ...onTorso, from: FRONT - 0.66, to: FRONT + 0.16, top: (th) => wrapLine(fromFront(th)) - 0.001, edge: (th) => wrapLine(fromFront(th)) - 0.03, out: 0.0078, cols: 16, rows: 2 }),
      collarL: shell(TORSO, { ...onTorso, from: FRONT - 0.02, to: FRONT + 0.66, top: (th) => wrapLine(-fromFront(th)) - 0.001, edge: (th) => wrapLine(-fromFront(th)) - 0.03, out: 0.006, cols: 14, rows: 2 }),
      jacket: shell(TORSO, { ...onTorso, from: FRONT + 0.48, to: FRONT + Math.PI * 2 - 0.48, top: 0.494, edge: () => -0.02, out: 0.012, cols: 26, rows: 7 }),
      jacketEdgeL: shell(TORSO, { ...onTorso, from: FRONT + 0.44, to: FRONT + 0.62, top: 0.496, edge: () => -0.02, out: 0.0145, cols: 3, rows: 7 }),
      jacketEdgeR: shell(TORSO, { ...onTorso, from: FRONT - 0.62, to: FRONT - 0.44, top: 0.496, edge: () => -0.02, out: 0.0145, cols: 3, rows: 7 }),
      beard: shell(HEAD, {
        power: HEAD_POWER, from: FRONT - 1.3, to: FRONT + 1.3, out: 0.0032, cols: 30, rows: 4,
        top: (th) => 0.04 + 0.062 * ss(0.4, 1.25, Math.abs(fromFront(th))),
        edge: (th) => 0.001 + 0.02 * ss(0.55, 1.3, Math.abs(fromFront(th))),
      }),
      tail: loft([{ y: -0.07, rx: 0.012, rz: 0.01, cz: -0.132 }, { y: 0.0, rx: 0.026, rz: 0.02, cz: -0.126 }, { y: 0.09, rx: 0.03, rz: 0.022, cz: -0.112 }, { y: 0.165, rx: 0.02, rz: 0.018, cz: -0.094 }], 8),
    };
  });

  // ----- moving parts -----
  const rootRef = useRef<THREE.Group>(null);
  const deskRef = useRef<THREE.Group>(null);
  const hipsRef = useRef<THREE.Group>(null);
  const legRefs = useRef<Record<string, THREE.Group | null>>({});
  const torsoRef = useRef<THREE.Group>(null);
  const headRef = useRef<THREE.Group>(null);
  const detailRef = useRef<THREE.Group>(null);
  const cupRef = useRef<THREE.Group>(null);
  const canRef = useRef<THREE.Group>(null);
  const lidRefs = useRef<(THREE.Group | null)[]>([]);
  const irisRefs = useRef<(THREE.Group | null)[]>([]);
  const browRefs = useRef<(THREE.Group | null)[]>([]);
  const lipRefs = useRef<(THREE.Group | null)[]>([]);
  const arm = useRef<Record<string, THREE.Group | null>>({});
  const seedN = look.top.charCodeAt(1) + look.hair.charCodeAt(2);
  const state = useRef({
    L: { ...ARM[build].rest }, R: { ...ARM[build].rest }, smile: 0.35, brow: 0, pitch: 0.03, yaw: 0, roll: 0,
    blinkAt: 1.5 + (seedN % 30) / 10, blink: 0, lookUntil: 0, glanceAt: 4 + (seedN % 50) / 10, glance: 0, cheerSince: -100, partyN: party?.n ?? 0, wasChatting: false, lastMood: mood as Mood, t: (seedN % 70) / 10,
    act: null as null | { kind: "sip" | "water"; since: number }, nextSip: 9 + (seedN % 23), nextWater: 30 + (seedN % 47),
    stand: 0, heading: 0, stride: 0, lastX: at[0], lastZ: at[2], wasNear: true,
  });
  useEffect(() => {
    if (attention > 0) state.current.lookUntil = state.current.t + 3.2;
  }, [attention]);
  useEffect(() => {
    if (!act) return;
    if (act.kind === "sip") state.current.nextSip = state.current.t + 0.4;
    else state.current.nextWater = state.current.t + 0.4;
    if (act.kind === "water") state.current.nextSip = Math.max(state.current.nextSip, state.current.t + 12);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [act?.kind, act?.n]);
  const tmp = useMemo(() => ({ v: new THREE.Vector3(), w: new THREE.Vector3(), m: new THREE.Matrix4() }), []);

  useFrame(({ camera }, dtRaw) => {
    const s = state.current;
    const root = rootRef.current;
    if (!root) return;
    const dt = Math.min(dtRaw, 0.05);
    s.t += dt;
    const t = s.t;

    // ----- where the person is: on the chair, or somewhere on the way to fetch the job -----
    const mv = walk?.m ?? null;
    const px = mv ? mv.pos[0] : at[0];
    const py = mv ? mv.pos[1] : at[1];
    const pz = mv ? mv.pos[2] : at[2];
    const standTo = mv ? mv.stand : 0;
    s.stand += (standTo - s.stand) * (1 - Math.exp(-dt * 14));
    const up = s.stand;
    // turn towards the way of travel by the shorter side
    let turn = (mv ? mv.heading : 0) - s.heading;
    while (turn > Math.PI) turn -= Math.PI * 2;
    while (turn < -Math.PI) turn += Math.PI * 2;
    s.heading += turn * (1 - Math.exp(-dt * 9));
    const speed = Math.hypot(px - s.lastX, pz - s.lastZ) / Math.max(dt, 0.001);
    s.lastX = px;
    s.lastZ = pz;
    s.stride += ((speed > 0.3 ? 1 : 0) - s.stride) * (1 - Math.exp(-dt * 8));
    const cycle = mv ? (mv.walked / STRIDE) * Math.PI * 2 : 0;
    root.position.set(px, py, pz);
    root.rotation.y = s.heading;
    if (hipsRef.current) hipsRef.current.position.y = SEAT_Y + (STAND_Y - SEAT_Y) * up + Math.abs(Math.cos(cycle)) * 0.022 * s.stride * up;
    for (const [side, sign] of [["L", 1], ["R", -1]] as const) {
      // seated: thigh forward, shin down. Walking: the thigh swings, the knee bends as the leg comes forward.
      const swing = Math.sin(cycle) * sign;
      const lift = Math.max(0, Math.cos(cycle) * sign);
      const hip = legRefs.current[`${side}h`];
      const knee = legRefs.current[`${side}k`];
      if (hip) hip.rotation.x = -Math.PI / 2 * (1 - up) + -0.5 * swing * s.stride * up;
      if (knee) knee.rotation.x = (Math.PI / 2) * (1 - up) + (0.1 + 0.85 * lift ** 1.4) * s.stride * up;
    }
    const away = up > 0.5;

    // Far away (the whole-floor view), the small face pieces are not drawn and little is animated.
    const dist = camera.position.distanceTo(tmp.v.set(px, py + 1.1, pz));
    const near = dist < 17;
    if (detailRef.current) detailRef.current.visible = near;
    if (near !== s.wasNear) {
      // Far away, arms and legs stop casting shadows (body and head still do): nobody can tell, and it is much less work.
      s.wasNear = near;
      for (const limb of [arm.current.Ls, arm.current.Rs, legRefs.current.Lh, legRefs.current.Rh]) {
        limb?.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = near;
        });
      }
    }
    if (s.lastMood !== mood) {
      s.lastMood = mood;
      s.act = null;
      // Their own part is done: one short cheer. When the whole job has just finished, the cheer waits for the folder.
      s.cheerSince = cheersForOwnPart(mood, party, s.wasChatting) ? t : -100;
    }
    s.wasChatting = chatting;
    // The finished job's folder has been collected: everyone who is not busy cheers, once.
    if (party && party.n !== s.partyN) {
      s.partyN = party.n;
      if (mood !== "working" && mood !== "problem") {
        s.cheerSince = t;
        s.act = null; // the tea can wait
      }
    }
    const looking = t < s.lookUntil;
    const k = 1 - Math.exp(-dt * (still ? 60 : 6));
    const P = ARM[build];

    // ----- what each arm is doing -----
    let right: Arm = mood === "working" ? P.type : mood === "problem" ? P.chin : P.rest;
    let left: Arm = mood === "working" ? P.type : P.rest;
    const cheer = still || away ? 0 : cheerStrength(t - s.cheerSince);
    if (cheer > 0) right = left = P.cheer;
    let hold = 0; // 0 = the cup / can stands on the desk, 1 = it is in the hand
    let tilt = 0;
    if (away) s.act = null;
    if (mood === "idle" && near && !still && !s.act && !mv && cheer === 0) {
      if (t > s.nextSip) s.act = { kind: "sip", since: t };
      else if (t > s.nextWater) s.act = { kind: "water", since: t };
    }
    if (s.act) {
      const u = t - s.act.since;
      const sip = s.act.kind === "sip";
      const [reach, lift, stay, back, end] = sip ? [1.0, 2.2, 3.3, 4.4, 5.3] : [1.0, 2.2, 4.4, 5.6, 6.6];
      if (u < reach) { right = P.grab; hold = ss(0.55, reach, u); }
      else if (u < stay) { right = sip ? P.sip : P.water; hold = 1; tilt = ss(lift - 0.2, lift + 0.3, u) * (1 - ss(stay - 0.4, stay, u)); }
      else if (u < back) { right = P.grab; hold = 1; }
      else if (u < end) { right = P.rest; hold = 1 - ss(back, back + 0.5, u); }
      else {
        if (sip) s.nextSip = t + 16 + Math.random() * 18;
        else s.nextWater = t + 55 + Math.random() * 50;
        s.nextSip = Math.max(s.nextSip, t + 8);
        s.act = null;
      }
    }
    if (away) right = left = mv?.carrying ? ARM_CARRY : ARM_LOOSE;
    for (const key of ["p", "e", "t", "r", "h"] as const) {
      s.R[key] += (right[key] - s.R[key]) * k;
      s.L[key] += (left[key] - s.L[key]) * k;
    }
    // loose arms swing against the legs
    const armSwing = away && !mv?.carrying ? Math.sin(cycle) * 0.42 * s.stride : 0;

    // ----- body -----
    const breath = still ? 0 : Math.sin(t * 1.25);
    if (torsoRef.current) {
      torsoRef.current.scale.set(1 + breath * 0.004, 1 + breath * 0.007, 1 + breath * 0.012);
      torsoRef.current.rotation.x = away ? 0.05 * s.stride : 0.03 + (mood === "working" ? 0.035 : 0);
    }
    const typing = mood === "working" && !still && !away;
    const bounce = cheer * Math.abs(Math.sin(t * 9)) * 0.22;
    for (const [side, sign, a] of [["L", -1, s.L], ["R", 1, s.R]] as const) {
      const sh = arm.current[`${side}s`];
      const el = arm.current[`${side}e`];
      const ha = arm.current[`${side}h`];
      if (sh) sh.rotation.set(a.p - bounce + armSwing * sign, sign * a.t, sign * (a.r + breath * 0.004));
      if (el) el.rotation.x = a.e - bounce * 0.6;
      const pour = side === "R" && s.act?.kind === "water" ? tilt * 0.9 : 0;
      if (ha) ha.rotation.set(a.h + (typing ? Math.max(0, Math.sin(t * (sign > 0 ? 13 : 11) + sign)) * 0.2 : 0), 0, -sign * 0.1 - pour);
    }

    // ----- the cup and the watering can: on the desk, or carried by the right hand -----
    const hand = arm.current.Rh;
    if (hand) {
      const desk = deskRef.current ?? root;
      hand.updateWorldMatrix(true, false);
      desk.updateWorldMatrix(true, false);
      tmp.w.set(0.0, -0.085, 0.03).applyMatrix4(hand.matrixWorld);
      desk.worldToLocal(tmp.w);
      const carry = (obj: THREE.Group | null, rest: V3, held: boolean, lean: V3, grip: V3 = [0, 0, 0]) => {
        if (!obj) return;
        obj.visible = near;
        const h = held ? hold : 0;
        obj.position.set(rest[0] + (tmp.w.x + grip[0] - rest[0]) * h, rest[1] + (tmp.w.y + grip[1] - rest[1]) * h, rest[2] + (tmp.w.z + grip[2] - rest[2]) * h);
        obj.rotation.set(lean[0] * (held ? tilt : 0), 0, lean[2] * (held ? tilt : 0));
      };
      carry(cupRef.current, CUP_REST, s.act?.kind === "sip", [-0.75, 0, 0]);
      carry(canRef.current, CAN_REST, s.act?.kind === "water", [0, 0, -0.7], [0.05, -0.05, 0]); // held by its handle
    }

    // ----- head and face -----
    const target = cheer > 0 ? FACE_CHEER : FACE[mood];
    const sipping = s.act?.kind === "sip" && tilt > 0.2;
    s.smile += ((looking ? Math.max(0.9, target.smile) : target.smile) - s.smile) * k;
    s.brow += ((looking ? 0.6 : target.brow) - s.brow) * k;
    const head = headRef.current;
    if (head && head.parent) {
      // the direction of the visitor, seen from the neck
      tmp.m.copy(head.parent.matrixWorld).invert();
      tmp.v.copy(camera.position).applyMatrix4(tmp.m);
      const camYaw = THREE.MathUtils.clamp(Math.atan2(tmp.v.x, tmp.v.z), -0.6, 0.6);
      const camPitch = THREE.MathUtils.clamp(-Math.atan2(tmp.v.y - 0.1, Math.hypot(tmp.v.x, tmp.v.z)), -0.4, 0.3);
      let yaw = camYaw * 0.3; // always turned a little towards the visitor, so the face can be seen
      let pitch = target.headPitch + camPitch * 0.25;
      if (away && !looking) { yaw = 0; pitch = 0.02; } // walking: eyes on the way
      else if (looking) { yaw = camYaw; pitch = camPitch; }
      else if (sipping) { yaw = 0; pitch = -0.14; }
      else if (s.act?.kind === "water") { yaw = 0.45; pitch = 0.2; } // she watches the plant
      else if (!still && near) {
        if (t > s.glanceAt) {
          s.glance = (Math.random() - 0.5) * 0.4;
          s.glanceAt = t + 4 + Math.random() * 5;
        }
        yaw += s.glance + Math.sin(t * 0.4) * 0.03;
        pitch += Math.sin(t * 0.55) * 0.015 + (typing ? Math.sin(t * 2.1) * 0.012 : 0);
      }
      s.yaw += (yaw - s.yaw) * k;
      s.pitch += (pitch - s.pitch) * k;
      s.roll += ((looking ? 0.05 : target.headRoll) - s.roll) * k;
      head.rotation.set(s.pitch, s.yaw, s.roll);
    }
    if (!near) return;

    if (!still && t > s.blinkAt) {
      s.blink = 1;
      s.blinkAt = t + 2.6 + Math.random() * 3.4;
    }
    s.blink = Math.max(0, s.blink - dt / 0.16);
    const closed = Math.max(Math.sin(Math.min(1, s.blink) * Math.PI), sipping ? 0.8 : 0);
    const squint = Math.max(0, s.smile - 0.6) * 0.45;
    for (const lid of lidRefs.current) {
      if (!lid) continue;
      const down = Math.max(closed, squint);
      lid.visible = down > 0.04;
      lid.scale.y = Math.max(0.04, down);
    }
    const eyeX = THREE.MathUtils.clamp(s.yaw * 0.004, -0.0018, 0.0018);
    for (const g of irisRefs.current) if (g) g.position.x = eyeX;
    browRefs.current.forEach((b, i) => {
      if (!b) return;
      const sign = i === 0 ? 1 : -1;
      b.position.y = s.brow > 0 ? s.brow * 0.0022 : 0;
      b.rotation.z = s.brow < 0 ? sign * s.brow * 0.26 : 0;
    });
    let best = 0;
    SMILES.forEach((v, i) => {
      if (Math.abs(v - s.smile) < Math.abs(SMILES[best] - s.smile)) best = i;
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

  /** The parts of an eye that never move: the white and the lash line. */
  const eyeStill = (side: 1 | -1) => {
    const spot = side === 1 ? spots.eyeR : spots.eyeL;
    return (
      <group position={spot.p} quaternion={spot.q}>
        <group scale={[side, 1, 1]}>
          <mesh geometry={face.eye} material={white} />
          <mesh geometry={face.lash} position={[0, 0, 0.0044]} scale={[1, broad ? 0.8 : 1, 1]} material={dark} />
        </group>
      </group>
    );
  };
  /** The parts that move: the iris follows the gaze, the lid comes down to blink. */
  const eyeLive = (side: 1 | -1, i: number) => {
    const spot = side === 1 ? spots.eyeR : spots.eyeL;
    return (
      <group position={spot.p} quaternion={spot.q}>
        <group ref={(g) => void (irisRefs.current[i] = g)}>
          <mesh geometry={face.iris} position={[0, 0.0004, 0.0014]} material={iris} />
          <mesh geometry={face.pupil} position={[0, 0.0004, 0.0018]} material={dark} />
          <mesh geometry={face.glint} position={[0.0019, 0.0022, 0.0022]} material={sparkle} />
        </group>
        <group position={[0, EYE_H * 1.25, 0.0034]} ref={(g) => void (lidRefs.current[i] = g)} scale={[side, 0.04, 1]} visible={false}>
          <group position={[0, -EYE_H * 1.25, 0]}>
            <mesh geometry={face.lid} material={skinThin} />
            <mesh geometry={face.lidLine} position={[0, -EYE_H * 1.45, 0.0008]} scale={[1, -0.7, 1]} material={dark} />
          </group>
        </group>
      </group>
    );
  };

  const armSide = (side: "L" | "R") => {
    const sign = side === "L" ? -1 : 1;
    const k: V3 = broad ? [1.14, 1, 1.14] : [1, 1, 1];
    return (
      <group
        position={[sign * sx, 0.452, 0.004]}
        ref={(g) => {
          if (g) g.rotation.order = "ZXY";
          arm.current[`${side}s`] = g;
        }}
      >
        <StaticBatch version={`${jacket}`}>
          <mesh geometry={UPPER_ARM} scale={k} material={top} castShadow />
          {jacket && <mesh geometry={UPPER_ARM} scale={[k[0] * 1.13, 1.03, k[2] * 1.13]} material={jacketSolid} castShadow />}
        </StaticBatch>
        <group position={[0, -0.27, 0]} ref={(g) => void (arm.current[`${side}e`] = g)}>
          <StaticBatch version={`${jacket}:${longSleeves}`}>
            <mesh geometry={FOREARM_SKIN} scale={k} material={skin} castShadow />
            {longSleeves && <mesh geometry={SLEEVE_LONG} scale={k} material={top} castShadow />}
            {jacket && <mesh geometry={SLEEVE_LONG} scale={[k[0] * 1.15, 0.82, k[2] * 1.18]} material={jacketSolid} castShadow />}
          </StaticBatch>
          <group position={[0, -0.245, 0]} ref={(g) => void (arm.current[`${side}h`] = g)}>
            <StaticBatch>
              <mesh geometry={HAND} scale={k} material={skin} castShadow />
              <mesh geometry={THUMB} position={[-sign * 0.03, -0.012, 0.004]} rotation={[0, 0, -sign * 0.55]} material={skin} />
            </StaticBatch>
          </group>
        </group>
      </group>
    );
  };

  const trousers = paper(look.trousers, { folded: true });
  const gold = matte(INK.gold, { roughness: 0.35 });
  const leg = (side: "L" | "R") => (
    <group position={[(side === "L" ? -1 : 1) * 0.088, 0.0625, 0]} rotation={[-Math.PI / 2, 0, 0]} ref={(g) => void (legRefs.current[`${side}h`] = g)}>
      <StaticBatch>
        <Box size={[0.135, 0.43, 0.125]} at={[0, -0.215, 0]} mat={trousers} />
      </StaticBatch>
      <group position={[0, -0.43, 0]} rotation={[Math.PI / 2, 0, 0]} ref={(g) => void (legRefs.current[`${side}k`] = g)}>
        <StaticBatch>
          <Box size={[0.11, 0.5, 0.115]} at={[0, -0.25, 0]} mat={trousers} />
          <Box size={[0.095, 0.055, 0.21]} at={[0, -0.515, 0.045]} mat={trousers} />
        </StaticBatch>
      </group>
    </group>
  );
  return (
    <>
    {/* the tea cup and the little watering can stay on the desk when the person walks away */}
    <group ref={deskRef} position={at}>
      <group ref={cupRef} position={CUP_REST}>
        <Cyl d={0.07} h={0.065} at={[0, 0.033, 0]} mat={paper("#f3efe6")} />
        <Cyl d={0.058} h={0.004} at={[0, 0.062, 0]} mat={matte("#9fb86a")} cast={false} />
      </group>
      <group ref={canRef} position={CAN_REST}>
        <Cyl d={0.07} h={0.08} at={[0, 0.04, 0]} mat={top} low />
        <Cyl d={0.016} h={0.09} at={[0.055, 0.06, 0]} rot={[0, 0, -0.9]} mat={top} low />
        <mesh position={[-0.045, 0.045, 0]} rotation={[0, 0, Math.PI - 0.2]} material={top}>
          <torusGeometry args={[0.028, 0.006, 5, 10, Math.PI]} />
        </mesh>
      </group>
    </group>

    <group ref={rootRef} position={at} onClick={pick} onPointerOver={hover(true)} onPointerOut={hover(false)}>
      <group ref={hipsRef} position={[0, SEAT_Y, 0]}>
        {leg("L")}
        {leg("R")}

        <group ref={torsoRef}>
          <StaticBatch version={`${jacket}:${scarf}`}>
            <mesh geometry={body.torso} material={top} castShadow receiveShadow />
            <mesh geometry={body.sash} material={paper(look.sash, { folded: true })} castShadow />
            <mesh geometry={body.neckSkin} material={skinThin} />
            <mesh geometry={body.collarIn} material={collarInner} />
            <mesh geometry={body.collarL} material={collar} />
            <mesh geometry={body.collarR} material={collar} />
            {jacket && (
              <>
                <mesh geometry={body.jacket} material={jacketMat} castShadow />
                <mesh geometry={body.jacketEdgeL} material={jacketTrim} />
                <mesh geometry={body.jacketEdgeR} material={jacketTrim} />
              </>
            )}
            {scarf && (
              <>
                <mesh geometry={body.scarf} material={paper("#f3e6d2", { folded: true, thin: true })} castShadow />
                <Box size={[0.07, 0.2, 0.014]} at={[0.05, 0.4, 0.108]} rot={[0.08, 0, -0.06]} mat={paper("#f3e6d2", { folded: true })} />
              </>
            )}
            {look.badge && (
              <>
                <Strip from={[0.055, 0.5, 0.045]} to={[0.012, 0.3, 0.112]} w={0.008} t={0.002} mat={matte("#1f2126")} />
                <Strip from={[-0.055, 0.5, 0.045]} to={[-0.012, 0.3, 0.112]} w={0.008} t={0.002} mat={matte("#1f2126")} />
                <Box size={[0.052, 0.07, 0.004]} at={[0, 0.262, 0.116]} rot={[-0.12, 0, 0]} mat={paper("#fbf7ef")} cast={false} />
                <Box size={[0.052, 0.016, 0.005]} at={[0, 0.287, 0.113]} rot={[-0.12, 0, 0]} mat={paper(INK.gold)} cast={false} />
              </>
            )}
            <mesh geometry={NECK} position={[0, 0.5, -0.004]} scale={broad ? [1.16, 1, 1.12] : [1, 1, 1]} material={skin} castShadow />
          </StaticBatch>

          {armSide("L")}
          {armSide("R")}

          {/* the head turns around the top of the neck */}
          <group position={[0, 0.568, -0.008]} ref={headRef}>
            <group position={[0, -0.022, 0.006]} scale={HEAD_SCALE}>
              <StaticBatch version={look.hairStyle}>
                <mesh geometry={body.head} material={skin} castShadow />
                {([[spots.earR, 1], [spots.earL, -1]] as const).map(([spot, sgn]) => (
                  <group key={sgn} position={spot.p} quaternion={spot.q}>
                    <mesh geometry={face.ear} position={[0, 0, -0.002]} rotation={[0, 0, -sgn * 0.12]} material={skinThin} />
                    <mesh geometry={face.earIn} position={[0, -0.001, 0.0022]} material={paper(mixHex(look.skin, "#7a3b2a", 0.22), { thin: true, smooth: true })} />
                    {look.earrings && <mesh geometry={BALL} position={[0, -0.02, 0.004]} scale={0.0045} material={gold} />}
                  </group>
                ))}
                {eyeStill(1)}
                {eyeStill(-1)}
                {/* nose: a folded ridge, a soft tip and two small wings */}
                <group position={spots.nose.p} quaternion={spots.nose.q}>
                  <mesh geometry={NOSE} material={paper(look.skin, { folded: true, thin: true, smooth: true })} />
                  <mesh geometry={BALL} position={[0, 0.0052, 0.0064]} scale={[0.0056, 0.0044, 0.005]} material={skin} />
                  <mesh geometry={BALL} position={[0.0068, 0.0034, 0.0012]} scale={[0.0038, 0.0032, 0.0034]} material={skin} />
                  <mesh geometry={BALL} position={[-0.0068, 0.0034, 0.0012]} scale={[0.0038, 0.0032, 0.0034]} material={skin} />
                </group>
                {!broad && <mesh geometry={face.cheek} position={spots.cheekR.p} quaternion={spots.cheekR.q} material={blush} />}
                {!broad && <mesh geometry={face.cheek} position={spots.cheekL.p} quaternion={spots.cheekL.q} material={blush} />}

                {hair.map((h, i) => (
                  <mesh key={i} geometry={h.geo} material={hairTones[h.tone]} castShadow={i === 0 || h.tone >= 3} />
                ))}
                {look.hairStyle === "bun" && (
                  <>
                    <mesh geometry={BLOB} position={[0, 0.224, -0.062]} scale={[0.043, 0.04, 0.043]} material={paper(look.hair, { folded: true, grain: 0.9 })} castShadow />
                    <mesh position={[0, 0.204, -0.05]} rotation={[1.0, 0, 0]} material={top}>
                      <torusGeometry args={[0.03, 0.0045, 5, 14]} />
                    </mesh>
                  </>
                )}
                {look.hairStyle === "ponytail" && (
                  <>
                    <mesh geometry={body.tail} material={paper(look.hair, { folded: true, grain: 0.9 })} castShadow />
                    <mesh position={[0, 0.168, -0.094]} rotation={[0.5, 0, 0]} material={top}>
                      <torusGeometry args={[0.02, 0.005, 5, 12]} />
                    </mesh>
                  </>
                )}
                {look.beard && (
                  <>
                    <mesh geometry={body.beard} material={hairTones[0]} />
                    <mesh geometry={face.moustache} position={spots.lip.p} quaternion={spots.lip.q} material={hairTones[0]} />
                  </>
                )}
                {look.pencil && (
                  <group position={[0.079, 0.125, 0.0]} rotation={[1.25, 0, 0.05]}>
                    <Cyl d={0.007} h={0.13} at={[0, 0, 0]} mat={paper(INK.gold)} low cast={false} />
                    <Cyl d={0.0072} h={0.014} at={[0, 0.07, 0]} mat={paper(INK.sakuraDeep)} low cast={false} />
                  </group>
                )}
                {look.glasses && (
                  <>
                    {([spots.eyeR, spots.eyeL] as const).map((spot, i) => (
                      <mesh key={i} position={[spot.p[0], spot.p[1], spot.p[2] + 0.008]} quaternion={spot.q} material={plastic}>
                        <torusGeometry args={[0.0172, 0.0013, 6, 26]} />
                      </mesh>
                    ))}
                    <Strip from={[spots.eyeR.p[0] - 0.016, spots.eyeR.p[1] + 0.003, spots.eyeR.p[2] + 0.011]} to={[spots.eyeL.p[0] + 0.016, spots.eyeL.p[1] + 0.003, spots.eyeL.p[2] + 0.011]} w={0.0022} t={0.0022} mat={plastic} />
                    <Strip from={[spots.eyeR.p[0] + 0.017, spots.eyeR.p[1] + 0.002, spots.eyeR.p[2] + 0.004]} to={[0.076, 0.118, 0.005]} w={0.0022} t={0.0022} mat={plastic} />
                    <Strip from={[spots.eyeL.p[0] - 0.017, spots.eyeL.p[1] + 0.002, spots.eyeL.p[2] + 0.004]} to={[-0.076, 0.118, 0.005]} w={0.0022} t={0.0022} mat={plastic} />
                  </>
                )}
                {look.headset && (
                  <group position={[0, 0.106, -0.004]}>
                    <mesh scale={[1, 1.6, 1]} material={plastic} castShadow>
                      <torusGeometry args={[0.0815, 0.0038, 6, 28, Math.PI]} />
                    </mesh>
                    {[-1, 1].map((sgn) => (
                      <group key={sgn} position={[sgn * 0.08, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
                        <mesh material={plastic}>
                          <cylinderGeometry args={[0.021, 0.021, 0.014, 14]} />
                        </mesh>
                        <mesh position={[0, -sgn * 0.008, 0]} material={paper(look.top)}>
                          <cylinderGeometry args={[0.012, 0.012, 0.004, 12]} />
                        </mesh>
                      </group>
                    ))}
                    <Strip from={[-0.081, -0.012, 0.008]} to={[-0.05, -0.05, 0.068]} w={0.0045} t={0.0045} mat={plastic} />
                    <mesh geometry={BALL} position={[-0.048, -0.052, 0.071]} scale={0.0075} material={plastic} />
                  </group>
                )}
              </StaticBatch>
              {look.hairStyle === "curls" && <Instances geometry={BLOB} material={paper(look.hair, { folded: true, grain: 0.9 })} items={curlsFor(build)} />}

              {/* the small moving pieces of the face; hidden when the person is far away */}
              <group ref={detailRef}>
                {eyeLive(1, 0)}
                {eyeLive(-1, 1)}
                {([[spots.browR, 1], [spots.browL, -1]] as const).map(([spot, sgn], i) => (
                  <group key={sgn} position={spot.p} quaternion={spot.q} scale={[sgn, broad ? 1.35 : 1, 1]}>
                    <group ref={(g) => void (browRefs.current[i] = g)}>
                      <mesh geometry={face.brow} material={browMat} />
                    </group>
                  </group>
                ))}
                <group position={spots.mouth.p} quaternion={spots.mouth.q} scale={broad ? [1, 0.82, 1] : [1, 1, 1]}>
                  {face.lips.map((l, i) => (
                    <group key={i} ref={(g) => void (lipRefs.current[i] = g)} visible={i === 2}>
                      <mesh geometry={l.lower} material={lipLower} />
                      <mesh geometry={l.upper} position={[0, 0, 0.0006]} material={lipUpper} />
                    </group>
                  ))}
                </group>
              </group>
            </group>
          </group>
        </group>
      </group>
    </group>
    </>
  );
});
