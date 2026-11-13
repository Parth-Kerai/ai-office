"use client";

import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { useEnv } from "./env";
import { seeded } from "./paper";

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
    <group position={at} rotation={rot} userData={{ dynamic: true }}>
      <group ref={ref}>{children}</group>
    </group>
  );
}

/** Marks its children as moving, so a StaticBatch around them leaves them alone. */
export function Dynamic({ children, at, rot }: { children: ReactNode; at?: V3; rot?: V3 }) {
  return (
    <group position={at} rotation={rot} userData={{ dynamic: true }}>
      {children}
    </group>
  );
}

/**
 * Draws everything inside it that never moves as a few large pieces (one per material) instead of
 * hundreds of small ones. This is what keeps ten furnished rooms fast on a laptop.
 * Moving parts (inside Sway or Dynamic) and instanced leaves are left as they are.
 * `version` must change whenever the things inside change shape or come and go.
 */
export function StaticBatch({ children, version = "" }: { children: ReactNode; version?: string }) {
  const src = useRef<THREE.Group>(null);
  const out = useRef<THREE.Group>(null);
  useLayoutEffect(() => {
    const root = src.current;
    const dst = out.current;
    if (!root || !dst) return;
    root.updateWorldMatrix(true, true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const m = new THREE.Matrix4();
    const buckets = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[]; cast: boolean; receive: boolean }>();
    const hidden: THREE.Mesh[] = [];
    const walk = (o: THREE.Object3D) => {
      if (o.userData.dynamic) return;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !(o as THREE.InstancedMesh).isInstancedMesh && !Array.isArray(mesh.material) && mesh.visible) {
        const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal" && name !== "uv") g.deleteAttribute(name);
        if (!g.attributes.normal) g.computeVertexNormals();
        if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
        g.applyMatrix4(m.multiplyMatrices(inv, mesh.matrixWorld));
        const key = `${mesh.material.uuid}:${mesh.castShadow ? 1 : 0}${mesh.receiveShadow ? 1 : 0}`;
        let b = buckets.get(key);
        if (!b) buckets.set(key, (b = { mat: mesh.material, geos: [], cast: mesh.castShadow, receive: mesh.receiveShadow }));
        b.geos.push(g);
        mesh.visible = false;
        hidden.push(mesh);
      }
      for (const child of o.children) walk(child);
    };
    walk(root);
    const made: THREE.Mesh[] = [];
    for (const b of buckets.values()) {
      const merged = mergeGeometries(b.geos, false);
      for (const g of b.geos) g.dispose();
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, b.mat);
      mesh.castShadow = b.cast;
      mesh.receiveShadow = b.receive;
      dst.add(mesh);
      made.push(mesh);
    }
    return () => {
      for (const mesh of made) {
        dst.remove(mesh);
        mesh.geometry.dispose();
      }
      for (const mesh of hidden) mesh.visible = true;
    };
  }, [version]);
  return (
    <>
      <group ref={src}>{children}</group>
      <group ref={out} />
    </>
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
    <group ref={ref} position={at} scale={scale} userData={{ dynamic: true }}>
      {[0, 1, 2].map((i) => (
        <mesh key={i} material={mats[i]} rotation={[0, i * 1.1, 0]}>
          <circleGeometry args={[0.022, 10]} />
        </mesh>
      ))}
    </group>
  );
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
