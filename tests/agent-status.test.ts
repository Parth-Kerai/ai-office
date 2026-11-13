import { describe, expect, it } from "vitest";
import { AGENTS, AGENT_STATUSES } from "@/config/agents";
import { demoStatuses, deriveStatuses } from "@/lib/agent-status";

describe("agent roster", () => {
  it("has the ten agents (Hana, the Fixer, is the 10th) with unique ids and in-bounds desk positions", () => {
    expect(AGENTS.map((a) => a.id)).toEqual(["maya", "arjun", "lena", "kai", "rosa", "omar", "priya", "leo", "sam", "hana"]);
    // No two desks overlap.
    const spots = AGENTS.map((a) => `${a.desk.x},${a.desk.y}`);
    expect(new Set(spots).size).toBe(AGENTS.length);
    for (const a of AGENTS) {
      expect(a.desk.x).toBeGreaterThan(0);
      expect(a.desk.x).toBeLessThan(100);
      expect(a.desk.y).toBeGreaterThan(0);
      expect(a.desk.y).toBeLessThan(100);
    }
  });
});

describe("deriveStatuses", () => {
  it("defaults everyone to idle", () => {
    const s = deriveStatuses([]);
    expect(Object.values(s).every((v) => v === "idle")).toBe(true);
  });

  it("uses each agent's most recent run", () => {
    const s = deriveStatuses([
      { agent_id: "kai", status: "error", started_at: "2026-01-01T10:00:00Z" },
      { agent_id: "kai", status: "thinking", started_at: "2026-01-01T11:00:00Z" },
      { agent_id: "maya", status: "done", started_at: "2026-01-01T09:00:00Z" },
    ]);
    expect(s.kai).toBe("thinking");
    expect(s.maya).toBe("done");
    expect(s.rosa).toBe("idle");
  });

  it("ignores unknown agents and unknown statuses", () => {
    const s = deriveStatuses([
      { agent_id: "nobody", status: "done", started_at: "2026-01-01T09:00:00Z" },
      { agent_id: "leo", status: "dancing", started_at: "2026-01-01T09:00:00Z" },
    ]);
    expect(s.leo).toBe("idle");
    expect("nobody" in s).toBe(false);
  });
});

describe("demoStatuses", () => {
  it("shows every status at once", () => {
    const shown = new Set(Object.values(demoStatuses(0)));
    for (const st of AGENT_STATUSES) expect(shown.has(st)).toBe(true);
  });
});
