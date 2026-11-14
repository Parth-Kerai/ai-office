import * as THREE from "three";
import { AGENTS } from "@/config/agents";
import type { SceneFeed } from "@/lib/studio/live";
import { RUN_STATE_LABEL, whenLabel, type RunState } from "@/lib/studio/runs";

/**
 * The wall screens that show what is really going on: the jobs, the cost of the job in focus,
 * Hana's watch over n8n, the newest n8n runs, the steps Kai has built, and what everyone is doing.
 * Each is a small picture drawn in code and redrawn whenever the feed changes.
 */

export type LiveKind = "live-jobs" | "live-cost" | "live-watch" | "live-runs" | "live-nodes" | "live-team";
export const LIVE_KINDS: LiveKind[] = ["live-jobs", "live-cost", "live-watch", "live-runs", "live-nodes", "live-team"];

interface Screen {
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  mat: THREE.MeshStandardMaterial;
}
const screens = new Map<LiveKind, Screen>();
const W = 480;
const H = 300;

function screen(kind: LiveKind): Screen {
  let s = screens.get(kind);
  if (!s) {
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext("2d")!;
    g.fillStyle = "#0e1c24";
    g.fillRect(0, 0, W, H);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: "#ffffff", emissiveIntensity: 0.62, roughness: 0.6 });
    s = { canvas, g, tex, mat };
    screens.set(kind, s);
  }
  return s;
}

/** The lit material of a live screen. All screens of one kind share it. */
export const liveScreenMat = (kind: LiveKind) => screen(kind).mat;

const INK = { text: "rgba(232,246,240,0.96)", dim: "rgba(200,232,224,0.62)", line: "rgba(143,227,208,0.22)", teal: "#8fe3d0", gold: "#ffd27a", pink: "#f2a3b8", green: "#7fe6b0", red: "#ff8a78", violet: "#b7a6ff" };
const FONT = "'Segoe UI', system-ui, sans-serif";

function begin(kind: LiveKind, title: string, tag: string): CanvasRenderingContext2D {
  const { g } = screen(kind);
  g.fillStyle = "#0e1c24";
  g.fillRect(0, 0, W, H);
  g.textBaseline = "alphabetic";
  g.textAlign = "left";
  g.fillStyle = INK.text;
  g.font = `600 24px ${FONT}`;
  g.fillText(title, 22, 40);
  g.textAlign = "right";
  g.fillStyle = INK.dim;
  g.font = `500 15px ${FONT}`;
  g.fillText(tag, W - 22, 38);
  g.textAlign = "left";
  g.fillStyle = INK.line;
  g.fillRect(22, 54, W - 44, 2);
  return g;
}
const fit = (g: CanvasRenderingContext2D, text: string, max: number) => {
  if (g.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 3 && g.measureText(t + "…").width > max) t = t.slice(0, -1);
  return t.trimEnd() + "…";
};
const money = (n: number) => `$${n.toFixed(2)}`;
const hanaCounts = (h: SceneFeed["hana"]) => `${h.red} live · ${h.amber} ${h.amber === 1 ? "warning" : "warnings"}`;
function clock(iso: string | null): string {
  if (!iso) return "not yet";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "not yet" : new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit", hour12: true }).format(d).toLowerCase();
}

/** Redraws every live screen from the feed. Cheap: six small pictures, only when something changed. */
export function drawLiveScreens(feed: SceneFeed): void {
  const tag = feed.mode === "live" ? "live" : "sample";

  // ----- the jobs, on Sam's wall -----
  let g = begin("live-jobs", "Jobs", tag);
  if (feed.jobs.length === 0) {
    g.fillStyle = INK.dim;
    g.font = `500 20px ${FONT}`;
    g.fillText("No jobs yet.", 22, 110);
    g.fillText("Tell Maya what a client needs.", 22, 140);
  }
  g.fillStyle = INK.dim;
  g.font = `500 14px ${FONT}`;
  g.textAlign = "right";
  g.fillText(feed.jobs.length > 4 ? `and ${feed.jobs.length - 4} more · click to open` : "click to open", W - 22, H - 12);
  g.textAlign = "left";
  feed.jobs.slice(0, 4).forEach((job, i) => {
    const y = 90 + i * 50;
    g.fillStyle = job.active ? INK.gold : job.done ? INK.green : INK.teal;
    g.beginPath();
    g.roundRect(22, y - 20, 8, 40, 4);
    g.fill();
    g.fillStyle = INK.text;
    g.font = `${job.active ? 600 : 500} 20px ${FONT}`;
    g.fillText(fit(g, job.title, 250), 42, y - 2);
    g.fillStyle = INK.dim;
    g.font = `500 15px ${FONT}`;
    g.fillText(fit(g, `${job.client} · ${job.stageLabel}`, 410), 42, y + 18);
    g.fillStyle = INK.line;
    g.beginPath();
    g.roundRect(310, y - 14, 148, 8, 4);
    g.fill();
    g.fillStyle = job.done ? INK.green : INK.teal;
    g.beginPath();
    g.roundRect(310, y - 14, Math.max(8, 148 * job.progress), 8, 4);
    g.fill();
  });

  // ----- the cost of the job in focus -----
  g = begin("live-cost", "Cost so far", tag);
  if (!feed.job) {
    g.fillStyle = INK.dim;
    g.font = `500 20px ${FONT}`;
    g.fillText("No job in focus.", 22, 110);
  } else {
    const part = feed.job.cap > 0 ? Math.min(1, feed.job.cost / feed.job.cap) : 0;
    g.fillStyle = part > 0.85 ? INK.red : INK.gold;
    g.font = `700 76px ${FONT}`;
    g.fillText(money(feed.job.cost), 22, 150);
    g.fillStyle = INK.dim;
    g.font = `500 20px ${FONT}`;
    g.fillText(`of the ${money(feed.job.cap)} cap${feed.job.paused ? " · paused" : ""}`, 24, 184);
    g.fillStyle = INK.line;
    g.beginPath();
    g.roundRect(22, 208, W - 44, 16, 8);
    g.fill();
    g.fillStyle = part > 0.85 ? INK.red : INK.teal;
    g.beginPath();
    g.roundRect(22, 208, Math.max(16, (W - 44) * part), 16, 8);
    g.fill();
    g.fillStyle = INK.text;
    g.font = `500 18px ${FONT}`;
    g.fillText(fit(g, `${feed.job.title} · ${feed.job.stageLabel}`, W - 44), 22, 262);
  }

  // ----- Hana's watch over n8n -----
  g = begin("live-watch", "n8n watch", tag);
  const colour = feed.hana.alert === "red" ? INK.red : feed.hana.alert === "amber" ? INK.gold : INK.green;
  g.fillStyle = colour;
  g.beginPath();
  g.arc(40, 96, 16, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = INK.text;
  g.font = `600 24px ${FONT}`;
  g.fillText(feed.hana.alert === "clear" ? "All clear" : hanaCounts(feed.hana), 70, 104);
  g.fillStyle = INK.dim;
  g.font = `500 16px ${FONT}`;
  g.fillText(`Last check: ${clock(feed.hana.lastCheck)}${feed.hana.watching ? ` · ${feed.hana.watching} office workflows` : ""}`, 22, 140);
  feed.hana.lines.slice(0, 4).forEach((line, i) => {
    g.fillStyle = colour;
    g.beginPath();
    g.arc(30, 172 + i * 30, 5, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = INK.text;
    g.font = `500 16px ${FONT}`;
    g.fillText(fit(g, line, W - 70), 46, 178 + i * 30);
  });
  if (feed.hana.lines.length === 0) {
    g.fillStyle = INK.dim;
    g.fillText("No open problems in your workflows.", 22, 178);
  }

  // ----- the newest runs in n8n, with Hana's light underneath -----
  g = begin("live-runs", "Recent n8n runs", tag);
  const now = new Date();
  const stateInk: Record<RunState, string> = { ok: INK.green, failed: INK.red, running: INK.gold, waiting: INK.gold, stopped: INK.dim, unknown: INK.dim };
  feed.n8nRuns.list.slice(0, 6).forEach((run, i) => {
    const y = 86 + i * 31;
    g.fillStyle = stateInk[run.state];
    g.beginPath();
    g.arc(31, y - 5, 6, 0, Math.PI * 2);
    g.fill();
    // on the right: what n8n says about the run, and when it started
    g.font = `500 14px ${FONT}`;
    g.textAlign = "right";
    g.fillStyle = run.state === "failed" ? INK.red : INK.dim;
    const side = `${RUN_STATE_LABEL[run.state]}${run.manual ? " (by hand)" : ""} · ${whenLabel(run.startedAt, now)}`;
    g.fillText(side, W - 22, y);
    const sideW = g.measureText(side).width;
    g.textAlign = "left";
    g.fillStyle = INK.text;
    g.font = `500 16px ${FONT}`;
    g.fillText(fit(g, run.workflow, W - 22 - sideW - 14 - 48), 48, y);
  });
  if (feed.n8nRuns.list.length === 0) {
    g.fillStyle = INK.dim;
    g.font = `500 20px ${FONT}`;
    g.fillText(feed.n8nRuns.note ? "The runs could not be read." : feed.mode === "live" ? "No runs in your n8n yet." : "No runs.", 22, 110);
    if (feed.n8nRuns.note) {
      g.font = `500 15px ${FONT}`;
      g.fillText(fit(g, feed.n8nRuns.note, W - 44), 22, 140);
    }
  }
  g.fillStyle = INK.line;
  g.fillRect(22, H - 40, W - 44, 2);
  if (feed.n8nRuns.note && feed.n8nRuns.list.length > 0) {
    g.fillStyle = INK.red;
    g.font = `500 14px ${FONT}`;
    g.fillText(fit(g, `Not up to date: ${feed.n8nRuns.note}`, W - 44), 22, H - 16);
  } else {
    g.fillStyle = colour;
    g.beginPath();
    g.arc(30, H - 21, 6, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = INK.dim;
    g.font = `500 14px ${FONT}`;
    g.fillText(fit(g, `Hana: ${feed.hana.alert === "clear" ? "all clear" : hanaCounts(feed.hana)} · last check ${clock(feed.hana.lastCheck)}`, W - 70), 46, H - 16);
  }

  // ----- the steps Kai has built -----
  g = begin("live-nodes", "Workflow steps", tag);
  if (feed.nodes.length === 0) {
    g.fillStyle = INK.dim;
    g.font = `500 20px ${FONT}`;
    g.fillText("Nothing built yet.", 22, 110);
    g.fillText("Kai's steps appear here as he builds.", 22, 140);
  } else {
    const nodes = feed.nodes.slice(0, 12);
    const cols = nodes.length <= 6 ? 3 : 4;
    const bw = (W - 44 - (cols - 1) * 22) / cols;
    const bh = nodes.length <= 6 ? 62 : 44;
    const tints = [INK.gold, INK.teal, INK.pink, INK.teal, INK.violet, INK.green];
    const at = (i: number) => ({ x: 22 + (i % cols) * (bw + 22), y: 78 + Math.floor(i / cols) * (bh + 26) });
    g.strokeStyle = "rgba(143,227,208,0.7)";
    g.lineWidth = 3;
    nodes.forEach((_, i) => {
      if (i === 0) return;
      const a = at(i - 1);
      const b = at(i);
      g.beginPath();
      if (a.y === b.y) {
        g.moveTo(a.x + bw, a.y + bh / 2);
        g.lineTo(b.x, b.y + bh / 2);
      } else {
        g.moveTo(a.x + bw / 2, a.y + bh);
        g.bezierCurveTo(a.x + bw / 2, a.y + bh + 18, b.x + bw / 2, b.y - 18, b.x + bw / 2, b.y);
      }
      g.stroke();
    });
    nodes.forEach((name, i) => {
      const p = at(i);
      g.fillStyle = tints[i % tints.length];
      g.beginPath();
      g.roundRect(p.x, p.y, bw, bh, 10);
      g.fill();
      g.fillStyle = "#12222b";
      g.font = `600 ${nodes.length <= 6 ? 16 : 13}px ${FONT}`;
      g.textAlign = "center";
      g.fillText(fit(g, name, bw - 12), p.x + bw / 2, p.y + bh / 2 + 5);
      g.textAlign = "left";
    });
    if (feed.nodes.length > nodes.length) {
      g.fillStyle = INK.dim;
      g.font = `500 15px ${FONT}`;
      g.fillText(`and ${feed.nodes.length - nodes.length} more`, 22, H - 14);
    }
  }

  // ----- what everyone is doing, in the reception -----
  g = begin("live-team", "The team", tag);
  AGENTS.forEach((a, i) => {
    const x = 22 + (i % 2) * 226;
    const y = 86 + Math.floor(i / 2) * 42;
    const mood = feed.moods[a.id];
    g.fillStyle = feed.waiting.includes(a.id) ? INK.gold : mood === "problem" ? INK.red : mood === "working" ? INK.gold : mood === "done" ? INK.green : "rgba(200,232,224,0.4)";
    g.beginPath();
    g.arc(x + 9, y - 6, 8, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = INK.text;
    g.font = `600 17px ${FONT}`;
    g.fillText(a.name, x + 26, y - 4);
    g.fillStyle = INK.dim;
    g.font = `500 13px ${FONT}`;
    g.fillText(fit(g, feed.says[a.id], 196), x + 26, y + 13);
  });

  for (const kind of LIVE_KINDS) screen(kind).tex.needsUpdate = true;
}
