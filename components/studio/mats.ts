import * as THREE from "three";
import { INK, dataGlassTexture, mossTexture, plankTexture, sandTexture, seeded, tatamiTexture } from "./paper";

/** Materials and wall panels that every room shares. Each is made once. */

const cache = new Map<string, unknown>();
function once<T>(key: string, make: () => T): T {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key) as T;
}

/** Clear glass: windows and low partitions. */
export const glassMat = () =>
  once("glass", () => new THREE.MeshStandardMaterial({ color: "#cfe9ee", transparent: true, opacity: 0.16, roughness: 0.08, metalness: 0.1, depthWrite: false, side: THREE.DoubleSide }));

/** Glass with softly glowing data lines: where "Japanese" meets "tech". */
export const dataGlassMat = () =>
  once("dataglass", () => new THREE.MeshStandardMaterial({ map: dataGlassTexture(), emissiveMap: dataGlassTexture(), emissive: "#8fe3d0", emissiveIntensity: 1.1, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide, roughness: 0.3 }));

export const mossMat = () => once("moss", () => new THREE.MeshStandardMaterial({ map: mossTexture(), bumpMap: mossTexture(), bumpScale: 1.2, color: "#ffffff", roughness: 1 }));
export const tatamiMat = () => once("tatami", () => new THREE.MeshStandardMaterial({ map: tatamiTexture(), color: "#ffffff", roughness: 0.95 }));
export const sandMat = () => once("sand", () => new THREE.MeshStandardMaterial({ map: sandTexture(), color: "#ffffff", roughness: 1 }));

/** Wooden floor for a slab of w by d metres: the planks keep the same size on every slab. */
export function floorMat(w: number, d: number): THREE.MeshStandardMaterial {
  return once(`floor:${w.toFixed(1)}:${d.toFixed(1)}`, () => {
    const tex = plankTexture().clone();
    tex.needsUpdate = true;
    tex.repeat.set(w / 3.6, d / 1.1);
    return new THREE.MeshStandardMaterial({ map: tex, color: "#ffffff", roughness: 0.62 });
  });
}

export type PanelKind = "jobs" | "cost" | "checks" | "shield" | "runs" | "blueprint" | "blueprint2" | "bars" | "notes" | "agenda";

/** Wall panels drawn in code: sample screens and paper sheets. Purely decorative until Phase B. */
export function panelTexture(kind: PanelKind): THREE.CanvasTexture {
  return once(`panel:${kind}`, () => {
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 200;
    const g = c.getContext("2d")!;
    const rnd = seeded(kind.length * 17 + kind.charCodeAt(0));
    const dark = kind !== "blueprint" && kind !== "blueprint2" && kind !== "notes" && kind !== "agenda";
    g.fillStyle = kind.startsWith("blueprint") ? "#2a4f8f" : dark ? "#0e1c24" : "#fbf4e6";
    g.fillRect(0, 0, 320, 200);
    g.lineCap = "round";
    const text = (s: string, x: number, y: number, size = 15, color = "rgba(214,240,232,0.92)", weight = 600) => {
      g.fillStyle = color;
      g.font = `${weight} ${size}px 'Segoe UI', system-ui, sans-serif`;
      g.fillText(s, x, y);
    };
    if (kind === "jobs") {
      text("Active jobs", 16, 28, 16);
      ["Booking confirmations", "Invoice reminders", "Inbox sorter"].forEach((name, i) => {
        const y = 62 + i * 44;
        g.fillStyle = ["#8fe3d0", "#ffd27a", "#f2a3b8"][i];
        g.beginPath();
        g.roundRect(16, y - 14, 8, 26, 4);
        g.fill();
        text(name, 34, y, 14, "rgba(230,245,240,0.95)", 500);
        g.fillStyle = "rgba(143,227,208,0.22)";
        g.beginPath();
        g.roundRect(34, y + 8, 250, 6, 3);
        g.fill();
        g.fillStyle = "#8fe3d0";
        g.beginPath();
        g.roundRect(34, y + 8, 250 * [0.72, 0.4, 0.9][i], 6, 3);
        g.fill();
      });
    } else if (kind === "cost") {
      text("Cost so far", 16, 28, 16);
      text("$0.42", 16, 84, 44, "#ffd27a", 700);
      text("of $2.00 cap", 18, 110, 14, "rgba(214,240,232,0.7)", 500);
      for (let i = 0; i < 9; i++) {
        g.fillStyle = i < 7 ? "#8fe3d0" : "rgba(143,227,208,0.25)";
        g.fillRect(18 + i * 32, 176 - (18 + rnd() * 34), 20, 60);
      }
    } else if (kind === "checks") {
      text("Checks", 16, 28, 16);
      ["Valid JSON", "Catalog nodes", "Connections", "No secrets", "Error handling"].forEach((name, i) => {
        const y = 58 + i * 28;
        g.strokeStyle = i === 3 ? "#ffd27a" : "#7fe6b0";
        g.lineWidth = 3.5;
        g.beginPath();
        g.moveTo(18, y - 5);
        g.lineTo(24, y + 1);
        g.lineTo(34, y - 10);
        g.stroke();
        text(name, 48, y, 14, "rgba(230,245,240,0.92)", 500);
      });
    } else if (kind === "shield") {
      g.fillStyle = "rgba(143,227,208,0.16)";
      g.strokeStyle = "#8fe3d0";
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(160, 28);
      g.lineTo(226, 52);
      g.lineTo(220, 116);
      g.quadraticCurveTo(204, 158, 160, 176);
      g.quadraticCurveTo(116, 158, 100, 116);
      g.lineTo(94, 52);
      g.closePath();
      g.fill();
      g.stroke();
      g.strokeStyle = "#7fe6b0";
      g.lineWidth = 9;
      g.beginPath();
      g.moveTo(134, 104);
      g.lineTo(154, 124);
      g.lineTo(190, 80);
      g.stroke();
    } else if (kind === "runs") {
      text("Recent n8n runs", 16, 28, 16);
      for (let i = 0; i < 6; i++) {
        const y = 52 + i * 24;
        g.fillStyle = i === 2 ? "#ffd27a" : "#7fe6b0";
        g.beginPath();
        g.arc(24, y, 6, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "rgba(214,240,232,0.75)";
        g.fillRect(42, y - 3, 110 + rnd() * 120, 6);
      }
    } else if (kind === "bars") {
      text("Time saved per week", 16, 28, 15);
      for (let i = 0; i < 7; i++) {
        const h = 30 + rnd() * 100;
        g.fillStyle = ["#8fe3d0", "#f2a3b8", "#ffd27a", "#b7a6ff"][i % 4];
        g.beginPath();
        g.roundRect(24 + i * 40, 184 - h, 26, h, 5);
        g.fill();
      }
    } else if (kind.startsWith("blueprint")) {
      g.strokeStyle = "rgba(255,255,255,0.16)";
      g.lineWidth = 1;
      for (let x = 0; x < 320; x += 20) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 200); g.stroke(); }
      for (let y = 0; y < 200; y += 20) { g.beginPath(); g.moveTo(0, y); g.lineTo(320, y); g.stroke(); }
      g.strokeStyle = "rgba(255,255,255,0.92)";
      g.lineWidth = 2.5;
      const boxes: [number, number][] = kind === "blueprint" ? [[40, 100], [120, 54], [120, 146], [208, 100], [284, 100]] : [[36, 60], [36, 140], [130, 100], [220, 60], [220, 140], [290, 100]];
      const links = kind === "blueprint" ? [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4]] : [[0, 2], [1, 2], [2, 3], [2, 4], [3, 5], [4, 5]];
      for (const [a, b] of links) {
        g.beginPath();
        g.moveTo(boxes[a][0] + 22, boxes[a][1]);
        g.bezierCurveTo((boxes[a][0] + boxes[b][0]) / 2 + 10, boxes[a][1], (boxes[a][0] + boxes[b][0]) / 2 - 10, boxes[b][1], boxes[b][0] - 22, boxes[b][1]);
        g.stroke();
      }
      for (const [x, y] of boxes) {
        g.fillStyle = "#2a4f8f";
        g.beginPath();
        g.roundRect(x - 22, y - 15, 44, 30, 6);
        g.fill();
        g.stroke();
      }
    } else if (kind === "notes") {
      const colors = ["#ffd27a", "#f2a3b8", "#b7e3a8", "#a9c8f5"];
      for (let i = 0; i < 12; i++) {
        const x = 18 + (i % 4) * 74 + rnd() * 6;
        const y = 16 + Math.floor(i / 4) * 60 + rnd() * 6;
        g.fillStyle = colors[Math.floor(rnd() * 4)];
        g.fillRect(x, y, 58, 46);
        g.fillStyle = "rgba(42,42,51,0.45)";
        for (let k = 0; k < 3; k++) g.fillRect(x + 7, y + 10 + k * 10, 26 + rnd() * 18, 3);
      }
    } else {
      text("Proposal", 22, 40, 24, INK.ink, 700);
      g.fillStyle = "#c9a227";
      g.fillRect(22, 52, 70, 4);
      for (let i = 0; i < 5; i++) {
        g.fillStyle = "rgba(42,42,51,0.5)";
        g.fillRect(22, 78 + i * 22, 150 + rnd() * 120, 5);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  });
}

/** A lit screen showing one of the panels. */
export const screenMat = (kind: PanelKind) =>
  once(`screenmat:${kind}`, () => new THREE.MeshStandardMaterial({ map: panelTexture(kind), emissiveMap: panelTexture(kind), emissive: "#ffffff", emissiveIntensity: 0.62, roughness: 0.6 }));

/** A sheet of paper showing one of the panels (blueprints, sticky notes). */
export const sheetMat = (kind: PanelKind) => once(`sheetmat:${kind}`, () => new THREE.MeshStandardMaterial({ map: panelTexture(kind), roughness: 0.92, side: THREE.DoubleSide }));
