"use client";

import { useMemo } from "react";
import * as THREE from "three";
import { Box, Cyl, Instances, Sway, type Item, type V3 } from "./bits";
import { INK, glow, loft, matte, paper, seeded } from "./paper";

const GREENS = [INK.fern, INK.matcha, INK.matchaDeep, "#6fa04e", "#2f6b3c"];

/** A long leaf that arches up and droops at the tip. Used for ferns, grasses and palm leaves. */
const BLADE = (() => {
  const seg = 5;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    const w = 0.13 * Math.sin(Math.PI * Math.min(0.98, t * 0.92 + 0.06)) ** 0.7;
    const y = Math.sin(t * Math.PI * 0.75) * 0.34 - t * t * 0.3;
    pos.push(-w, y, t, w, y, t);
    uv.push(0, t, 1, t);
    if (i < seg) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
})();

/** A small pointed leaf. */
const LEAF = (() => {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0.36, 0.08, 0.5, 0, 0, 1, -0.36, 0.08, 0.5], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0.5, 0, 1, 0.5, 0.5, 1, 0, 0.5], 2));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  g.computeVertexNormals();
  return g;
})();

const BLOB = new THREE.IcosahedronGeometry(1, 1);
const leafPaper = () => paper("#ffffff", { thin: true, folded: true });

/** A round plant pot. A tiny light on its front shows that the plant is "online". */
export function Pot({ d = 0.3, h = 0.26, color = "#b9805a", light = true }: { d?: number; h?: number; color?: string; light?: boolean }) {
  const geo = useMemo(
    () => loft([{ y: 0, rx: d * 0.36, rz: d * 0.36 }, { y: h * 0.75, rx: d * 0.5, rz: d * 0.5 }, { y: h, rx: d * 0.52, rz: d * 0.52 }], 10),
    [d, h],
  );
  return (
    <group>
      <mesh geometry={geo} material={paper(color)} castShadow receiveShadow />
      <Cyl d={d * 0.94} h={0.02} at={[0, h - 0.005, 0]} mat={matte("#4a3a2c")} cast={false} />
      {light && <Box size={[0.022, 0.022, 0.012]} at={[0, h * 0.5, d * 0.45]} mat={glow("#7fe6b0", "screen", 2.2)} cast={false} />}
    </group>
  );
}

/** A fern: fronds arching out of one point. */
export function Fern({ at, scale = 1, seed = 1, fronds = 11 }: { at: V3; scale?: number; seed?: number; fronds?: number }) {
  const items = useMemo(() => {
    const rnd = seeded(seed * 53);
    return Array.from({ length: fronds }, (_, i): Item => {
      const a = (i / fronds) * Math.PI * 2 + rnd() * 0.5;
      const len = 0.42 + rnd() * 0.3;
      return { p: [0, 0, 0], r: [-0.25 - rnd() * 0.7, a, 0], s: [0.8 + rnd() * 0.5, len * 1.6, len], color: GREENS[Math.floor(rnd() * GREENS.length)] };
    });
  }, [seed, fronds]);
  return (
    <Sway at={at} amp={0.035} speed={0.7} seed={seed}>
      <group scale={scale}>
        {/* small plants do not cast shadows: nobody misses them, and it keeps the office fast */}
        <Instances geometry={BLADE} material={leafPaper()} items={items} cast={scale >= 0.6} />
      </group>
    </Sway>
  );
}

/** A trailing vine hanging straight down from a point. */
export function Vine({ at, length = 0.9, seed = 1, leaf = 0.075 }: { at: V3; length?: number; seed?: number; leaf?: number }) {
  const items = useMemo(() => {
    const rnd = seeded(seed * 29);
    const n = Math.max(4, Math.round(length / 0.085));
    return Array.from({ length: n }, (_, i): Item => {
      const t = (i + 0.5) / n;
      const side = i % 2 === 0 ? 1 : -1;
      return {
        p: [Math.sin(t * 5 + seed) * 0.03, -t * length, Math.cos(t * 4 + seed) * 0.025],
        r: [0.9 + rnd() * 0.5, side * (1.2 + rnd() * 0.6) + rnd(), side * 0.5],
        s: leaf * (0.75 + rnd() * 0.6) * (1 - t * 0.25),
        color: GREENS[Math.floor(rnd() * GREENS.length)],
      };
    });
  }, [length, seed, leaf]);
  return (
    <Sway at={at} amp={0.05} speed={0.55} seed={seed}>
      <Cyl d={0.008} h={length} at={[0, -length / 2, 0]} mat={matte("#3f6a34")} low cast={false} />
      <Instances geometry={LEAF} material={leafPaper()} items={items} cast={false} />
    </Sway>
  );
}

/** A row of vines, for the top of a wall, a beam or a cable. */
export function VineRow({ from, to, count, seed = 1, min = 0.4, max = 1.1 }: { from: V3; to: V3; count: number; seed?: number; min?: number; max?: number }) {
  const rnd = useMemo(() => {
    const r = seeded(seed * 17);
    return Array.from({ length: count }, () => r());
  }, [seed, count]);
  return (
    <>
      {rnd.map((v, i) => {
        const t = count === 1 ? 0.5 : i / (count - 1);
        return <Vine key={i} at={[from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t]} length={min + (max - min) * v} seed={seed * 10 + i} />;
      })}
    </>
  );
}

/** A moss ball hanging from a cord, with a small fern on top and vines trailing below. */
export function Kokedama({ at, drop = 0.6, seed = 1 }: { at: V3; drop?: number; seed?: number }) {
  return (
    <group position={at}>
      <Cyl d={0.006} h={drop} at={[0, -drop / 2, 0]} mat={matte("#5a4634")} low cast={false} />
      <Sway at={[0, -drop, 0]} amp={0.04} speed={0.45} seed={seed}>
        <mesh geometry={BLOB} scale={0.13} position={[0, -0.12, 0]} material={paper(INK.moss, { folded: true })} castShadow />
        <Fern at={[0, -0.03, 0]} scale={0.42} seed={seed + 3} fronds={8} />
        <Vine at={[0.07, -0.2, 0.03]} length={0.5} seed={seed + 5} leaf={0.06} />
        <Vine at={[-0.06, -0.2, -0.04]} length={0.36} seed={seed + 6} leaf={0.06} />
      </Sway>
    </group>
  );
}

/** The reception bonsai. It grows a little with every finished job: `growth` runs from 0 to 1. */
export function Bonsai({ at, growth = 0.5 }: { at: V3; growth?: number }) {
  const g = Math.min(1, Math.max(0, growth));
  const bark = matte("#5b3f2e", { folded: true });
  const pads = useMemo(() => {
    const all: { p: V3; s: V3 }[] = [
      { p: [-0.05, 0.3, 0], s: [0.11, 0.045, 0.1] },
      { p: [0.11, 0.24, 0.02], s: [0.09, 0.04, 0.08] },
      { p: [0.02, 0.4, -0.01], s: [0.1, 0.045, 0.09] },
      { p: [-0.15, 0.22, 0.03], s: [0.08, 0.035, 0.07] },
      { p: [0.17, 0.35, -0.02], s: [0.085, 0.04, 0.075] },
      { p: [-0.02, 0.49, 0.01], s: [0.085, 0.04, 0.08] },
      { p: [0.08, 0.57, 0], s: [0.07, 0.035, 0.065] },
    ];
    return all.slice(0, 3 + Math.round(g * 4)).map((p, i): Item => ({ p: p.p, s: p.s, r: [0, i, 0] }));
  }, [g]);
  const size = 0.8 + g * 0.45;
  return (
    <group position={at}>
      <Box size={[0.34, 0.07, 0.2]} at={[0, 0.035, 0]} mat={paper(INK.indigoDeep)} />
      <Box size={[0.3, 0.01, 0.17]} at={[0, 0.072, 0]} mat={paper(INK.moss)} cast={false} />
      <Box size={[0.02, 0.02, 0.01]} at={[0.13, 0.035, 0.101]} mat={glow("#7fe6b0", "screen", 2.2)} cast={false} />
      <Sway at={[0, 0.07, 0]} amp={0.012} speed={0.5} seed={4}>
        <group scale={size}>
          <Cyl d={0.045} h={0.2} at={[-0.02, 0.1, 0]} rot={[0, 0, 0.3]} mat={bark} low />
          <Cyl d={0.034} h={0.2} at={[0.0, 0.27, 0]} rot={[0, 0, -0.35]} mat={bark} low />
          <Cyl d={0.024} h={0.2} at={[0.05, 0.43, 0]} rot={[0, 0, -0.2]} mat={bark} low />
          <Cyl d={0.02} h={0.16} at={[-0.1, 0.22, 0.01]} rot={[0, 0, 1.1]} mat={bark} low />
          <Cyl d={0.02} h={0.16} at={[0.1, 0.25, 0]} rot={[0, 0, -1.2]} mat={bark} low />
          <Instances geometry={BLOB} material={paper(INK.matchaDeep, { folded: true })} items={pads} />
        </group>
      </Sway>
    </group>
  );
}

/** A tall floor plant with broad leaves, in a pot. */
export function TallPlant({ at, height = 1.5, seed = 1, potColor }: { at: V3; height?: number; seed?: number; potColor?: string }) {
  const { stems, leaves } = useMemo(() => {
    const rnd = seeded(seed * 37);
    const stems = Array.from({ length: 5 }, (_, i) => ({ a: (i / 5) * Math.PI * 2 + rnd(), lean: 0.08 + rnd() * 0.22, h: height * (0.6 + rnd() * 0.4) }));
    const leaves: Item[] = stems.flatMap((s) =>
      [0.45, 0.65, 0.85, 1].map((t, k): Item => {
        const r = Math.sin(s.lean) * s.h * t;
        return {
          p: [Math.sin(s.a) * r, 0.3 + Math.cos(s.lean) * s.h * t, Math.cos(s.a) * r],
          r: [-0.5 - rnd() * 0.5, s.a + (k % 2 === 0 ? 0.9 : -0.9) + rnd() * 0.4, 0],
          s: [1.5 + rnd() * 0.5, 0.5, 0.36 + rnd() * 0.16],
          color: GREENS[Math.floor(rnd() * GREENS.length)],
        };
      }),
    );
    return { stems, leaves };
  }, [seed, height]);
  return (
    <group position={at}>
      <Pot d={0.46} h={0.36} color={potColor ?? "#c98e62"} />
      <Sway at={[0, 0, 0]} amp={0.02} speed={0.5} seed={seed}>
        {stems.map((s, i) => (
          <group key={i} position={[0, 0.3, 0]} rotation={[0, s.a, 0]}>
            <group rotation={[s.lean, 0, 0]}>
              <Cyl d={0.022} h={s.h} at={[0, s.h / 2, 0]} mat={matte("#4f7d3a")} low />
            </group>
          </group>
        ))}
        <Instances geometry={BLADE} material={leafPaper()} items={leaves} />
      </Sway>
    </group>
  );
}

/** Low grasses and ferns growing along a planter box. */
export function PlanterRow({ from, to, count, seed = 1, scale = 0.6 }: { from: V3; to: V3; count: number; seed?: number; scale?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => {
        const t = count === 1 ? 0.5 : i / (count - 1);
        return (
          <Fern
            key={i}
            at={[from[0] + (to[0] - from[0]) * t, from[1], from[2] + (to[2] - from[2]) * t]}
            scale={scale * (0.85 + ((i * 37) % 10) / 30)}
            seed={seed * 7 + i}
            fronds={9}
          />
        );
      })}
    </>
  );
}
