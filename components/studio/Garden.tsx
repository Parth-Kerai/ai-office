"use client";

import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { Box, Cyl, Instances, Sway, type Item, type V3 } from "./bits";
import { mixHex } from "@/lib/studio/clock";
import { useEnv } from "./env";
import { INK, glow, groundTexture, matte, paper, seeded } from "./paper";

/** The ground outside is a step lower than the office floor. */
export const GROUND_Y = -0.28;

const BLOB = new THREE.IcosahedronGeometry(1, 1);
const ROCK = new THREE.DodecahedronGeometry(1, 0);
const LEAF = (() => {
  // a small pointed leaf / petal, folded along its middle
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, -0.5, 0.32, 0.06, 0, 0, 0, 0.5, -0.32, 0.06, 0], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0.5, 0, 1, 0.5, 0.5, 1, 0, 0.5], 2));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  g.computeVertexNormals();
  return g;
})();

/** A garden tree whose leaves follow the season: blossom, deep green, red and gold, or bare with snow. */
export function SeasonTree({ at, scale = 1, seed = 1 }: { at: V3; scale?: number; seed?: number }) {
  const { look } = useEnv();
  const bark = matte("#6b4a36", { folded: true });
  const { branches, pads } = useMemo(() => {
    const rnd = seeded(seed * 97);
    const branches = Array.from({ length: 6 }, (_, i) => {
      const a = (i / 6) * Math.PI * 2 + rnd() * 0.6;
      const tilt = 0.55 + rnd() * 0.5;
      const len = 1.1 + rnd() * 0.7;
      return { a, tilt, len, y: 1.5 + rnd() * 0.9 };
    });
    const pads = branches.flatMap((b, i) => {
      const tip: V3 = [Math.sin(b.a) * Math.sin(b.tilt) * b.len, b.y + Math.cos(b.tilt) * b.len, Math.cos(b.a) * Math.sin(b.tilt) * b.len];
      return [0, 1, 2, 3, 4, 5].map((k) => ({
        p: [tip[0] + (rnd() - 0.5) * 1.3, tip[1] + (rnd() - 0.35) * 0.75, tip[2] + (rnd() - 0.5) * 1.3] as V3,
        s: [0.4 + rnd() * 0.3, 0.17 + rnd() * 0.1, 0.4 + rnd() * 0.3] as V3,
        r: [(rnd() - 0.5) * 0.5, rnd() * 3, (rnd() - 0.5) * 0.5] as V3,
        tone: (i + k) % 3,
      }));
    });
    for (let k = 0; k < 5; k++) pads.push({ p: [(rnd() - 0.5) * 1.1, 3.1 + rnd() * 0.5, (rnd() - 0.5) * 1.1], s: [0.5 + rnd() * 0.25, 0.2, 0.5 + rnd() * 0.25], r: [0, rnd() * 3, 0], tone: k % 3 });
    return { branches, pads };
  }, [seed]);

  const full = look.canopyFullness;
  const tones = [look.canopyA, look.canopyB, mixHex(look.canopyA, look.canopyB, 0.5)];
  const leafPads: Item[] = pads.map((p) => ({ p: p.p, r: p.r, s: p.s.map((v) => v * (0.25 + 0.75 * full)) as V3, color: tones[p.tone] }));
  const snowPads: Item[] = pads.filter((_, i) => i % 2 === 0).map((p) => ({ p: [p.p[0], p.p[1] + 0.5 * p.s[1], p.p[2]] as V3, r: p.r, s: [p.s[0] * 0.85, 0.07, p.s[2] * 0.85] as V3 }));

  return (
    <group position={at} scale={scale}>
      <Cyl d={0.34} h={1.7} at={[0, 0.85, 0]} rot={[0.05, 0, 0.06]} mat={bark} low />
      <Cyl d={0.24} h={1.3} at={[0.08, 2.2, 0.04]} rot={[-0.08, 0, -0.1]} mat={bark} low />
      {branches.map((b, i) => (
        <group key={i} position={[0, b.y, 0]} rotation={[0, b.a, 0]}>
          <group rotation={[b.tilt, 0, 0]}>
            <Cyl d={0.1} h={b.len} at={[0, b.len / 2, 0]} mat={bark} low />
          </group>
        </group>
      ))}
      <Sway amp={0.012} speed={0.5} seed={seed}>
        {full > 0.12 && <Instances geometry={BLOB} material={paper("#ffffff", { folded: true })} items={leafPads} />}
        {look.snow > 0.05 && (
          <group scale={[1, 0.4 + 0.6 * look.snow, 1]}>
            <Instances geometry={BLOB} material={paper("#ffffff", { folded: true })} items={snowPads} />
          </group>
        )}
      </Sway>
    </group>
  );
}

/** Petals, leaves or snow drifting down, depending on the season. */
function Drift() {
  const { look, still } = useEnv();
  const MAX = 110;
  const ref = useRef<THREE.InstancedMesh>(null);
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, side: THREE.DoubleSide, flatShading: true }), []);
  const snowGeo = useMemo(() => new THREE.IcosahedronGeometry(0.5, 0), []);
  const kind = look.drift;
  const flakes = useMemo(() => {
    const rnd = seeded(kind.length * 13 + 5);
    return Array.from({ length: MAX }, () => {
      let x = 0;
      let z = 0;
      // Snow stays outside the building; petals and leaves may drift in through the open front.
      do {
        x = (rnd() - 0.5) * 24;
        z = (rnd() - 0.5) * 26 + 1;
      } while (kind === "snow" && Math.abs(x) < 4.9 && z > -3.9 && z < 3.9);
      return { x, z, y: rnd() * 7, fall: 0.18 + rnd() * 0.22, sway: 0.25 + rnd() * 0.5, phase: rnd() * 6.28, spin: 0.4 + rnd() * 1.4, size: 0.7 + rnd() * 0.6, c: Math.floor(rnd() * 3) };
    });
  }, [kind]);

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh || kind === "none") return;
    const c = new THREE.Color();
    flakes.forEach((f, i) => mesh.setColorAt(i, c.set(look.driftColors[f.c % look.driftColors.length] ?? "#ffffff")));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [flakes, kind, look.driftColors]);

  const o = useMemo(() => new THREE.Object3D(), []);
  useFrame(({ clock }) => {
    const mesh = ref.current;
    if (!mesh || kind === "none") return;
    const t = still ? 12.3 : clock.elapsedTime;
    const count = Math.round(MAX * look.driftAmount);
    const size = kind === "snow" ? 0.05 : kind === "petals" ? 0.075 : 0.12;
    for (let i = 0; i < count; i++) {
      const f = flakes[i];
      const fall = kind === "snow" ? f.fall * 1.6 : f.fall;
      const y = 7 - ((f.y + t * fall) % 7.4);
      o.position.set(f.x + Math.sin(t * f.sway + f.phase) * 0.45, y + GROUND_Y, f.z + Math.cos(t * f.sway * 0.7 + f.phase) * 0.3);
      if (kind === "snow") o.rotation.set(0, 0, 0);
      else o.rotation.set(t * f.spin * 0.6 + f.phase, t * f.spin * 0.35, Math.sin(t * f.spin + f.phase) * 0.9);
      o.scale.setScalar(size * f.size);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
  });

  if (kind === "none") return null;
  return <instancedMesh key={kind} ref={ref} args={[kind === "snow" ? snowGeo : LEAF, mat, MAX]} frustumCulled={false} />;
}

/** The wooden gate at the entrance. */
function Torii({ at }: { at: V3 }) {
  const wood = matte(INK.cedar, { roughness: 0.8 });
  const dark = matte(INK.woodDark, { roughness: 0.8 });
  return (
    <group position={at}>
      {[-1.25, 1.25].map((x) => (
        <group key={x}>
          <Cyl d={0.26} h={3.1} at={[x, 1.55, 0]} rot={[0, 0, x < 0 ? -0.035 : 0.035]} mat={wood} />
          <Cyl d={0.4} h={0.22} at={[x * 1.02, 0.11, 0]} mat={matte(INK.stoneDark)} low />
        </group>
      ))}
      {/* lower tie beam, upper beam and the wide cap that curves up a little at the ends */}
      <Box size={[3.0, 0.2, 0.16]} at={[0, 2.45, 0]} mat={wood} />
      <Box size={[0.16, 0.34, 0.14]} at={[0, 2.72, 0]} mat={dark} />
      <Box size={[3.5, 0.2, 0.26]} at={[0, 3.0, 0]} mat={wood} />
      <Box size={[3.9, 0.11, 0.36]} at={[0, 3.16, 0]} mat={dark} />
      <Box size={[0.5, 0.11, 0.36]} at={[-2.1, 3.2, 0]} rot={[0, 0, -0.16]} mat={dark} />
      <Box size={[0.5, 0.11, 0.36]} at={[2.1, 3.2, 0]} rot={[0, 0, 0.16]} mat={dark} />
    </group>
  );
}

/** A small koi pond with stones, lily pads and three slow fish. */
function KoiPond({ at }: { at: V3 }) {
  const { still } = useEnv();
  const koi = useRef<THREE.Group>(null);
  const water = useMemo(() => new THREE.MeshStandardMaterial({ color: INK.water, roughness: 0.12, metalness: 0.25, transparent: true, opacity: 0.88 }), []);
  const stones = useMemo(() => {
    const rnd = seeded(61);
    return Array.from({ length: 17 }, (_, i): Item => {
      const a = (i / 17) * Math.PI * 2;
      const r = 1.55 + (rnd() - 0.5) * 0.16;
      return { p: [Math.cos(a) * r * 1.25, 0.05, Math.sin(a) * r], r: [rnd(), rnd() * 3, rnd()], s: [0.2 + rnd() * 0.14, 0.11 + rnd() * 0.06, 0.18 + rnd() * 0.12] };
    });
  }, []);
  useFrame(({ clock }) => {
    const g = koi.current;
    if (!g) return;
    const t = still ? 3 : clock.elapsedTime;
    g.children.forEach((fish, i) => {
      const a = t * (0.16 + i * 0.045) * (i === 1 ? -1 : 1) + i * 2.1;
      const r = 0.55 + i * 0.28;
      fish.position.set(Math.cos(a) * r * 1.2, -0.05, Math.sin(a) * r);
      fish.rotation.y = -a + (i === 1 ? Math.PI / 2 : -Math.PI / 2) + Math.sin(t * 2.2 + i) * 0.18;
    });
  });
  const pad = matte("#5f9a4a", { thin: true });
  return (
    <group position={at}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} scale={[1.25, 1, 1]} position={[0, -0.02, 0]} material={matte("#2c5f66")} receiveShadow>
        <circleGeometry args={[1.5, 28]} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} scale={[1.25, 1, 1]} position={[0, 0.02, 0]} material={water}>
        <circleGeometry args={[1.5, 28]} />
      </mesh>
      <Instances geometry={ROCK} material={matte(INK.stone, { folded: true })} items={stones} receive />
      <group ref={koi}>
        {["#f2742b", "#f7f2ea", "#e9a13b"].map((c, i) => (
          <group key={i}>
            <mesh scale={[0.07, 0.035, 0.2]} material={matte(c)}>
              <sphereGeometry args={[1, 10, 8]} />
            </mesh>
            <mesh position={[0, 0, -0.22]} scale={[0.06, 0.02, 0.08]} rotation={[0, Math.PI / 4, 0]} material={matte(c)}>
              <boxGeometry args={[1, 1, 1]} />
            </mesh>
            {i === 1 && (
              <mesh position={[0, 0.02, 0.05]} scale={[0.05, 0.025, 0.08]} material={matte("#f2742b")}>
                <sphereGeometry args={[1, 8, 6]} />
              </mesh>
            )}
          </group>
        ))}
      </group>
      {[[0.9, 0.5, 0.26], [-1.0, -0.3, 0.2], [0.3, -0.8, 0.17], [-0.5, 0.75, 0.22]].map(([x, z, r], i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, i]} position={[x, 0.035, z]} material={pad}>
          <circleGeometry args={[r, 12, 0, Math.PI * 1.75]} />
        </mesh>
      ))}
    </group>
  );
}

/** A stone garden lantern. Its window glows in the evening. */
export function StoneLantern({ at, scale = 1 }: { at: V3; scale?: number }) {
  const stone = matte(INK.stone, { folded: true });
  return (
    <group position={at} scale={scale}>
      <Cyl d={0.5} h={0.14} at={[0, 0.07, 0]} mat={stone} low />
      <Cyl d={0.2} h={0.62} at={[0, 0.45, 0]} mat={stone} low />
      <Cyl d={0.52} h={0.1} at={[0, 0.8, 0]} mat={stone} low />
      <Box size={[0.3, 0.26, 0.3]} at={[0, 0.98, 0]} mat={glow(INK.lamp, "lamp", 1.6)} cast={false} />
      {[-1, 1].map((s) => (
        <Box key={s} size={[0.04, 0.26, 0.34]} at={[s * 0.16, 0.98, 0]} mat={stone} />
      ))}
      <mesh position={[0, 1.24, 0]} material={stone} castShadow>
        <coneGeometry args={[0.42, 0.26, 6]} />
      </mesh>
      <mesh position={[0, 1.42, 0]} scale={0.07} geometry={ROCK} material={stone} />
    </group>
  );
}

/** Everything outside the office: ground, path, torii, pond, trees and what drifts through the air. */
export function Garden() {
  const { look } = useEnv();
  const ground = useMemo(() => new THREE.MeshStandardMaterial({ map: groundTexture(), color: "#ffffff", roughness: 1 }), []);
  const snowCover = look.snow;
  const steps = useMemo(() => {
    const rnd = seeded(31);
    return Array.from({ length: 7 }, (_, i): Item => ({
      p: [-1.6 + (rnd() - 0.5) * 0.3, 0.03, 4.5 + i * 0.95],
      r: [0, rnd() * 3, 0],
      s: [0.36 + rnd() * 0.1, 0.05, 0.3 + rnd() * 0.08],
    }));
  }, []);
  const mossPatches = useMemo(() => {
    const rnd = seeded(83);
    return Array.from({ length: 26 }, (): Item => {
      let x = 0;
      let z = 0;
      do {
        x = (rnd() - 0.5) * 26;
        z = (rnd() - 0.5) * 26;
      } while ((Math.abs(x) < 5.2 && z > -4.2 && z < 5) || (Math.abs(x + 1.6) < 1.1 && z > 4));
      return { p: [x, 0.0, z], r: [0, rnd() * 3, 0], s: [0.7 + rnd() * 1.1, 0.035, 0.5 + rnd() * 0.9] };
    });
  }, []);
  const shrubs = useMemo(() => {
    const rnd = seeded(71);
    const spots: [number, number][] = [[-6.2, 3.2], [-6.6, 0.4], [-6.3, -2.6], [6.4, -1.5], [6.6, 2.2], [-3.5, -5.6], [4.6, -5.4], [-4.6, 6.6], [5.6, 6.8], [0.9, 7.6]];
    return spots.flatMap(([x, z]) =>
      [0, 1, 2].map((): Item => ({
        p: [x + (rnd() - 0.5) * 0.8, 0.28 + rnd() * 0.2, z + (rnd() - 0.5) * 0.8],
        r: [0, rnd() * 3, 0],
        s: [0.45 + rnd() * 0.3, 0.3 + rnd() * 0.2, 0.45 + rnd() * 0.3],
      })),
    );
  }, []);

  return (
    <group position={[0, GROUND_Y, 0]}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} material={ground} receiveShadow>
        <circleGeometry args={[40, 48]} />
      </mesh>
      {snowCover > 0.05 && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 0]} receiveShadow>
          <circleGeometry args={[40, 48]} />
          <meshStandardMaterial color="#f4f7fb" roughness={1} transparent opacity={Math.min(0.92, snowCover)} />
        </mesh>
      )}

      <Instances geometry={ROCK} material={matte(INK.stone, { folded: true })} items={steps} receive />
      <Instances geometry={BLOB} material={paper(snowCover > 0.5 ? "#dfe8e2" : INK.matchaDeep, { folded: true })} items={shrubs} receive />

      {/* a pale gravel path from the gate to the step, and soft moss patches */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[-1.6, 0.008, 6.9]} receiveShadow material={matte("#cfc9b6", { roughness: 1 })}>
        <planeGeometry args={[1.5, 5.2]} />
      </mesh>
      <Instances geometry={BLOB} material={paper(snowCover > 0.5 ? "#e6ece8" : INK.moss, { folded: true })} items={mossPatches} receive cast={false} />

      <Torii at={[-1.6, 0, 6.6]} />
      <KoiPond at={[2.7, 0, 6.2]} />
      <StoneLantern at={[5.0, 0, 5.2]} />
      <StoneLantern at={[-3.7, 0, 5.4]} scale={0.85} />

      <SeasonTree at={[1.7, 0, -6.4]} scale={1.25} seed={1} />
      <SeasonTree at={[-5.0, 0, -6.8]} scale={1.05} seed={2} />
      <SeasonTree at={[-6.8, 0, 6.2]} scale={0.95} seed={3} />
      <SeasonTree at={[7.6, 0, -4.2]} scale={1.1} seed={4} />

      <Drift />
    </group>
  );
}
