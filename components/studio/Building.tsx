"use client";

import { type ThreeEvent } from "@react-three/fiber";
import { memo, useMemo } from "react";
import * as THREE from "three";
import type { AgentId } from "@/config/agents";
import { FOOTPRINT, ROOMS, ROOM_BY_ID, SAM_Y, TERRACE_Y } from "@/lib/studio/building";
import { WALK } from "@/lib/studio/paths";
import { Box, StaticBatch } from "./bits";
import { KoiPond, SeasonTree, StoneLantern } from "./Garden";
import { Fern } from "./Greenery";
import { wood, woodDark } from "./kit";
import { floorMat, sandMat } from "./mats";
import { INK, matte, paper } from "./paper";
import { Reception } from "./Reception";
import {
  AnalysisRoom, ArchitectureStudio, BuildWorkshop, Library, ManagersOffice, ProposalRoom, RepairWorkshop, SecurityRoom, TestingLab, type HanaAlert,
} from "./rooms";

const ROCK = new THREE.DodecahedronGeometry(1, 0);
const BLOB = new THREE.IcosahedronGeometry(1, 1);

/** Three broad wooden steps. They rise towards -z, from y = 0 to `rise`. */
function Steps({ at, w, rise, run = 0.34 }: { at: [number, number, number]; w: number; rise: number; run?: number }) {
  const n = Math.max(2, Math.round(rise / 0.2));
  return (
    <group position={at}>
      {Array.from({ length: n }, (_, i) => (
        <Box key={i} size={[w, (rise * (i + 1)) / n, run]} at={[0, (rise * (i + 1)) / n / 2, -i * run]} mat={wood()} />
      ))}
    </group>
  );
}

/** The floors: the front deck with its veranda, the raised back terrace, and Sam's platform. */
function Decks() {
  const { x0, x1, z0, z1 } = FOOTPRINT;
  const frontZ0 = -6.9;
  const frontD = z1 - frontZ0;
  const terrZ1 = WALK.terraceEdge; // the terrace reaches a metre past the rooms: its walkway
  const terrD = terrZ1 - z0;
  const sam = ROOM_BY_ID.sam;
  const gaps = [-10.5, -3.5, 3.5, 10.5];
  return (
    <StaticBatch>
      {/* front deck */}
      <Box size={[x1 - x0, 0.28, frontD]} at={[0, -0.14, frontZ0 + frontD / 2]} mat={floorMat(x1 - x0, frontD)} cast={false} />
      <Box size={[x1 - x0 + 0.1, 0.3, 0.12]} at={[0, -0.15, z1 + 0.02]} mat={woodDark()} />
      <Box size={[1.5, 0.14, 0.5]} at={[-1.6, -0.21, z1 + 0.35]} mat={matte(INK.stone, { folded: true })} />
      {/* back terrace, with steps up from the courtyard between the rooms */}
      <Box size={[35.4, TERRACE_Y + 0.28, terrD]} at={[0, (TERRACE_Y - 0.28) / 2, z0 + terrD / 2]} mat={floorMat(35.4, terrD)} cast={false} />
      <Box size={[35.5, TERRACE_Y + 0.3, 0.1]} at={[0, (TERRACE_Y - 0.28) / 2, terrZ1 + 0.03]} mat={woodDark()} />
      {gaps.map((x) => (
        <Steps key={x} at={[x, 0, terrZ1 + 0.17 + 0.34 * 2]} w={1.5} rise={TERRACE_Y} />
      ))}
      {/* Sam's platform, a storey step above the floor, with stairs at the front */}
      <Box size={[sam.w + 0.5, SAM_Y, sam.d + 0.5]} at={[sam.x, SAM_Y / 2, sam.z]} mat={floorMat(sam.w + 0.5, sam.d + 0.5)} />
      <Box size={[sam.w + 0.56, SAM_Y - 0.02, 0.08]} at={[sam.x, SAM_Y / 2 - 0.02, sam.z + sam.d / 2 + 0.27]} mat={woodDark()} />
      <Steps at={[WALK.samStairs.x, 0, sam.z + sam.d / 2 + 0.27 + 0.34 * 4]} w={1.3} rise={SAM_Y} />
      {/* the landing at the foot of Sam's stairs */}
      <Box size={[2.9, 0.28, 1.4]} at={[WALK.samStairs.x - 0.25, -0.14, z1 + 0.62]} mat={floorMat(2.9, 1.4)} cast={false} />
    </StaticBatch>
  );
}

/** The courtyard between the two rows: beds of raked sand with stones, moss, small maples and a pond. */
function Courtyard() {
  const beds = [-14, -7, 0, 7, 14];
  return (
    <>
      <StaticBatch>
        {beds.map((x, i) => (
          <group key={x} position={[x, 0, -5.25]}>
            <Box size={[5.4, 0.14, 1.9]} at={[0, 0.07, 0]} mat={woodDark()} />
            <Box size={[5.28, 0.02, 1.78]} at={[0, 0.145, 0]} mat={sandMat()} cast={false} />
            {i !== 2 && (
              <>
                <mesh geometry={ROCK} position={[-1.5, 0.3, 0.2]} scale={[0.3, 0.26, 0.24]} rotation={[0.2, i, 0]} material={matte(INK.stoneDark, { folded: true })} castShadow />
                <mesh geometry={ROCK} position={[-0.95, 0.21, -0.3]} scale={[0.15, 0.11, 0.14]} rotation={[0, i * 2, 0.3]} material={matte(INK.stoneDark, { folded: true })} castShadow />
                <mesh geometry={BLOB} position={[1.6, 0.16, 0.25]} scale={[0.5, 0.08, 0.34]} material={paper(INK.moss, { folded: true })} />
                <mesh geometry={BLOB} position={[-1.9, 0.16, -0.4]} scale={[0.4, 0.07, 0.26]} material={paper(INK.moss, { folded: true })} />
              </>
            )}
            {i % 2 === 0 && i !== 2 && <StoneLantern at={[2.1, 0.14, -0.4]} scale={0.6} />}
          </group>
        ))}
        {/* stepping stones across the courtyard paths */}
        {[-10.5, -3.5, 3.5, 10.5].flatMap((x) =>
          [-4.55, -5.15].map((z, k) => (
            <mesh key={`${x}:${z}`} geometry={ROCK} position={[x + (k - 1) * 0.12, 0.02, z]} scale={[0.34, 0.035, 0.28]} rotation={[0, k * 1.3, 0]} material={matte(INK.stone, { folded: true })} receiveShadow />
          )),
        )}
      </StaticBatch>
      {/* the pond in the middle bed, seen through the reception window */}
      <KoiPond at={[-0.9, 0.16, -5.25]} scale={0.5} />
      <SeasonTree at={[1.7, 0.14, -5.3]} scale={0.62} seed={21} />
      <SeasonTree at={[-7, 0.14, -5.3]} scale={0.55} seed={22} />
      <SeasonTree at={[7.4, 0.14, -5.2]} scale={0.55} seed={23} />
      <Fern at={[-15.8, 0.16, -4.8]} scale={0.7} seed={24} />
      <Fern at={[15.6, 0.16, -5.6]} scale={0.7} seed={25} />
      <Fern at={[0.3, 0.16, -4.6]} scale={0.55} seed={26} />
    </>
  );
}

const PICK = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });

export interface BuildingProps {
  accents: Record<AgentId, string>;
  bonsaiGrowth: number;
  hanaAlert: HanaAlert;
  /** A room's floor was clicked. */
  onPickRoom: (id: AgentId) => void;
}

/** The whole studio: ten rooms on their decks, around the courtyard. */
export const Building = memo(function Building({ accents, bonsaiGrowth, hanaAlert, onPickRoom }: BuildingProps) {
  const pickers = useMemo(
    () =>
      ROOMS.map((r) => ({
        id: r.id,
        at: [r.x, r.floor + 0.03, r.z] as [number, number, number],
        size: [r.w - 0.2, r.d - 0.2] as [number, number],
      })),
    [],
  );
  const over = (on: boolean) => (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    document.body.style.cursor = on ? "pointer" : "";
  };
  return (
    <group>
      <Decks />
      <Courtyard />
      {ROOMS.map((r) => (
        <group key={r.id} position={[r.x, r.floor, r.z]}>
          {r.id === "maya" && <Reception accent={accents.maya} bonsaiGrowth={bonsaiGrowth} />}
          {r.id === "arjun" && <AnalysisRoom room={r} accent={accents.arjun} />}
          {r.id === "lena" && <ArchitectureStudio room={r} accent={accents.lena} />}
          {r.id === "kai" && <BuildWorkshop room={r} accent={accents.kai} />}
          {r.id === "rosa" && <TestingLab room={r} accent={accents.rosa} />}
          {r.id === "omar" && <SecurityRoom room={r} accent={accents.omar} />}
          {r.id === "priya" && <Library room={r} accent={accents.priya} />}
          {r.id === "leo" && <ProposalRoom room={r} accent={accents.leo} />}
          {r.id === "sam" && <ManagersOffice room={r} accent={accents.sam} />}
          {r.id === "hana" && <RepairWorkshop room={r} accent={accents.hana} alert={hanaAlert} />}
        </group>
      ))}
      {/* invisible floor plates: click a room to walk up to it */}
      {pickers.map((p) => (
        <mesh
          key={p.id}
          position={p.at}
          rotation={[-Math.PI / 2, 0, 0]}
          material={PICK}
          onClick={(e) => {
            e.stopPropagation();
            onPickRoom(p.id);
          }}
          onPointerOver={over(true)}
          onPointerOut={over(false)}
        >
          <planeGeometry args={p.size} />
        </mesh>
      ))}
    </group>
  );
});
