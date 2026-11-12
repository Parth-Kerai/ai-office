"use client";

import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { INK, seeded } from "./textures";

type Vec3 = [number, number, number];

/** Matte clay-like material. */
export function Clay({ color, emissive, glow = 0 }: { color: string; emissive?: string; glow?: number }) {
  return (
    <meshStandardMaterial
      color={color}
      roughness={0.92}
      metalness={0}
      emissive={emissive ?? "#000000"}
      emissiveIntensity={glow}
    />
  );
}

export interface Blob {
  p: Vec3;
  /** radius, or [x, y, z] scale */
  s: number | Vec3;
  color: string;
}

/** Many soft blobs (leaves, moss, petals) drawn in one draw call. */
export function Blobs({ items, castShadow = true }: { items: Blob[]; castShadow?: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const col = new THREE.Color();
    items.forEach((b, i) => {
      const s = typeof b.s === "number" ? ([b.s, b.s, b.s] as Vec3) : b.s;
      m.compose(new THREE.Vector3(...b.p), q, new THREE.Vector3(...s));
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, col.set(b.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [items]);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, items.length]} castShadow={castShadow} receiveShadow>
      <icosahedronGeometry args={[1, 1]} />
      <meshStandardMaterial roughness={0.95} flatShading />
    </instancedMesh>
  );
}

const GREENS = ["#5c8a4a", "#6fa055", "#4a7a3f", "#86b266", "#3f6b3a"];
const PINKS = [INK.sakura, INK.sakuraDeep, "#f8c5d2", "#f6b3c4"];

/** Bonsai in a shallow pot. `blossom` makes it a small cherry tree. */
export function Bonsai({
  position,
  scale = 1,
  blossom = false,
  pot = INK.indigo,
  seed = 1,
}: {
  position: Vec3;
  scale?: number;
  blossom?: boolean;
  pot?: string;
  seed?: number;
}) {
  const leaves = useMemo(() => {
    const rnd = seeded(seed * 97 + 3);
    const pal = blossom ? PINKS : GREENS;
    const centres: Vec3[] = [
      [-0.2, 0.62, 0],
      [0.22, 0.78, 0.04],
      [0.02, 0.95, -0.05],
      [0.36, 0.52, -0.02],
    ];
    const out: Blob[] = [];
    centres.forEach((c, ci) => {
      for (let i = 0; i < 4; i++) {
        out.push({
          p: [c[0] + (rnd() - 0.5) * 0.2, c[1] + (rnd() - 0.5) * 0.08, c[2] + (rnd() - 0.5) * 0.2],
          s: [0.13 + rnd() * 0.07, 0.07 + rnd() * 0.03, 0.13 + rnd() * 0.07],
          color: pal[(ci + i) % pal.length],
        });
      }
    });
    return out;
  }, [blossom, seed]);

  return (
    <group position={position} scale={scale}>
      <mesh position={[0, 0.09, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.3, 0.22, 0.18, 14]} />
        <Clay color={pot} />
      </mesh>
      <mesh position={[0, 0.185, 0]}>
        <cylinderGeometry args={[0.27, 0.27, 0.02, 14]} />
        <Clay color="#5b4a3a" />
      </mesh>
      {/* bent trunk */}
      <mesh position={[-0.05, 0.36, 0]} rotation={[0, 0, 0.35]} castShadow>
        <cylinderGeometry args={[0.035, 0.06, 0.4, 7]} />
        <Clay color="#6b4a33" />
      </mesh>
      <mesh position={[0.02, 0.66, 0]} rotation={[0, 0, -0.55]} castShadow>
        <cylinderGeometry args={[0.025, 0.035, 0.42, 7]} />
        <Clay color="#6b4a33" />
      </mesh>
      <mesh position={[0.24, 0.5, 0]} rotation={[0, 0, -1.2]} castShadow>
        <cylinderGeometry args={[0.018, 0.026, 0.3, 6]} />
        <Clay color="#6b4a33" />
      </mesh>
      <Blobs items={leaves} />
    </group>
  );
}

/** Cherry blossom branches in a ceramic vase. */
export function SakuraVase({
  position,
  scale = 1,
  vase = INK.paper,
  seed = 1,
}: {
  position: Vec3;
  scale?: number;
  vase?: string;
  seed?: number;
}) {
  const petals = useMemo(() => {
    const rnd = seeded(seed * 53 + 9);
    const tips: Vec3[] = [
      [-0.22, 0.95, 0],
      [0.18, 1.12, 0.05],
      [0.02, 0.82, -0.12],
    ];
    const out: Blob[] = [];
    tips.forEach((t) => {
      for (let i = 0; i < 6; i++) {
        const k = rnd();
        out.push({
          p: [t[0] * (0.45 + k * 0.6) + (rnd() - 0.5) * 0.12, 0.45 + (t[1] - 0.45) * (0.45 + k * 0.6), t[2] + (rnd() - 0.5) * 0.14],
          s: 0.045 + rnd() * 0.035,
          color: PINKS[Math.floor(rnd() * PINKS.length)],
        });
      }
    });
    return out;
  }, [seed]);

  return (
    <group position={position} scale={scale}>
      <mesh position={[0, 0.2, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.07, 0.13, 0.4, 14]} />
        <Clay color={vase} />
      </mesh>
      <mesh position={[0, 0.03, 0]}>
        <cylinderGeometry args={[0.14, 0.14, 0.06, 14]} />
        <Clay color={vase} />
      </mesh>
      <mesh position={[-0.11, 0.68, 0]} rotation={[0, 0, 0.38]} castShadow>
        <cylinderGeometry args={[0.012, 0.018, 0.62, 5]} />
        <Clay color="#5a3d2e" />
      </mesh>
      <mesh position={[0.09, 0.77, 0.02]} rotation={[0.06, 0, -0.26]} castShadow>
        <cylinderGeometry args={[0.012, 0.018, 0.78, 5]} />
        <Clay color="#5a3d2e" />
      </mesh>
      <mesh position={[0.01, 0.62, -0.06]} rotation={[-0.3, 0, -0.04]}>
        <cylinderGeometry args={[0.01, 0.016, 0.46, 5]} />
        <Clay color="#5a3d2e" />
      </mesh>
      <Blobs items={petals} />
    </group>
  );
}

/** Paper floor lantern (andon) with a warm glow. */
export function Lantern({ position, light = true, height = 1.3 }: { position: Vec3; light?: boolean; height?: number }) {
  const posts: [number, number][] = [
    [-0.2, -0.2],
    [0.2, -0.2],
    [-0.2, 0.2],
    [0.2, 0.2],
  ];
  return (
    <group position={position}>
      {posts.map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x, height / 2, z]} castShadow>
          <boxGeometry args={[0.05, height, 0.05]} />
          <Clay color={INK.woodDark} />
        </mesh>
      ))}
      <mesh position={[0, height * 0.62, 0]}>
        <boxGeometry args={[0.36, height * 0.62, 0.36]} />
        <meshStandardMaterial color="#fff1d0" emissive="#ffc46b" emissiveIntensity={1.15} roughness={1} />
      </mesh>
      <mesh position={[0, height + 0.02, 0]} castShadow>
        <boxGeometry args={[0.52, 0.05, 0.52]} />
        <Clay color={INK.woodDark} />
      </mesh>
      <mesh position={[0, height * 0.3, 0]}>
        <boxGeometry args={[0.46, 0.04, 0.46]} />
        <Clay color={INK.woodDark} />
      </mesh>
      {light && <pointLight position={[0, height * 0.7, 0]} color="#ffb766" intensity={7} distance={6} decay={2} />}
    </group>
  );
}

/** Kokedama: a moss ball with trailing leaves, hung on a string of the given length. */
export function Kokedama({ position, drop = 0.8, seed = 1 }: { position: Vec3; drop?: number; seed?: number }) {
  const leaves = useMemo(() => {
    const rnd = seeded(seed * 31 + 5);
    const out: Blob[] = [{ p: [0, 0, 0], s: 0.26, color: "#55803f" }];
    for (let i = 0; i < 9; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 0.16 + rnd() * 0.14;
      out.push({
        p: [Math.cos(a) * r, 0.12 + rnd() * 0.22, Math.sin(a) * r],
        s: [0.1, 0.05, 0.1],
        color: GREENS[i % GREENS.length],
      });
    }
    for (let i = 0; i < 6; i++) {
      const a = rnd() * Math.PI * 2;
      out.push({
        p: [Math.cos(a) * 0.2, -0.22 - rnd() * 0.35, Math.sin(a) * 0.2],
        s: [0.05, 0.08, 0.05],
        color: GREENS[(i + 2) % GREENS.length],
      });
    }
    return out;
  }, [seed]);
  return (
    <group position={position}>
      <mesh position={[0, drop / 2 + 0.2, 0]}>
        <cylinderGeometry args={[0.008, 0.008, drop, 4]} />
        <Clay color="#7a6248" />
      </mesh>
      <Blobs items={leaves} />
    </group>
  );
}

/** Potted bamboo. */
export function Bamboo({ position, seed = 1 }: { position: Vec3; seed?: number }) {
  const { stalks, leaves } = useMemo(() => {
    const rnd = seeded(seed * 71 + 1);
    const stalks: { x: number; z: number; h: number; lean: number }[] = [];
    const leaves: Blob[] = [];
    for (let i = 0; i < 5; i++) {
      const x = (rnd() - 0.5) * 0.34;
      const z = (rnd() - 0.5) * 0.34;
      const h = 1.5 + rnd() * 1.1;
      stalks.push({ x, z, h, lean: (rnd() - 0.5) * 0.12 });
      for (let k = 0; k < 5; k++) {
        const y = 0.45 + h * (0.45 + rnd() * 0.55);
        leaves.push({
          p: [x + (rnd() - 0.5) * 0.5, y, z + (rnd() - 0.5) * 0.5],
          s: [0.16, 0.035, 0.07],
          color: GREENS[(i + k) % GREENS.length],
        });
      }
    }
    return { stalks, leaves };
  }, [seed]);
  return (
    <group position={position}>
      <mesh position={[0, 0.25, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.36, 0.28, 0.5, 14]} />
        <Clay color="#6f7f8c" />
      </mesh>
      {stalks.map((s, i) => (
        <mesh key={i} position={[s.x, 0.45 + s.h / 2, s.z]} rotation={[0, 0, s.lean]} castShadow>
          <cylinderGeometry args={[0.028, 0.034, s.h, 6]} />
          <Clay color={i % 2 ? "#7fa653" : "#93b862"} />
        </mesh>
      ))}
      <Blobs items={leaves} />
    </group>
  );
}

/** Shoji paper panel: glowing paper behind a wooden lattice. Faces +z. */
export function Shoji({
  position,
  rotation,
  width,
  height,
  cols = 4,
  rows = 3,
  glow = 0.9,
}: {
  position: Vec3;
  rotation?: Vec3;
  width: number;
  height: number;
  cols?: number;
  rows?: number;
  glow?: number;
}) {
  const bars: { p: Vec3; s: Vec3 }[] = [];
  const t = 0.035;
  for (let i = 1; i < cols; i++) bars.push({ p: [-width / 2 + (width / cols) * i, 0, 0.03], s: [t, height, t] });
  for (let j = 1; j < rows; j++) bars.push({ p: [0, -height / 2 + (height / rows) * j, 0.03], s: [width, t, t] });
  const f = 0.09;
  const frame: { p: Vec3; s: Vec3 }[] = [
    { p: [0, height / 2, 0.03], s: [width + f, f, 0.08] },
    { p: [0, -height / 2, 0.03], s: [width + f, f, 0.08] },
    { p: [-width / 2, 0, 0.03], s: [f, height + f, 0.08] },
    { p: [width / 2, 0, 0.03], s: [f, height + f, 0.08] },
  ];
  return (
    <group position={position} rotation={rotation}>
      <mesh>
        <boxGeometry args={[width, height, 0.03]} />
        <meshStandardMaterial color="#fffaf0" emissive="#ffe9c4" emissiveIntensity={glow} roughness={1} />
      </mesh>
      {[...bars, ...frame].map((b, i) => (
        <mesh key={i} position={b.p}>
          <boxGeometry args={b.s} />
          <Clay color={i < bars.length ? "#9a6f47" : INK.woodDark} />
        </mesh>
      ))}
    </group>
  );
}
