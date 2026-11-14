"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import type { RoomDef } from "@/lib/studio/building";
import { Box, Cyl, Dynamic, StaticBatch, Steam, type V3 } from "./bits";
import { useEnv } from "./env";
import { Fern, Kokedama, Pot, TallPlant, VineRow } from "./Greenery";
import {
  Chair, DeskPlant, Drawers, FloorLamp, MossPanel, PaperLantern, RoomShell, Screen, ServerRack, Sheet, Shelf, WorkDesk, wood, woodDark, woodLight,
  type BackStyle, type LeftStyle, JobsBoard, SettingsSpot } from "./kit";
import { glassMat, tatamiMat } from "./mats";
import { INK, glow, matte, paper } from "./paper";

/**
 * The nine work rooms. Each is 6 by 6 metres and built from the same kit as the reception:
 * same desk, same posts and beams, same lanterns, plants woven through the technology.
 * What changes is what the room is for.
 */

const BLOB = new THREE.IcosahedronGeometry(1, 1);
export type HanaAlert = "clear" | "amber" | "red";

/** What every work room has: walls, the desk, two lanterns, a hanging moss ball, an LED line along the back. */
function Base({ room, accent, back, left, deskW = 1.9, desk = true, version = "", children }: {
  room: RoomDef; accent: string; back: BackStyle; left: LeftStyle; deskW?: number; desk?: boolean; version?: string; children: ReactNode;
}) {
  const { h, d, w } = room;
  const beamZ = -d / 2 + d * 0.33;
  return (
    <StaticBatch version={`${room.id}:${accent}:${version}`}>
      <RoomShell w={w} d={d} h={h} back={back} left={left} seed={room.id.length * 7 + room.id.charCodeAt(0)} />
      {desk && (
        <group position={[room.seat[0], 0, room.seat[1] + 0.58]}>
          <WorkDesk accent={accent} w={deskW} />
        </group>
      )}
      <PaperLantern at={[-w * 0.3, h - 0.1, beamZ]} drop={0.3} size={0.9} />
      <PaperLantern at={[w * 0.32, h - 0.1, beamZ]} drop={0.42} size={0.8} tint="#ffd9b8" />
      <Kokedama at={[w * 0.08, h - 0.1, beamZ]} drop={0.36} seed={room.id.charCodeAt(1)} />
      {/* a line of the agent's colour along the foot of the back wall */}
      <Box size={[w - 0.5, 0.03, 0.02]} at={[0, 0.46, -d / 2 + 0.04]} mat={paper(accent)} cast={false} />
      {children}
    </StaticBatch>
  );
}

/** Puts children on the desk: x and z are relative to the desk's centre, y = 0 is the desk top. */
function OnDesk({ room, children }: { room: RoomDef; children: ReactNode }) {
  return <group position={[room.seat[0], 0.74, room.seat[1] + 0.58]}>{children}</group>;
}

interface RoomProps {
  room: RoomDef;
  accent: string;
}

// ---------- Arjun: analysis room ----------

export function AnalysisRoom({ room, accent }: RoomProps) {
  const z0 = -room.d / 2;
  const bars = [0.34, 0.52, 0.42, 0.7, 0.58];
  const tones = [INK.indigo, INK.sakuraDeep, INK.matcha, INK.gold, accent];
  return (
    <Base room={room} accent={accent} back="plaster" left="shoji">
      <Screen at={[-1.25, 1.75, z0 + 0.03]} w={1.5} h={0.94} kind="bars" />
      <Screen at={[0.75, 2.0, z0 + 0.03]} w={0.9} h={0.56} kind="chart" />
      <Screen at={[0.75, 1.32, z0 + 0.03]} w={0.9} h={0.56} kind="status" />
      <MossPanel at={[2.2, 1.62, z0 + 0.03]} w={0.8} h={1.4} />
      <VineRow from={[1.85, 2.34, z0 + 0.1]} to={[2.55, 2.34, z0 + 0.1]} count={3} seed={11} min={0.25} max={0.6} />

      {/* a paper bar chart and a pie on a plinth */}
      <group position={[1.9, 0, 1.3]}>
        <Box size={[1.1, 0.5, 0.7]} at={[0, 0.25, 0]} mat={woodLight()} />
        <Box size={[1.0, 0.03, 0.6]} at={[0, 0.515, 0]} mat={paper(INK.paper)} cast={false} />
        {bars.map((v, i) => (
          <Box key={i} size={[0.11, v, 0.11]} at={[-0.36 + i * 0.15, 0.53 + v / 2, -0.12]} mat={paper(tones[i], { folded: true })} />
        ))}
        {[0, 1, 2].map((i) => (
          <mesh key={i} position={[0.22, 0.56 + i * 0.012, 0.16]} rotation={[0, i * 2.1, 0]} material={paper(tones[i + 1], { folded: true })} castShadow>
            <cylinderGeometry args={[0.16 - i * 0.012, 0.16 - i * 0.012, 0.05, 18, 1, false, 0, [2.6, 2.2, 1.5][i]]} />
          </mesh>
        ))}
        <Fern at={[-0.42, 0.53, 0.22]} scale={0.34} seed={12} fronds={8} />
      </group>

      {/* sticky notes on an easel */}
      <group position={[-2.0, 0, 1.25]} rotation={[0, 0.55, 0]}>
        <Box size={[1.3, 0.85, 0.03]} at={[0, 1.25, 0]} rot={[-0.12, 0, 0]} mat={woodLight()} />
        <Sheet at={[0, 1.25, 0.022]} rot={[-0.12, 0, 0]} w={1.2} h={0.75} kind="notes" />
        <Box size={[0.04, 1.7, 0.04]} at={[-0.5, 0.82, -0.12]} rot={[0.12, 0, 0]} mat={wood()} />
        <Box size={[0.04, 1.7, 0.04]} at={[0.5, 0.82, -0.12]} rot={[0.12, 0, 0]} mat={wood()} />
        <Box size={[0.04, 1.5, 0.04]} at={[0, 0.72, -0.4]} rot={[-0.3, 0, 0]} mat={wood()} />
      </group>

      <TallPlant at={[2.45, 0, -2.4]} height={1.5} seed={13} potColor={INK.indigo} />
      {/* his charts: a small paper chart and a printed sheet on the desk */}
      <OnDesk room={room}>
        {[0.1, 0.17, 0.13].map((v, i) => (
          <Box key={i} size={[0.045, v, 0.045]} at={[-0.52 + i * 0.06, v / 2, 0.16]} mat={paper(tones[i + 1], { folded: true })} />
        ))}
        <Sheet at={[-0.42, 0.003, -0.1]} rot={[-Math.PI / 2, 0, 0.2]} w={0.3} h={0.2} kind="agenda" />
      </OnDesk>
    </Base>
  );
}

// ---------- Lena: architecture studio ----------

export function ArchitectureStudio({ room, accent }: RoomProps) {
  const z0 = -room.d / 2;
  return (
    <Base room={room} accent={accent} back="plaster" left="glass">
      {/* blueprints on the wall, each hanging from a wooden rail */}
      {([[-1.75, 1.72, "blueprint"], [0, 1.8, "blueprint2"], [1.75, 1.7, "blueprint"]] as const).map(([x, y, kind], i) => (
        <group key={i} position={[x, y, z0 + 0.02]}>
          <Sheet at={[0, 0, 0.004]} w={1.5} h={0.94} kind={kind} />
          <Box size={[1.56, 0.04, 0.03]} at={[0, 0.49, 0.01]} mat={woodDark()} />
          <Box size={[1.56, 0.03, 0.03]} at={[0, -0.49, 0.01]} mat={woodDark()} />
        </group>
      ))}
      <VineRow from={[-0.7, 2.34, z0 + 0.08]} to={[0.7, 2.34, z0 + 0.08]} count={4} seed={21} min={0.15} max={0.35} />

      {/* drafting table with a plan on it */}
      <group position={[-1.75, 0, 1.3]} rotation={[0, 0.5, 0]}>
        <Box size={[1.5, 0.04, 1.0]} at={[0, 1.02, 0]} rot={[0.42, 0, 0]} mat={woodLight()} />
        <Sheet at={[0, 1.046, 0.01]} rot={[-Math.PI / 2 + 0.42, 0, 0]} w={1.3} h={0.82} kind="blueprint2" />
        <Box size={[1.2, 0.02, 0.05]} at={[0, 0.865, 0.44]} rot={[0.42, 0, 0]} mat={paper(accent)} cast={false} />
        {[-0.6, 0.6].map((x) => (
          <group key={x}>
            <Box size={[0.05, 1.2, 0.05]} at={[x, 0.6, -0.3]} mat={wood()} />
            <Box size={[0.05, 0.82, 0.05]} at={[x, 0.41, 0.35]} mat={wood()} />
            <Box size={[0.05, 0.05, 0.75]} at={[x, 0.25, 0.02]} mat={wood()} />
          </group>
        ))}
      </group>

      {/* rolled plans in a basket */}
      <group position={[2.35, 0, -2.35]}>
        <Cyl d={0.46} h={0.5} at={[0, 0.25, 0]} mat={paper("#c9a36a", { folded: true })} low />
        {[[0.05, 0.12, 0.1], [-0.08, -0.1, -0.12], [0.1, -0.14, 0.05], [-0.04, 0.06, -0.08]].map(([x, rx, rz], i) => (
          <Cyl key={i} d={0.085} h={1.0} at={[x, 0.62, x * 0.8]} rot={[rx, 0, rz]} mat={paper(i % 2 ? "#dfe9f7" : "#9fbbe6")} />
        ))}
      </group>

      {/* a paper model of a small building on a plinth */}
      <group position={[2.0, 0, 1.3]}>
        <Box size={[0.9, 0.7, 0.7]} at={[0, 0.35, 0]} mat={woodLight()} />
        <Box size={[0.8, 0.02, 0.6]} at={[0, 0.71, 0]} mat={paper(INK.matcha)} cast={false} />
        <Box size={[0.34, 0.16, 0.24]} at={[-0.12, 0.8, 0]} mat={paper(INK.paper, { folded: true })} />
        <Box size={[0.2, 0.26, 0.2]} at={[0.18, 0.85, -0.08]} mat={paper(INK.paper, { folded: true })} />
        <Box size={[0.4, 0.02, 0.3]} at={[-0.12, 0.89, 0]} mat={paper(INK.woodDark)} cast={false} />
        <mesh geometry={BLOB} position={[0.26, 0.79, 0.18]} scale={[0.07, 0.07, 0.07]} material={paper(INK.matchaDeep, { folded: true })} />
        <mesh geometry={BLOB} position={[-0.3, 0.78, 0.2]} scale={[0.055, 0.06, 0.055]} material={paper(INK.sakura, { folded: true })} />
      </group>

      <TallPlant at={[-2.45, 0, -2.4]} height={1.6} seed={22} />
      <Kokedama at={[-1.2, room.h - 0.1, -1.02]} drop={0.5} seed={23} />
      {/* her blueprints: a rolled plan and a set square on the desk */}
      <OnDesk room={room}>
        <Cyl d={0.07} h={0.5} at={[-0.5, 0.035, 0.12]} rot={[0, 0.3, Math.PI / 2]} mat={paper("#9fbbe6")} />
        <Sheet at={[-0.42, 0.003, -0.14]} rot={[-Math.PI / 2, 0, -0.15]} w={0.34} h={0.22} kind="blueprint" />
      </OnDesk>
    </Base>
  );
}

// ---------- Kai: build workshop ----------

/** The node map that floats above Kai's workshop: softly glowing nodes joined by lines of light. */
function NodeHologram({ at }: { at: V3 }) {
  const ref = useRef<THREE.Group>(null);
  const { still } = useEnv();
  const nodes: V3[] = [[-1.5, 0, 0], [-0.6, 0.42, 0.1], [-0.6, -0.42, -0.1], [0.35, 0, 0], [1.25, 0.4, 0.1], [1.25, -0.4, -0.1]];
  const links: [number, number][] = [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4], [3, 5]];
  const colours = ["#ffd27a", "#8fe3d0", "#f2a3b8", "#8fe3d0", "#b7a6ff", "#7fe6b0"];
  const line = glow("#8fe3d0", "screen", 1.6, undefined, { transparent: true, opacity: 0.7 });
  useFrame(({ clock }) => {
    const g = ref.current;
    if (!g || still) return;
    g.rotation.y = Math.sin(clock.elapsedTime * 0.25) * 0.35;
    g.position.y = at[1] + Math.sin(clock.elapsedTime * 0.7) * 0.05;
  });
  return (
    <Dynamic>
      <group ref={ref} position={at}>
        {nodes.map((p, i) => (
          <mesh key={i} position={p} material={glow(colours[i], "screen", 1.5, undefined, { transparent: true, opacity: 0.82 })}>
            <boxGeometry args={[0.42, 0.26, 0.06]} />
          </mesh>
        ))}
        {links.map(([a, b], i) => {
          const pa = new THREE.Vector3(...nodes[a]);
          const pb = new THREE.Vector3(...nodes[b]);
          const mid = pa.clone().add(pb).multiplyScalar(0.5);
          const len = pa.distanceTo(pb) - 0.42;
          const angle = Math.atan2(pb.y - pa.y, pb.x - pa.x);
          return (
            <mesh key={i} position={mid} rotation={[0, 0, angle]} material={line}>
              <boxGeometry args={[len, 0.022, 0.022]} />
            </mesh>
          );
        })}
      </group>
    </Dynamic>
  );
}

export function BuildWorkshop({ room, accent }: RoomProps) {
  const z0 = -room.d / 2;
  const x0 = -room.w / 2;
  return (
    <Base room={room} accent={accent} back="plaster" left="shoji">
      <Screen at={[0, 1.8, z0 + 0.03]} w={1.6} h={1.0} kind="live-nodes" />
      <Screen at={[-1.85, 1.78, z0 + 0.03]} w={0.9} h={0.56} kind="live-watch" />
      <Screen at={[1.85, 1.78, z0 + 0.03]} w={0.9} h={0.56} kind="checks" />
      <Box size={[4.6, 0.02, 0.03]} at={[0, 1.2, z0 + 0.05]} mat={glow("#cfe8a8", "lamp", 2)} cast={false} />
      <NodeHologram at={[0, room.h + 0.85, -0.6]} />

      {/* workbench along the left wall, with parts, a coil of cable and a fern */}
      <group position={[x0 + 0.5, 0, 0.3]}>
        <Box size={[0.75, 0.06, 2.4]} at={[0, 0.84, 0]} mat={wood()} />
        {[-1.1, 1.1].map((z) => (
          <Box key={z} size={[0.7, 0.82, 0.06]} at={[0, 0.41, z]} mat={woodDark()} />
        ))}
        <Box size={[0.7, 0.04, 2.2]} at={[0, 0.3, 0]} mat={woodDark()} />
        {[[-0.1, -0.8, 0.14, "#8fe3d0"], [0.12, -0.45, 0.1, "#ffd27a"], [-0.12, -0.1, 0.18, "#f2a3b8"], [0.1, 0.3, 0.12, "#b7a6ff"]].map(([x, z, s, c], i) => (
          <Box key={i} size={[s as number, 0.09, (s as number) * 0.8]} at={[x as number, 0.915, z as number]} mat={paper(c as string, { folded: true })} />
        ))}
        <mesh position={[0, 0.9, 0.75]} rotation={[Math.PI / 2, 0, 0]} material={matte("#26282d")} castShadow>
          <torusGeometry args={[0.13, 0.03, 6, 18]} />
        </mesh>
        <Fern at={[-0.12, 0.87, 1.0]} scale={0.42} seed={31} />
        <Box size={[0.5, 0.2, 0.5]} at={[0, 0.42, -0.5]} mat={matte("#33363d")} />
        <Box size={[0.5, 0.2, 0.5]} at={[0, 0.42, 0.2]} mat={paper(accent, { folded: true })} />
      </group>

      <ServerRack at={[2.35, 0, -2.45]} wallH={room.h - 0.05} />
      <TallPlant at={[2.45, 0, 1.2]} height={1.3} seed={32} potColor={INK.indigo} />
      {/* his laptop: the lid shows a small node map */}
      <OnDesk room={room}>
        <group position={[-0.5, 0, 0.02]} rotation={[0, 0.5, 0]}>
          <Box size={[0.34, 0.016, 0.24]} at={[0, 0.008, 0]} mat={matte("#3a3d45")} />
          <Box size={[0.34, 0.23, 0.012]} at={[0, 0.12, 0.125]} rot={[0.18, 0, 0]} mat={matte("#3a3d45")} />
          <group position={[0, 0.12, 0.135]} rotation={[0.18, 0, 0]}>
            <Screen at={[0, 0, 0]} w={0.24} h={0.15} kind="nodes" />
          </group>
        </group>
      </OnDesk>
    </Base>
  );
}

// ---------- Rosa: testing lab ----------

export function TestingLab({ room, accent }: RoomProps) {
  const z0 = -room.d / 2;
  const x0 = -room.w / 2;
  return (
    <Base room={room} accent={accent} back="window" left="glass">
      <Screen at={[2.43, 1.6, z0 + 0.03]} w={0.8} h={0.5} kind="checks" />
      <Screen at={[-2.43, 1.6, z0 + 0.03]} w={0.8} h={0.5} kind="status" />

      {/* test bench: three devices under test, and plant specimens in glass */}
      <group position={[x0 + 0.5, 0, 0.2]}>
        <Box size={[0.75, 0.06, 2.5]} at={[0, 0.84, 0]} mat={woodLight()} />
        {[-1.15, 1.15].map((z) => (
          <Box key={z} size={[0.7, 0.82, 0.06]} at={[0, 0.41, z]} mat={woodDark()} />
        ))}
        {[-0.85, -0.35, 0.15].map((z, i) => (
          <group key={z} position={[0, 0.87, z]}>
            <Box size={[0.4, 0.2, 0.34]} at={[0, 0.1, 0]} mat={matte("#3a3d45", { roughness: 0.6 })} />
            <Box size={[0.012, 0.11, 0.24]} at={[0.206, 0.1, 0]} mat={glow(INK.screen, "screen", 0.8)} cast={false} />
            <Box size={[0.03, 0.03, 0.03]} at={[0.19, 0.215, -0.12]} mat={glow(i === 2 ? "#ffd27a" : "#7fe6b0", "screen", 2.6)} cast={false} />
          </group>
        ))}
        {[0.6, 0.82, 1.02].map((z, i) => (
          <group key={z} position={[0.05, 0.87, z]}>
            <Cyl d={0.14} h={0.02} at={[0, 0.01, 0]} mat={woodDark()} cast={false} />
            <mesh position={[0, 0.16, 0]} material={glassMat()}>
              <cylinderGeometry args={[0.062, 0.062, 0.3, 12, 1, true]} />
            </mesh>
            <Fern at={[0, 0.03, 0]} scale={0.16 + i * 0.03} seed={41 + i} fronds={7} />
          </group>
        ))}
      </group>

      {/* signal tower: green means all tests pass */}
      <group position={[2.4, 0, 1.25]}>
        <Cyl d={0.34} h={0.06} at={[0, 0.03, 0]} mat={matte("#33363d")} />
        <Cyl d={0.05} h={1.3} at={[0, 0.7, 0]} mat={matte("#55585f")} low />
        <Cyl d={0.14} h={0.12} at={[0, 1.42, 0]} mat={matte("#7a3a34")} />
        <Cyl d={0.14} h={0.12} at={[0, 1.55, 0]} mat={matte("#8a6a2a")} />
        <Cyl d={0.14} h={0.12} at={[0, 1.68, 0]} mat={glow("#7fe6b0", "screen", 2.4)} cast={false} />
      </group>

      <TallPlant at={[2.45, 0, -2.3]} height={1.4} seed={44} />
      <Kokedama at={[-1.3, room.h - 0.1, -1.02]} drop={0.52} seed={45} />
      {/* her checklist on a board */}
      <OnDesk room={room}>
        <group position={[-0.48, 0, 0.0]} rotation={[0, 0.25, 0]}>
          <Box size={[0.26, 0.012, 0.34]} at={[0, 0.006, 0]} mat={woodDark()} />
          <Sheet at={[0, 0.014, 0]} rot={[-Math.PI / 2, 0, 0]} w={0.23} h={0.3} kind="agenda" />
          <Box size={[0.1, 0.02, 0.03]} at={[0, 0.02, -0.15]} mat={matte("#8a8d94")} cast={false} />
          {[0, 1, 2].map((i) => (
            <Box key={i} size={[0.03, 0.004, 0.03]} at={[-0.08, 0.017, -0.06 + i * 0.07]} mat={paper(INK.matchaDeep)} cast={false} />
          ))}
        </group>
      </OnDesk>
    </Base>
  );
}

// ---------- Omar: security room ----------

export function SecurityRoom({ room, accent }: RoomProps) {
  const z0 = -room.d / 2;
  const x0 = -room.w / 2;
  const steel = matte("#5c626c", { roughness: 0.45 });
  return (
    <Base room={room} accent={accent} back="plaster" left="plaster">
      {/* slate wall with the shield */}
      <Box size={[3.4, 1.9, 0.04]} at={[-0.2, 1.62, z0 + 0.02]} mat={matte("#3a414c", { roughness: 0.7 })} />
      <Screen at={[-0.2, 1.72, z0 + 0.05]} w={1.25} h={0.78} kind="shield" />
      <Screen at={[-1.45, 2.05, z0 + 0.05]} w={0.6} h={0.38} kind="runs" />
      <Screen at={[-1.45, 1.42, z0 + 0.05]} w={0.6} h={0.38} kind="status" />
      <Box size={[3.3, 0.02, 0.03]} at={[-0.2, 0.62, z0 + 0.06]} mat={glow("#cfe8a8", "lamp", 2)} cast={false} />
      <MossPanel at={[1.05, 1.72, z0 + 0.05]} w={0.5} h={1.3} />

      {/* the vault door in the left wall */}
      <group position={[x0 + 0.02, 1.25, 0.2]} rotation={[0, Math.PI / 2, 0]}>
        <mesh rotation={[Math.PI / 2, 0, 0]} material={matte("#3a414c")} castShadow>
          <cylinderGeometry args={[0.92, 0.92, 0.06, 28]} />
        </mesh>
        <mesh position={[0, 0, 0.06]} rotation={[Math.PI / 2, 0, 0]} material={steel} castShadow>
          <cylinderGeometry args={[0.78, 0.8, 0.1, 28]} />
        </mesh>
        <mesh position={[0, 0, 0.14]} material={matte("#2b2f36")} castShadow>
          <torusGeometry args={[0.24, 0.035, 8, 24]} />
        </mesh>
        {[0, 1, 2].map((i) => (
          <Box key={i} size={[0.5, 0.04, 0.04]} at={[0, 0, 0.14]} rot={[0, 0, (i * Math.PI) / 3]} mat={matte("#2b2f36")} />
        ))}
        {Array.from({ length: 8 }, (_, i) => (
          <mesh key={i} position={[Math.cos((i * Math.PI) / 4) * 0.64, Math.sin((i * Math.PI) / 4) * 0.64, 0.12]} material={matte("#2b2f36")}>
            <sphereGeometry args={[0.04, 8, 6]} />
          </mesh>
        ))}
        <Box size={[0.18, 0.26, 0.04]} at={[1.2, 0.1, 0.03]} mat={matte("#2b2f36")} />
        <Box size={[0.1, 0.03, 0.012]} at={[1.2, 0.18, 0.055]} mat={glow("#7fe6b0", "screen", 2.4)} cast={false} />
      </group>

      {/* lockers with status lights, a fern on top */}
      <Drawers at={[2.3, 0, z0 + 0.04]} w={1.1} h={1.5} cols={2} rows={4} color="#3a414c" />
      <Fern at={[2.3, 1.5, z0 + 0.3]} scale={0.6} seed={51} />
      {/* a small camera on the beam */}
      <group position={[1.6, room.h - 0.16, -1.0]} rotation={[0.5, -0.3, 0]}>
        <Box size={[0.12, 0.09, 0.2]} at={[0, 0, 0]} mat={matte("#e9e6df")} />
        <Cyl d={0.06} h={0.04} at={[0, 0, 0.11]} rot={[Math.PI / 2, 0, 0]} mat={matte("#1f2126")} />
        <Box size={[0.014, 0.014, 0.006]} at={[0.04, 0.03, 0.102]} mat={glow("#ff7a66", "screen", 2.4)} cast={false} />
      </group>

      <TallPlant at={[-2.4, 0, 1.7]} height={1.5} seed={52} potColor="#3a414c" />
      <Kokedama at={[1.5, room.h - 0.1, -1.02]} drop={0.6} seed={53} />
      {/* on the desk: a padlock and a key card */}
      <OnDesk room={room}>
        <Box size={[0.09, 0.07, 0.04]} at={[-0.5, 0.035, 0.1]} mat={matte(INK.gold, { roughness: 0.4 })} />
        <mesh position={[-0.5, 0.085, 0.1]} material={steel}>
          <torusGeometry args={[0.028, 0.008, 6, 14, Math.PI]} />
        </mesh>
        <Box size={[0.09, 0.004, 0.14]} at={[-0.36, 0.003, -0.1]} rot={[0, 0.3, 0]} mat={paper(accent)} cast={false} />
      </OnDesk>
    </Base>
  );
}

// ---------- Priya: library ----------

export function Library({ room, accent }: RoomProps) {
  const z0 = -room.d / 2;
  const x0 = -room.w / 2;
  return (
    <Base room={room} accent={accent} back="plaster" left="plaster">
      <Shelf at={[-1.55, 0, z0 + 0.02]} w={2.7} h={2.3} levels={5} seed={1} />
      <Shelf at={[1.45, 0, z0 + 0.02]} w={2.5} h={2.3} levels={5} seed={2} fill={0.8} />
      <Shelf at={[x0 + 0.02, 0, 0.1]} rotY={Math.PI / 2} w={3.2} h={2.3} levels={5} seed={3} />
      <VineRow from={[-2.6, 2.34, z0 + 0.3]} to={[-0.4, 2.34, z0 + 0.3]} count={5} seed={61} min={0.2} max={0.6} />
      <VineRow from={[x0 + 0.3, 2.34, -1.2]} to={[x0 + 0.3, 2.34, 1.4]} count={4} seed={62} min={0.2} max={0.55} />
      {/* small plants with status lights between the books */}
      {([[2.3, 1.42, z0 + 0.2], [0.6, 0.98, z0 + 0.2]] as V3[]).map((p, i) => (
        <group key={i} position={p}>
          <Pot d={0.16} h={0.12} color={i ? INK.indigo : "#b9805a"} />
          <Fern at={[0, 0.12, 0]} scale={0.3} seed={63 + i} fronds={8} />
        </group>
      ))}

      {/* a ladder leaning on the shelves */}
      <group position={[0.15, 0, z0 + 0.62]} rotation={[-0.2, 0, 0]}>
        {[-0.22, 0.22].map((x) => (
          <Box key={x} size={[0.045, 2.4, 0.045]} at={[x, 1.2, 0]} mat={wood()} />
        ))}
        {[0.3, 0.65, 1.0, 1.35, 1.7, 2.05].map((y) => (
          <Box key={y} size={[0.44, 0.035, 0.05]} at={[0, y, 0]} mat={woodLight()} />
        ))}
      </group>

      {/* reading corner: tatami, a low table with an open book, a cushion and a lamp */}
      <group position={[-1.75, 0, 1.75]}>
        <Box size={[1.9, 0.06, 1.7]} at={[0, 0.03, 0]} mat={woodDark()} />
        <Box size={[1.82, 0.02, 1.62]} at={[0, 0.065, 0]} mat={tatamiMat()} cast={false} />
        <Box size={[0.7, 0.04, 0.5]} at={[0.1, 0.36, -0.1]} mat={wood()} />
        {[[-0.2, -0.3], [0.4, -0.3], [-0.2, 0.1], [0.4, 0.1]].map(([x, z], i) => (
          <Box key={i} size={[0.04, 0.28, 0.04]} at={[x, 0.21, z]} mat={wood()} />
        ))}
        <Box size={[0.16, 0.012, 0.22]} at={[0.02, 0.39, -0.1]} rot={[0, 0, 0.12]} mat={paper(INK.paper)} />
        <Box size={[0.16, 0.012, 0.22]} at={[0.18, 0.39, -0.1]} rot={[0, 0, -0.12]} mat={paper(INK.paper)} />
        <Box size={[0.5, 0.07, 0.5]} at={[0.1, 0.11, 0.5]} rot={[0, 0.1, 0]} mat={paper(accent, { folded: true })} />
        {[0, 1, 2, 3].map((i) => (
          <Box key={i} size={[0.24 - i * 0.02, 0.045, 0.17]} at={[-0.6, 0.09 + i * 0.047, 0.4]} rot={[0, i * 0.4, 0]} mat={paper([INK.indigo, "#b5473a", INK.gold, INK.matchaDeep][i])} />
        ))}
        <FloorLamp at={[-0.7, 0.06, -0.55]} />
      </group>

      <TallPlant at={[2.45, 0, 1.2]} height={1.3} seed={65} potColor="#b9805a" />
      {/* her notebook, open, with a pen */}
      <OnDesk room={room}>
        <group position={[-0.48, 0, 0.02]} rotation={[0, 0.3, 0]}>
          <Box size={[0.17, 0.012, 0.24]} at={[-0.088, 0.008, 0]} rot={[0, 0, 0.07]} mat={paper(INK.paper)} />
          <Box size={[0.17, 0.012, 0.24]} at={[0.088, 0.008, 0]} rot={[0, 0, -0.07]} mat={paper(INK.paper)} />
          <Box size={[0.36, 0.006, 0.26]} at={[0, 0.002, 0]} mat={paper(accent)} cast={false} />
          <Cyl d={0.012} h={0.15} at={[0.24, 0.008, 0.02]} rot={[Math.PI / 2, 0, 0.3]} mat={matte(INK.ink)} low cast={false} />
        </group>
      </OnDesk>
    </Base>
  );
}

// ---------- Leo: proposal and meeting room ----------

export function ProposalRoom({ room, accent }: RoomProps) {
  const z0 = -room.d / 2;
  const [sx, sz] = room.seat;
  const tableZ = sz + 0.82; // the table's near edge is where a desk's would be, so Leo sits at it
  return (
    <Base room={room} accent={accent} back="moss" left="shoji" desk={false}>
      {/* the living green wall behind the meeting table */}
      {([[-1.7, 2.0], [0.4, 1.3], [1.6, 2.1], [-0.6, 1.2]] as [number, number][]).map(([x, y], i) => (
        <group key={i} position={[x, y, z0 + 0.12]} rotation={[Math.PI / 2.4, 0, 0]}>
          <Fern at={[0, 0, 0]} scale={0.4} seed={71 + i} fronds={8} />
        </group>
      ))}
      <VineRow from={[-2.3, 2.46, z0 + 0.14]} to={[2.3, 2.46, z0 + 0.14]} count={8} seed={75} min={0.3} max={0.9} />

      {/* meeting table: an oval top with a line of Leo's colour around it */}
      <group position={[sx, 0, tableZ]}>
        <Box size={[2.0, 0.05, 1.3]} at={[0, 0.715, 0]} mat={woodLight()} />
        <Cyl d={1.3} h={0.05} at={[-1.0, 0.715, 0]} mat={woodLight()} />
        <Cyl d={1.3} h={0.05} at={[1.0, 0.715, 0]} mat={woodLight()} />
        <Box size={[2.0, 0.02, 1.32]} at={[0, 0.68, 0]} mat={paper(accent)} cast={false} />
        <Box size={[1.2, 0.66, 0.5]} at={[0, 0.33, 0]} mat={woodDark()} />
        <Box size={[1.7, 0.014, 0.03]} at={[0, 0.66, 0.26]} mat={glow(INK.lamp, "lamp", 2.4)} cast={false} />
        {/* a laptop in front of Leo, the proposal and his folder, tea for the guests */}
        <Box size={[0.38, 0.014, 0.13]} at={[0, 0.748, -0.42]} mat={matte("#35353c")} cast={false} />
        <Box size={[0.36, 0.004, 0.11]} at={[0, 0.756, -0.42]} mat={matte("#4a4a55")} cast={false} />
        <Sheet at={[0.75, 0.744, 0.1]} rot={[-Math.PI / 2, 0, -0.3]} w={0.3} h={0.21} kind="agenda" />
        <Sheet at={[-0.95, 0.744, 0.2]} rot={[-Math.PI / 2, 0, 0.5]} w={0.3} h={0.21} kind="agenda" />
        <group position={[-0.5, 0.74, -0.28]} rotation={[0, 0.35, 0]}>
          <Box size={[0.25, 0.02, 0.33]} at={[0, 0.01, 0]} mat={paper(accent, { folded: true })} />
          <Box size={[0.07, 0.022, 0.1]} at={[0.13, 0.011, -0.06]} mat={paper(INK.paper)} cast={false} />
        </group>
        <group position={[0.2, 0.74, 0.25]}>
          <Cyl d={0.17} h={0.1} at={[0, 0.05, 0]} mat={matte("#2f3136", { roughness: 0.6 })} low />
          <Steam at={[0, 0.12, 0]} scale={1.2} />
          {[[-0.25, 0.1], [0.28, -0.05]].map(([x, z], i) => (
            <Cyl key={i} d={0.062} h={0.05} at={[x, 0.025, z]} mat={paper("#efe9dc")} />
          ))}
        </group>
        <DeskPlant at={[0.52, 0.74, -0.3]} seed={76} />
      </group>
      <Chair accent={accent} at={[sx, 0, sz]} />
      <Chair accent={INK.indigo} at={[sx - 1.75, 0, tableZ]} rotY={Math.PI / 2} />
      <Chair accent={INK.sakuraDeep} at={[sx + 1.75, 0, tableZ]} rotY={-Math.PI / 2} />
      <Chair accent={INK.matcha} at={[sx - 0.6, 0, tableZ + 0.95]} rotY={Math.PI} back={false} />
      <Chair accent={INK.gold} at={[sx + 0.6, 0, tableZ + 0.95]} rotY={Math.PI} back={false} />

      {/* the presentation screen on an easel */}
      <group position={[2.3, 0, -1.3]} rotation={[0, -0.55, 0]}>
        <Screen at={[0, 1.45, 0]} w={1.15} h={0.72} kind="live-cost" />
        <Box size={[0.05, 1.9, 0.05]} at={[-0.45, 0.95, -0.08]} rot={[0.08, 0, 0]} mat={wood()} />
        <Box size={[0.05, 1.9, 0.05]} at={[0.45, 0.95, -0.08]} rot={[0.08, 0, 0]} mat={wood()} />
        <Box size={[1.0, 0.05, 0.08]} at={[0, 1.04, 0]} mat={wood()} />
      </group>
      <TallPlant at={[-2.45, 0, -2.3]} height={1.5} seed={77} potColor="#c9a36a" />
    </Base>
  );
}

// ---------- Sam: manager's office ----------

export function ManagersOffice({ room, accent }: RoomProps) {
  const z0 = -room.d / 2;
  const z1 = room.d / 2;
  return (
    <Base room={room} accent={accent} back="plaster" left="glass" deskW={2.2}>
      {/* the wall of live screens: jobs, cost, recent n8n runs (with Hana's light in its last line) */}
      <JobsBoard at={[-1.75, 1.8, z0 + 0.03]} w={1.45} h={0.9} />
      <Screen at={[0, 1.8, z0 + 0.03]} w={1.45} h={0.9} kind="live-cost" />
      <Screen at={[1.75, 1.8, z0 + 0.03]} w={1.45} h={0.9} kind="live-runs" />
      <Box size={[5.0, 0.02, 0.03]} at={[0, 1.24, z0 + 0.05]} mat={glow("#cfe8a8", "lamp", 2)} cast={false} />
      <VineRow from={[-2.4, 2.4, z0 + 0.08]} to={[2.4, 2.4, z0 + 0.08]} count={6} seed={81} min={0.12} max={0.3} />

      {/* the cabinet: settings, models and keys live here */}
      <group position={[-2.25, 0, z0 + 0.04]}>
        <Drawers at={[0, 0, 0]} w={1.3} h={1.0} cols={3} rows={3} color={INK.woodDark} />
        <Box size={[1.36, 0.04, 0.56]} at={[0, 1.02, 0.25]} mat={wood()} />
        <Box size={[0.3, 0.2, 0.22]} at={[-0.35, 1.14, 0.25]} mat={paper(INK.indigoDeep)} />
        <Box size={[0.1, 0.03, 0.012]} at={[-0.35, 1.16, 0.365]} mat={matte(INK.gold, { roughness: 0.4 })} cast={false} />
        <Fern at={[0.3, 1.04, 0.25]} scale={0.5} seed={82} />
      </group>
      <SettingsSpot at={[-2.25, 0.62, z0 + 0.62]} w={1.4} h={1.3} />

      {/* a glass rail at the front: the office looks out over the floor */}
      <mesh position={[0.8, 0.5, z1 - 0.05]} material={glassMat()}>
        <planeGeometry args={[4.4, 0.9]} />
      </mesh>
      <Box size={[4.5, 0.05, 0.08]} at={[0.8, 0.97, z1 - 0.05]} mat={wood()} />
      {[-1.4, 0.8, 3.0].map((x) => (
        <Box key={x} size={[0.06, 0.96, 0.06]} at={[x, 0.48, z1 - 0.05]} mat={wood()} />
      ))}

      {/* cushions for visitors */}
      <Box size={[0.5, 0.07, 0.5]} at={[0.7, 0.04, 1.75]} rot={[0, 0.2, 0]} mat={paper(INK.sakuraDeep, { folded: true })} />
      <Box size={[0.5, 0.07, 0.5]} at={[1.5, 0.04, 2.0]} rot={[0, -0.3, 0]} mat={paper(INK.indigo, { folded: true })} />
      {/* kept low, so it does not stand in front of the runs screen */}
      <TallPlant at={[2.45, 0, -2.35]} height={1.0} seed={83} potColor={INK.indigo} />
      {/* her clipboard */}
      <OnDesk room={room}>
        <group position={[-0.55, 0, 0.0]} rotation={[0, 0.3, 0]}>
          <Box size={[0.25, 0.012, 0.34]} at={[0, 0.006, 0]} mat={woodDark()} />
          <Sheet at={[0, 0.014, 0.01]} rot={[-Math.PI / 2, 0, 0]} w={0.22} h={0.29} kind="agenda" />
          <Box size={[0.1, 0.022, 0.035]} at={[0, 0.02, -0.15]} mat={matte("#8a8d94")} cast={false} />
        </group>
      </OnDesk>
    </Base>
  );
}

// ---------- Hana: repair workshop ----------

const ALERT_COLOR: Record<HanaAlert, string> = { clear: "#7fe6b0", amber: "#ffb648", red: "#ff5a4a" };

/** A cat asleep on a cushion. It breathes. */
function SleepingCat({ at }: { at: V3 }) {
  const body = useRef<THREE.Mesh>(null);
  const { still } = useEnv();
  const fur = paper("#d99a5b", { smooth: true });
  const furDark = paper("#b9773f", { smooth: true });
  useFrame(({ clock }) => {
    if (!body.current || still) return;
    const b = Math.sin(clock.elapsedTime * 1.1);
    body.current.scale.set(0.2, 0.105 + b * 0.006, 0.145 + b * 0.003);
  });
  return (
    <group position={at}>
      <Box size={[0.62, 0.08, 0.5]} at={[0, 0.04, 0]} rot={[0, 0.2, 0]} mat={paper(INK.indigo, { folded: true })} />
      <Dynamic at={[0, 0.08, 0]}>
        <mesh ref={body} position={[0, 0.1, 0]} scale={[0.2, 0.105, 0.145]} material={fur} castShadow>
          <sphereGeometry args={[1, 14, 10]} />
        </mesh>
        <mesh position={[0.17, 0.085, 0.07]} scale={[0.078, 0.066, 0.074]} material={fur} castShadow>
          <sphereGeometry args={[1, 12, 8]} />
        </mesh>
        {[0.035, -0.03].map((dz, i) => (
          <mesh key={i} position={[0.185, 0.15, 0.07 + dz]} rotation={[dz * 6, 0, -0.2]} material={furDark}>
            <coneGeometry args={[0.024, 0.045, 4]} />
          </mesh>
        ))}
        <mesh position={[-0.05, 0.045, 0.12]} rotation={[Math.PI / 2, 0, 0.3]} material={furDark}>
          <torusGeometry args={[0.13, 0.022, 6, 14, Math.PI * 1.1]} />
        </mesh>
        <Box size={[0.022, 0.004, 0.004]} at={[0.24, 0.095, 0.1]} rot={[0, 0.5, 0.2]} mat={matte("#3a2416")} cast={false} />
      </Dynamic>
    </group>
  );
}

export function RepairWorkshop({ room, accent, alert }: RoomProps & { alert: HanaAlert }) {
  const z0 = -room.d / 2;
  const x0 = -room.w / 2;
  const steel = matte("#8a8d94", { roughness: 0.45 });
  const status = useMemo(() => new THREE.MeshStandardMaterial({ color: ALERT_COLOR[alert], emissive: ALERT_COLOR[alert], emissiveIntensity: alert === "clear" ? 1.2 : 2.6, roughness: 0.6 }), [alert]);
  return (
    <>
      <Base room={room} accent={accent} back="plaster" left="shoji" version={alert}>
        {/* pegboard with her tools */}
        <group position={[-0.95, 1.72, z0 + 0.03]}>
          <Box size={[2.7, 1.3, 0.04]} at={[0, 0, 0]} mat={woodLight()} />
          {/* wrench */}
          <Box size={[0.07, 0.6, 0.03]} at={[-1.05, 0, 0.04]} rot={[0, 0, 0.12]} mat={steel} />
          <mesh position={[-1.09, 0.33, 0.04]} material={steel}>
            <torusGeometry args={[0.07, 0.028, 6, 14, Math.PI * 1.5]} />
          </mesh>
          {/* hammer */}
          <Box size={[0.05, 0.6, 0.04]} at={[-0.65, -0.05, 0.04]} mat={wood()} />
          <Box size={[0.24, 0.1, 0.08]} at={[-0.65, 0.28, 0.05]} mat={steel} />
          {/* screwdrivers with coloured handles */}
          {[accent, INK.sakuraDeep, INK.gold].map((c, i) => (
            <group key={i} position={[-0.25 + i * 0.2, 0.02, 0.04]}>
              <Cyl d={0.022} h={0.34} at={[0, -0.14, 0]} mat={steel} low />
              <Cyl d={0.06} h={0.2} at={[0, 0.13, 0]} mat={paper(c)} />
            </group>
          ))}
          {/* tape, pliers, a square */}
          <mesh position={[0.6, 0.25, 0.05]} material={paper(INK.gold)}>
            <torusGeometry args={[0.1, 0.04, 6, 18]} />
          </mesh>
          <Box size={[0.04, 0.42, 0.03]} at={[0.52, -0.25, 0.04]} rot={[0, 0, 0.14]} mat={steel} />
          <Box size={[0.04, 0.42, 0.03]} at={[0.62, -0.25, 0.04]} rot={[0, 0, -0.14]} mat={paper(accent)} />
          <Box size={[0.36, 0.05, 0.02]} at={[1.02, -0.35, 0.04]} mat={steel} />
          <Box size={[0.05, 0.36, 0.02]} at={[0.86, -0.2, 0.04]} mat={steel} />
        </group>
        <Screen at={[1.75, 1.95, z0 + 0.03]} w={0.85} h={0.53} kind="live-watch" />
        <Screen at={[1.75, 1.32, z0 + 0.03]} w={0.85} h={0.53} kind="live-runs" />
        {/* the room's status light: green, amber or red with Hana's open problems */}
        <Box size={[room.w - 0.6, 0.035, 0.03]} at={[0, 0.56, z0 + 0.05]} mat={status} cast={false} />
        <Box size={[1.78, 0.02, 0.03]} at={[room.seat[0], 0.65, room.seat[1] + 1.03]} mat={status} cast={false} />

        {/* parts drawers along the left wall, with a soldering stand and a fern */}
        <Drawers at={[x0 + 0.04, 0, 0.3]} rotY={Math.PI / 2} w={2.2} h={1.0} cols={5} rows={4} />
        <Box size={[0.56, 0.04, 2.26]} at={[x0 + 0.3, 1.02, 0.3]} mat={wood()} />
        <Fern at={[x0 + 0.3, 1.04, 1.1]} scale={0.5} seed={91} />
        <group position={[x0 + 0.32, 1.04, -0.3]}>
          <Cyl d={0.16} h={0.03} at={[0, 0.015, 0]} mat={matte("#33363d")} />
          <Cyl d={0.02} h={0.26} at={[0.03, 0.14, 0]} rot={[0, 0, -0.5]} mat={steel} low />
          <Cyl d={0.035} h={0.12} at={[0.12, 0.27, 0]} rot={[0, 0, -0.5]} mat={paper(accent)} />
        </group>

        {/* the beacon on a pole */}
        <group position={[2.35, 0, 1.3]}>
          <Cyl d={0.34} h={0.06} at={[0, 0.03, 0]} mat={matte("#33363d")} />
          <Cyl d={0.05} h={1.5} at={[0, 0.8, 0]} mat={matte("#55585f")} low />
          <mesh position={[0, 1.62, 0]} material={status}>
            <sphereGeometry args={[0.13, 14, 10]} />
          </mesh>
        </group>

        <TallPlant at={[2.45, 0, -2.35]} height={1.4} seed={92} potColor={INK.indigo} />
        <Kokedama at={[-1.4, room.h - 0.1, -1.02]} drop={0.5} seed={93} />
        {/* her small toolkit, open on the desk */}
        <OnDesk room={room}>
          <group position={[-0.5, 0, 0.04]} rotation={[0, 0.3, 0]}>
            <Box size={[0.3, 0.07, 0.18]} at={[0, 0.035, 0]} mat={paper(accent, { folded: true })} />
            <Box size={[0.3, 0.012, 0.18]} at={[0, 0.13, -0.11]} rot={[1.1, 0, 0]} mat={paper(accent, { folded: true })} />
            <Box size={[0.26, 0.01, 0.14]} at={[0, 0.07, 0]} mat={matte("#2b2b30")} cast={false} />
            <Cyl d={0.016} h={0.2} at={[-0.05, 0.085, 0]} rot={[0, 0.4, Math.PI / 2]} mat={steel} low />
            <Cyl d={0.03} h={0.09} at={[0.06, 0.085, 0.03]} rot={[0, 0, Math.PI / 2]} mat={paper(INK.gold)} />
          </group>
        </OnDesk>
      </Base>
      <SleepingCat at={[-1.85, 0, 1.9]} />
    </>
  );
}
