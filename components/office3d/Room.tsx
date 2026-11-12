"use client";

import { useEffect, useMemo } from "react";
import { FLOOR } from "@/lib/office-view";
import { Bamboo, Blobs, Bonsai, Clay, Kokedama, Lantern, SakuraVase, Shoji, type Blob } from "./parts";
import { INK, inkBoardTexture, plankTexture, sandTexture, seeded, tatamiTexture } from "./textures";

const W = FLOOR.width;
const D = FLOOR.depth;
const WALL_H = 3.6;
const WINDOW_X = [-8, -4, 0, 4, 8];
const CUSHIONS = [INK.sakura, INK.matcha, INK.indigo, INK.gold];

function MossPanel({ z, width, seed }: { z: number; width: number; seed: number }) {
  const moss = useMemo(() => {
    const rnd = seeded(seed);
    const greens = ["#5c8a4a", "#6fa055", "#4a7a3f", "#86b266", "#3f6b3a", "#9abf6a"];
    const out: Blob[] = [];
    for (let i = 0; i < 46; i++) {
      out.push({
        p: [0.06 + rnd() * 0.05, (rnd() - 0.5) * 1.7, (rnd() - 0.5) * (width - 0.3)],
        s: [0.09 + rnd() * 0.06, 0.16 + rnd() * 0.14, 0.16 + rnd() * 0.14],
        color: greens[Math.floor(rnd() * greens.length)],
      });
    }
    return out;
  }, [seed, width]);
  return (
    <group position={[-W / 2 + 0.14, 1.95, z]}>
      <mesh>
        <boxGeometry args={[0.1, 2.0, width]} />
        <Clay color="#3f5d38" />
      </mesh>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[0.03, s * 1.02, 0]}>
          <boxGeometry args={[0.14, 0.08, width + 0.1]} />
          <Clay color={INK.woodDark} />
        </mesh>
      ))}
      <Blobs items={moss} castShadow={false} />
    </group>
  );
}

function Zabuton({ x, z, color }: { x: number; z: number; color: string }) {
  return (
    <mesh position={[x, 0.09, z]} scale={[1, 0.28, 1]} castShadow receiveShadow>
      <sphereGeometry args={[0.36, 14, 10]} />
      <Clay color={color} />
    </mesh>
  );
}

function MeetingArea() {
  const tatami = useMemo(() => tatamiTexture(3, 2), []);
  useEffect(() => () => tatami.dispose(), [tatami]);
  return (
    <group position={[0, 0, 0.2]}>
      <mesh position={[0, 0.02, 0]} receiveShadow>
        <boxGeometry args={[7.2, 0.04, 4.0]} />
        <meshStandardMaterial map={tatami} roughness={1} />
      </mesh>
      {/* low table */}
      <mesh position={[0, 0.44, 0]} castShadow receiveShadow>
        <boxGeometry args={[4.4, 0.12, 1.5]} />
        <Clay color={INK.wood} />
      </mesh>
      <mesh position={[0, 0.36, 0]}>
        <boxGeometry args={[4.0, 0.06, 1.2]} />
        <Clay color={INK.woodDark} />
      </mesh>
      {[
        [-1.9, -0.55],
        [1.9, -0.55],
        [-1.9, 0.55],
        [1.9, 0.55],
      ].map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x, 0.2, z]} castShadow>
          <boxGeometry args={[0.2, 0.36, 0.2]} />
          <Clay color={INK.woodDark} />
        </mesh>
      ))}
      {[-1.5, -0.5, 0.5, 1.5].map((x, i) => (
        <group key={x}>
          <Zabuton x={x} z={-1.25} color={CUSHIONS[i % 4]} />
          <Zabuton x={x} z={1.25} color={CUSHIONS[(i + 2) % 4]} />
        </group>
      ))}
      {/* on the table: bonsai, teapot and cups, a tablet */}
      <Bonsai position={[-1.35, 0.5, 0]} scale={0.8} pot={INK.indigo} seed={4} />
      <group position={[0.2, 0.5, 0.05]}>
        <mesh position={[0, 0.13, 0]} scale={[1, 0.8, 1]} castShadow>
          <sphereGeometry args={[0.17, 14, 10]} />
          <Clay color="#3a3d45" />
        </mesh>
        <mesh position={[0.2, 0.15, 0]} rotation={[0, 0, -0.9]}>
          <cylinderGeometry args={[0.02, 0.035, 0.16, 6]} />
          <Clay color="#3a3d45" />
        </mesh>
        <mesh position={[0, 0.27, 0]} rotation={[0, 0, 0]}>
          <torusGeometry args={[0.11, 0.014, 6, 14, Math.PI]} />
          <Clay color="#6b4a33" />
        </mesh>
        {[
          [0.45, 0.2, INK.sakura],
          [0.6, -0.15, INK.matcha],
          [-0.42, 0.25, INK.gold],
        ].map(([x, z, col]) => (
          <mesh key={`${x}`} position={[x as number, 0.05, z as number]} castShadow>
            <cylinderGeometry args={[0.055, 0.045, 0.09, 10]} />
            <Clay color={col as string} />
          </mesh>
        ))}
      </group>
      <mesh position={[1.35, 0.515, 0.1]} rotation={[0, 0.3, 0]}>
        <boxGeometry args={[0.55, 0.02, 0.38]} />
        <Clay color="#2f3440" emissive="#7fb4ff" glow={0.25} />
      </mesh>
    </group>
  );
}

function RockGarden() {
  const sand = useMemo(() => sandTexture(), []);
  useEffect(() => () => sand.dispose(), [sand]);
  return (
    <group position={[-7.5, 0, 0.35]}>
      <mesh position={[0, 0.05, 0]} receiveShadow>
        <boxGeometry args={[3.3, 0.1, 2.1]} />
        <Clay color={INK.woodDark} />
      </mesh>
      <mesh position={[0, 0.105, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[3.1, 1.9]} />
        <meshStandardMaterial map={sand} roughness={1} />
      </mesh>
      {[
        [-0.6, 0.22, -0.1, 0.3, "#7d8087"],
        [-0.25, 0.16, 0.2, 0.18, "#9a9da3"],
        [0.75, 0.2, 0.25, 0.26, "#6f737b"],
      ].map(([x, y, z, r, col], i) => (
        <mesh key={i} position={[x as number, y as number, z as number]} scale={[1, 0.75, 1]} castShadow>
          <dodecahedronGeometry args={[r as number, 0]} />
          <meshStandardMaterial color={col as string} roughness={1} flatShading />
        </mesh>
      ))}
      <Bonsai position={[1.15, 0.1, -0.55]} scale={0.75} pot="#8a5e3a" seed={8} />
    </group>
  );
}

function Bookshelf() {
  const books = [INK.indigo, INK.sakuraDeep, INK.matchaDeep, INK.gold, "#7c5cd6", "#e07a5f", INK.indigo, INK.matcha];
  return (
    <group position={[W / 2 - 0.45, 0, 3.9]} rotation={[0, -Math.PI / 2, 0]}>
      <mesh position={[0, 1.05, -0.12]} castShadow receiveShadow>
        <boxGeometry args={[2.0, 2.1, 0.08]} />
        <Clay color={INK.woodDark} />
      </mesh>
      {[0.04, 0.72, 1.4, 2.08].map((y) => (
        <mesh key={y} position={[0, y, 0.05]} castShadow>
          <boxGeometry args={[2.0, 0.07, 0.42]} />
          <Clay color={INK.wood} />
        </mesh>
      ))}
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * 0.98, 1.05, 0.05]} castShadow>
          <boxGeometry args={[0.07, 2.1, 0.42]} />
          <Clay color={INK.wood} />
        </mesh>
      ))}
      {[0.08, 0.76].map((y, row) =>
        books.map((c, i) => (
          <mesh key={`${row}${i}`} position={[-0.8 + i * 0.13 + row * 0.35, y + 0.2 + (i % 3) * 0.02, 0.06]}>
            <boxGeometry args={[0.1, 0.38 + (i % 3) * 0.04, 0.26]} />
            <Clay color={books[(i + row * 3) % books.length]} />
          </mesh>
        )),
      )}
      <Bonsai position={[0.45, 1.44, 0.05]} scale={0.55} pot={INK.sakuraDeep} seed={12} />
      <SakuraVase position={[-0.5, 1.44, 0.05]} scale={0.55} vase={INK.indigo} seed={3} />
    </group>
  );
}

function TeaStation() {
  return (
    <group position={[W / 2 - 0.5, 0, -3.6]} rotation={[0, -Math.PI / 2, 0]}>
      <mesh position={[0, 0.45, 0]} castShadow receiveShadow>
        <boxGeometry args={[1.5, 0.9, 0.6]} />
        <Clay color={INK.wood} />
      </mesh>
      <mesh position={[0, 0.92, 0]}>
        <boxGeometry args={[1.6, 0.05, 0.68]} />
        <Clay color={INK.woodDark} />
      </mesh>
      {/* iron kettle */}
      <mesh position={[-0.35, 1.1, 0]} scale={[1, 0.8, 1]} castShadow>
        <sphereGeometry args={[0.2, 14, 10]} />
        <Clay color="#30333a" />
      </mesh>
      <mesh position={[-0.35, 1.27, 0]}>
        <torusGeometry args={[0.13, 0.016, 6, 14, Math.PI]} />
        <Clay color="#30333a" />
      </mesh>
      {[INK.sakura, INK.matcha, INK.gold, INK.indigo].map((c, i) => (
        <mesh key={c} position={[0.1 + (i % 2) * 0.2, 1.0, -0.12 + Math.floor(i / 2) * 0.22]}>
          <cylinderGeometry args={[0.06, 0.05, 0.1, 10]} />
          <Clay color={c} />
        </mesh>
      ))}
      <SakuraVase position={[0.6, 0.95, 0.05]} scale={0.7} vase={INK.matcha} seed={6} />
    </group>
  );
}

/** Everything that does not move: floor, walls, shoji windows, plants, furniture. */
export function Room() {
  const planks = useMemo(() => plankTexture([5, 3]), []);
  const board = useMemo(() => inkBoardTexture(), []);
  const receptionMat = useMemo(() => tatamiTexture(2, 2), []);
  useEffect(
    () => () => {
      planks.dispose();
      board.dispose();
      receptionMat.dispose();
    },
    [planks, board, receptionMat],
  );

  return (
    <group>
      {/* floor slab */}
      <mesh position={[0, -0.2, 0]} receiveShadow>
        <boxGeometry args={[W + 0.5, 0.4, D + 0.5]} />
        <meshStandardMaterial color="#b98d5f" roughness={1} />
      </mesh>
      <mesh position={[0, 0.001, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[W, D]} />
        <meshStandardMaterial map={planks} roughness={0.85} />
      </mesh>

      {/* back wall with shoji paper windows */}
      <mesh position={[0, WALL_H / 2, -D / 2 - 0.125]} receiveShadow>
        <boxGeometry args={[W + 0.5, WALL_H, 0.25]} />
        <Clay color="#efe5d2" />
      </mesh>
      <mesh position={[0, WALL_H + 0.08, -D / 2 - 0.1]}>
        <boxGeometry args={[W + 0.6, 0.18, 0.36]} />
        <Clay color={INK.woodDark} />
      </mesh>
      <mesh position={[0, 0.2, -D / 2 + 0.03]}>
        <boxGeometry args={[W, 0.4, 0.06]} />
        <Clay color={INK.wood} />
      </mesh>
      {WINDOW_X.map((x) => (
        <group key={x}>
          <Shoji position={[x, 2.0, -D / 2 + 0.03]} width={2.9} height={2.2} cols={4} rows={3} />
          {/* morning light falling on the floor */}
          <mesh position={[x + 0.7, 0.012, -D / 2 + 1.9]} rotation={[-Math.PI / 2, 0, -0.32]}>
            <planeGeometry args={[2.5, 3.3]} />
            <meshBasicMaterial color="#fff3cf" transparent opacity={0.3} depthWrite={false} />
          </mesh>
        </group>
      ))}

      {/* left wall: moss panels and the ink-painted whiteboard */}
      <mesh position={[-W / 2 - 0.125, WALL_H / 2, 0]} receiveShadow>
        <boxGeometry args={[0.25, WALL_H, D + 0.5]} />
        <Clay color="#eadfca" />
      </mesh>
      <mesh position={[-W / 2 - 0.1, WALL_H + 0.08, 0]}>
        <boxGeometry args={[0.36, 0.18, D + 0.6]} />
        <Clay color={INK.woodDark} />
      </mesh>
      <mesh position={[-W / 2 + 0.03, 0.2, 0]}>
        <boxGeometry args={[0.06, 0.4, D]} />
        <Clay color={INK.wood} />
      </mesh>
      <MossPanel z={-4.3} width={2.6} seed={41} />
      <MossPanel z={4.4} width={2.4} seed={77} />
      <group position={[-W / 2 + 0.06, 2.0, 0.1]} rotation={[0, Math.PI / 2, 0]}>
        <mesh>
          <boxGeometry args={[3.9, 2.35, 0.08]} />
          <Clay color={INK.woodDark} />
        </mesh>
        <mesh position={[0, 0, 0.045]}>
          <planeGeometry args={[3.65, 2.1]} />
          <meshStandardMaterial map={board} roughness={0.9} emissive="#ffffff" emissiveMap={board} emissiveIntensity={0.18} />
        </mesh>
        <mesh position={[0, -1.25, 0.12]}>
          <boxGeometry args={[3.0, 0.05, 0.14]} />
          <Clay color={INK.wood} />
        </mesh>
        {[INK.indigo, INK.sakuraDeep, INK.matchaDeep, INK.gold].map((c, i) => (
          <mesh key={c} position={[-0.6 + i * 0.4, -1.2, 0.13]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.025, 0.025, 0.26, 6]} />
            <Clay color={c} />
          </mesh>
        ))}
      </group>

      {/* beam along the back wall with hanging kokedama */}
      <mesh position={[0, 3.3, -D / 2 + 0.75]} castShadow>
        <boxGeometry args={[W - 0.4, 0.14, 0.14]} />
        <Clay color={INK.woodDark} />
      </mesh>
      {[-10, -6, -2, 2, 6, 10].map((x) => (
        <mesh key={x} position={[x, 3.3, -D / 2 + 0.38]}>
          <boxGeometry args={[0.1, 0.1, 0.75]} />
          <Clay color={INK.woodDark} />
        </mesh>
      ))}
      {[-6, -2, 2, 6].map((x, i) => (
        <Kokedama key={x} position={[x, 2.45 - (i % 2) * 0.25, -D / 2 + 0.75]} drop={0.6 + (i % 2) * 0.25} seed={i + 1} />
      ))}

      {/* reception: tatami and a standing shoji screen behind Maya */}
      <mesh position={[-7.5, 0.02, 3.75]} receiveShadow>
        <boxGeometry args={[4.6, 0.04, 3.6]} />
        <meshStandardMaterial map={receptionMat} roughness={1} />
      </mesh>
      <group position={[-8.1, 0, 1.75]}>
        <Shoji position={[-1.0, 1.0, 0]} rotation={[0, 0.12, 0]} width={1.9} height={1.9} cols={3} rows={4} glow={0.45} />
        <Shoji position={[0.95, 1.0, 0.1]} rotation={[0, -0.16, 0]} width={1.9} height={1.9} cols={3} rows={4} glow={0.45} />
      </group>

      <MeetingArea />
      <RockGarden />
      <Bookshelf />
      <TeaStation />

      {/* greenery between the desks */}
      <Bonsai position={[-4.3, 0.42, -3.0]} seed={1} />
      <SakuraVase position={[0, 0.42, -3.1]} scale={1.15} vase={INK.indigo} seed={2} />
      <Bonsai position={[4.3, 0.42, -3.0]} blossom pot="#6f7f8c" seed={3} />
      <SakuraVase position={[-4.4, 0.42, 3.7]} scale={1.15} vase={INK.gold} seed={5} />
      <Bonsai position={[1.0, 0.42, 3.9]} pot={INK.sakuraDeep} seed={6} />
      {[
        [-4.3, -3.0],
        [0, -3.1],
        [4.3, -3.0],
        [-4.4, 3.7],
        [1.0, 3.9],
      ].map(([x, z]) => (
        <group key={`${x}${z}`} position={[x, 0, z]}>
          <mesh position={[0, 0.39, 0]} castShadow receiveShadow>
            <boxGeometry args={[0.7, 0.06, 0.7]} />
            <Clay color={INK.wood} />
          </mesh>
          <mesh position={[0, 0.18, 0]}>
            <boxGeometry args={[0.5, 0.36, 0.5]} />
            <Clay color={INK.woodDark} />
          </mesh>
        </group>
      ))}
      <Bamboo position={[-W / 2 + 0.75, 0, -D / 2 + 0.8]} seed={1} />
      <Bamboo position={[W / 2 - 0.8, 0, D / 2 - 0.8]} seed={2} />
      <Bamboo position={[W / 2 - 0.8, 0, -D / 2 + 0.85]} seed={3} />

      {/* warm lamps */}
      <Lantern position={[W / 2 - 0.75, 0, 1.9]} />
      <Lantern position={[-W / 2 + 0.75, 0, D / 2 - 0.8]} />
      <Lantern position={[-3.2, 0, -D / 2 + 0.8]} light={false} height={1.1} />
      <Lantern position={[3.2, 0, D / 2 - 0.7]} light={false} height={1.1} />
    </group>
  );
}
