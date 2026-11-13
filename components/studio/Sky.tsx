"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mixHex, sunDiscDirection } from "@/lib/studio/clock";
import { useEnv } from "./env";
import { INK, seeded } from "./paper";

const SKY_RADIUS = 112;

/** Soft round glow, drawn once, used behind the sun and the moon. */
function haloTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,0.9)");
  grad.addColorStop(0.25, "rgba(255,255,255,0.35)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A band of paper-cut hills all around the garden. */
function hillBand(radius: number, base: number, height: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(radius, radius, 1, 96, 1, true);
  const rnd = seeded(seed);
  const phase = [rnd() * 6, rnd() * 6, rnd() * 6];
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i));
    const top = p.getY(i) > 0;
    const wave = 0.55 + 0.25 * Math.sin(a * 3 + phase[0]) + 0.14 * Math.sin(a * 7 + phase[1]) + 0.06 * Math.sin(a * 13 + phase[2]);
    p.setY(i, top ? base + height * wave : base - 2);
  }
  g.computeVertexNormals();
  return g;
}

/** The sky all around the office: colour, sun, moon, stars, paper clouds and layered hills. */
export function Sky() {
  const { light, sun, still } = useEnv();
  const clouds = useRef<THREE.Group>(null);

  const dome = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        toneMapped: false,
        uniforms: { top: { value: new THREE.Color() }, horizon: { value: new THREE.Color() } },
        vertexShader: "varying float h; void main(){ h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
        fragmentShader:
          "uniform vec3 top; uniform vec3 horizon; varying float h; void main(){ float t = pow(clamp(h * 1.25 + 0.04, 0.0, 1.0), 0.62); gl_FragColor = vec4(mix(horizon, top, t), 1.0); \n#include <colorspace_fragment>\n }",
      }),
    [],
  );
  const halo = useMemo(haloTexture, []);
  const stars = useMemo(() => {
    const rnd = seeded(99);
    const pts: number[] = [];
    for (let i = 0; i < 420; i++) {
      const a = rnd() * Math.PI * 2;
      const y = 0.08 + rnd() * 0.9;
      const r = Math.sqrt(1 - y * y);
      pts.push(Math.cos(a) * r * (SKY_RADIUS - 2), y * (SKY_RADIUS - 2), Math.sin(a) * r * (SKY_RADIUS - 2));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return g;
  }, []);
  const hills = useMemo(() => [hillBand(98, 0, 17, 5), hillBand(88, 0, 11.5, 8), hillBand(78, 0, 7, 13)], []);
  // Each band of hills fades into mist at its foot, like layers of an ink painting.
  const hillMats = useMemo(
    () =>
      [17, 11.5, 7].map(
        (top) =>
          new THREE.ShaderMaterial({
            side: THREE.BackSide,
            toneMapped: false,
            uniforms: { colour: { value: new THREE.Color() }, mist: { value: new THREE.Color() }, top: { value: top } },
            vertexShader: "varying float y; void main(){ y = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
            fragmentShader:
              "uniform vec3 colour; uniform vec3 mist; uniform float top; varying float y; void main(){ float t = smoothstep(-0.4, top * 0.85, y); gl_FragColor = vec4(mix(mist, colour, 0.18 + 0.82 * t), 1.0); \n#include <colorspace_fragment>\n }",
          }),
      ),
    [],
  );
  const cloudMat = useMemo(() => new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, opacity: 0.92, depthWrite: false }), []);
  const cloudShapes = useMemo(() => {
    const rnd = seeded(23);
    return Array.from({ length: 7 }, (_, i) => ({
      a: -2.6 + i * 0.75 + rnd() * 0.3,
      y: 26 + rnd() * 22,
      s: 3.0 + rnd() * 3.0,
      puffs: Array.from({ length: 5 }, (_, k) => ({ x: (k - 2) * 1.5 + rnd() * 0.6, y: rnd() * 0.7 - (Math.abs(k - 2) * 0.35), r: 1.3 + rnd() * 0.9 - Math.abs(k - 2) * 0.25 })),
    }));
  }, []);

  // Colours follow the light. Unlit pieces (hills, clouds) are tinted by hand so they darken at night.
  useEffect(() => {
    dome.uniforms.top.value.set(light.skyTop);
    dome.uniforms.horizon.value.set(light.skyHorizon);
    const dark = 1 - 0.78 * light.night;
    const tint = (base: string, toSky: number) => new THREE.Color(mixHex(base, light.skyHorizon, toSky)).multiplyScalar(dark);
    hillMats[0].uniforms.colour.value.copy(tint(INK.indigo, 0.66));
    hillMats[1].uniforms.colour.value.copy(tint("#55806a", 0.5));
    hillMats[2].uniforms.colour.value.copy(tint("#4a7a4a", 0.3));
    for (const m of hillMats) m.uniforms.mist.value.copy(tint("#ffffff", 0.82));
    cloudMat.color.copy(new THREE.Color(mixHex("#ffffff", light.skyHorizon, 0.32)).multiplyScalar(1 - 0.7 * light.night));
    cloudMat.opacity = 0.92 - 0.45 * light.night;
  }, [light, dome, hillMats, cloudMat]);

  useFrame((_, dt) => {
    if (clouds.current && !still) clouds.current.rotation.y += dt * 0.004;
  });

  const sunDir = sunDiscDirection(sun);
  const sunUp = THREE.MathUtils.smoothstep(sun.elevation, -4, 2);
  const moon = light.night;

  return (
    <group>
      <mesh material={dome} renderOrder={-10}>
        <sphereGeometry args={[SKY_RADIUS, 32, 16]} />
      </mesh>

      <points geometry={stars} renderOrder={-9}>
        <pointsMaterial size={1.7} sizeAttenuation={false} color="#fff7e6" transparent opacity={light.stars * 0.95} depthWrite={false} toneMapped={false} />
      </points>

      {sunUp > 0.01 && (
        <group position={[sunDir[0] * 102, sunDir[1] * 102, sunDir[2] * 102]} renderOrder={-8}>
          <sprite scale={[38, 38, 1]}>
            <spriteMaterial map={halo} color={light.keyColor} transparent opacity={0.7 * sunUp} depthWrite={false} toneMapped={false} />
          </sprite>
          <sprite scale={[8, 8, 1]}>
            <spriteMaterial color={mixHex(light.keyColor, "#ffffff", 0.55)} transparent opacity={sunUp} depthWrite={false} toneMapped={false} />
          </sprite>
        </group>
      )}

      {moon > 0.02 && (
        <group position={[-40, 52, -80]} scale={1.9} renderOrder={-8}>
          <sprite scale={[15, 15, 1]}>
            <spriteMaterial map={halo} color="#b9c8ff" transparent opacity={0.5 * moon} depthWrite={false} toneMapped={false} />
          </sprite>
          <mesh>
            <circleGeometry args={[1.9, 40]} />
            <meshBasicMaterial color="#f4f1e2" transparent opacity={moon} toneMapped={false} depthWrite={false} />
          </mesh>
          {/* two soft "seas" so it reads as the moon, not a lamp */}
          <mesh position={[-0.5, 0.4, 0.01]}>
            <circleGeometry args={[0.55, 20]} />
            <meshBasicMaterial color="#d9d6c8" transparent opacity={0.55 * moon} toneMapped={false} depthWrite={false} />
          </mesh>
          <mesh position={[0.55, -0.45, 0.01]}>
            <circleGeometry args={[0.38, 20]} />
            <meshBasicMaterial color="#d9d6c8" transparent opacity={0.5 * moon} toneMapped={false} depthWrite={false} />
          </mesh>
        </group>
      )}

      <group ref={clouds}>
        {cloudShapes.map((c, i) => (
          <group key={i} position={[Math.sin(c.a) * 100, c.y, -Math.cos(c.a) * 100]} rotation={[0, -c.a, 0]} scale={c.s} renderOrder={-7}>
            {c.puffs.map((p, k) => (
              <mesh key={k} position={[p.x, p.y, 0]} material={cloudMat}>
                <circleGeometry args={[p.r, 20]} />
              </mesh>
            ))}
          </group>
        ))}
      </group>

      {hills.map((g, i) => (
        <mesh key={i} geometry={g} material={hillMats[i]} renderOrder={-6 + i} />
      ))}
    </group>
  );
}
