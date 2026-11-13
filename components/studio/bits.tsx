"use client";

import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { useEnv } from "./env";
import { INK, seeded } from "./paper";

export type V3 = [number, number, number];

// One shared box and cylinder for all the furniture: only the size changes.
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UNIT_CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 14);
const UNIT_CYL_LOW = new THREE.CylinderGeometry(0.5, 0.5, 1, 7);

export function Box({ size, at, rot, mat, cast = true, receive = true }: { size: V3; at: V3; rot?: V3; mat: THREE.Material; cast?: boolean; receive?: boolean }) {
  return <mesh geometry={UNIT_BOX} scale={size} position={at} rotation={rot} material={mat} castShadow={cast} receiveShadow={receive} />;
}

/** A straight cylinder: `d` is its width, `h` its height. `low` gives it a few flat sides. */
export function Cyl({ d, h, at, rot, mat, low, cast = true, receive = true }: { d: number; h: number; at: V3; rot?: V3; mat: THREE.Material; low?: boolean; cast?: boolean; receive?: boolean }) {
  return <mesh geometry={low ? UNIT_CYL_LOW : UNIT_CYL} scale={[d, h, d]} position={at} rotation={rot} material={mat} castShadow={cast} receiveShadow={receive} />;
}

export interface Item {
  p: V3;
  r?: V3;
  s?: V3 | number;
  color?: string;
}

/** Many copies of one small shape (leaves, pebbles, slats) drawn in a single call. */
export function Instances({ geometry, material, items, cast = true, receive = false }: { geometry: THREE.BufferGeometry; material: THREE.Material; items: Item[]; cast?: boolean; receive?: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const o = new THREE.Object3D();
    o.rotation.order = "YXZ"; // tilt first, then turn: [tilt, turn, roll]
    const c = new THREE.Color();
    items.forEach((it, i) => {
      o.position.set(...it.p);
      o.rotation.set(...(it.r ?? [0, 0, 0]));
      if (typeof it.s === "number") o.scale.setScalar(it.s);
      else o.scale.set(...(it.s ?? [1, 1, 1]));
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
      if (it.color) mesh.setColorAt(i, c.set(it.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [items]);
  // key: an instanced mesh cannot grow, so a new list of another length makes a new one
  return <instancedMesh key={items.length} ref={ref} args={[geometry, material, items.length]} castShadow={cast} receiveShadow={receive} />;
}

/** Makes its children sway very slightly, like a plant in a light draught. */
export function Sway({ children, amp = 0.03, speed = 0.6, seed = 0, at, rot }: { children: ReactNode; amp?: number; speed?: number; seed?: number; at?: V3; rot?: V3 }) {
  const ref = useRef<THREE.Group>(null);
  const { still } = useEnv();
  useFrame(({ clock }) => {
    const g = ref.current;
    if (!g || still) return;
    const t = clock.elapsedTime * speed + seed * 1.7;
    g.rotation.z = Math.sin(t) * amp + Math.sin(t * 2.3 + 1) * amp * 0.3;
    g.rotation.x = Math.cos(t * 0.8 + seed) * amp * 0.6;
  });
  return (
    <group position={at} rotation={rot}>
      <group ref={ref}>{children}</group>
    </group>
  );
}

/** Thin steam rising from a cup or a teapot. */
export function Steam({ at, scale = 1 }: { at: V3; scale?: number }) {
  const ref = useRef<THREE.Group>(null);
  const { still } = useEnv();
  const mats = useMemo(() => [0, 1, 2].map(() => new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide })), []);
  useFrame(({ clock }) => {
    const g = ref.current;
    if (!g) return;
    g.children.forEach((child, i) => {
      const t = still ? 0.4 + i * 0.2 : (clock.elapsedTime * 0.22 + i / 3) % 1;
      child.position.set(Math.sin(t * 6 + i * 2) * 0.012, t * 0.16, Math.cos(t * 5 + i) * 0.008);
      child.scale.setScalar(0.6 + t * 1.3);
      (child as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.13 * Math.sin(t * Math.PI);
    });
  });
  return (
    <group ref={ref} position={at} scale={scale}>
      {[0, 1, 2].map((i) => (
        <mesh key={i} material={mats[i]} rotation={[0, i * 1.1, 0]}>
          <circleGeometry args={[0.022, 10]} />
        </mesh>
      ))}
    </group>
  );
}

/** A warm lamp. It is off at midday and brightens as evening comes. */
export function LampLight({ at, power = 1, color = INK.lamp, reach = 7 }: { at: V3; power?: number; color?: string; reach?: number }) {
  const { light } = useEnv();
  return <pointLight position={at} color={color} intensity={power * light.lamps * 9} distance={reach} decay={1.6} />;
}

/** Evenly scattered leaves for a clump of foliage. */
export function leafItems(count: number, seed: number, spread: V3, size: number, colors: string[], lift = 0): Item[] {
  const rnd = seeded(seed);
  return Array.from({ length: count }, () => {
    const a = rnd() * Math.PI * 2;
    const r = Math.sqrt(rnd());
    return {
      p: [Math.cos(a) * r * spread[0], lift + (rnd() - 0.3) * spread[1], Math.sin(a) * r * spread[2]] as V3,
      r: [(rnd() - 0.5) * 1.2, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.2] as V3,
      s: size * (0.7 + rnd() * 0.6),
      color: colors[Math.floor(rnd() * colors.length)],
    };
  });
}
