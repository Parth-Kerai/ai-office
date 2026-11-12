"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { AGENT_STATUSES, AGENTS, type AgentId, type AgentStatus } from "@/config/agents";
import {
  chooseOfficeView,
  detectDeviceCaps,
  markSlowThisSession,
  readOfficeViewPref,
  readSlowThisSession,
  subscribeOfficeViewPref,
  type DeviceCaps,
  type OfficeViewPref,
} from "@/lib/office-view";
import { OfficeFloor } from "./OfficeFloor";

function OfficeLoading() {
  return (
    <div className="office3d flex aspect-[5/3] w-full min-w-[760px] items-center justify-center rounded-[18px] text-sm text-muted">
      Opening the office…
    </div>
  );
}

// three.js is only downloaded when the 3D office is actually shown.
const Office3D = dynamic(() => import("./office3d/Office3D"), { ssr: false, loading: OfficeLoading });

export function useOfficeViewPref(): OfficeViewPref {
  return useSyncExternalStore(subscribeOfficeViewPref, readOfficeViewPref, () => "auto" as const);
}

/**
 * Preview aid: open the office with `?demo` in the address to cycle every character through all
 * five statuses, without running a job. It only changes what is drawn.
 */
function useDemoStatuses(real: Record<AgentId, AgentStatus>): Record<AgentId, AgentStatus> {
  const [tick, setTick] = useState<number | null>(null);
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("demo")) return;
    setTick(0);
    const id = setInterval(() => setTick((n) => (n ?? 0) + 1), 3500);
    return () => clearInterval(id);
  }, []);
  if (tick === null) return real;
  return Object.fromEntries(
    AGENTS.map((a, i) => [a.id, AGENT_STATUSES[(i + tick) % AGENT_STATUSES.length]]),
  ) as Record<AgentId, AgentStatus>;
}

/** The office: 3D when the device can, the classic 2D floor otherwise (or when chosen in Settings). */
export function OfficeView({
  statuses,
  selected,
  onSelect,
}: {
  statuses: Record<AgentId, AgentStatus>;
  selected: AgentId | null;
  onSelect: (id: AgentId) => void;
}) {
  const pref = useOfficeViewPref();
  const [caps, setCaps] = useState<DeviceCaps | null>(null);
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = useDemoStatuses(statuses);

  useEffect(() => {
    setCaps(detectDeviceCaps());
    setSlow(readSlowThisSession());
  }, []);

  const onSlow = useCallback(() => {
    markSlowThisSession();
    setSlow(true);
  }, []);
  const onFailed = useCallback(() => setFailed("the 3D office could not start on this device"), []);

  if (!caps) return <OfficeLoading />;
  const choice = chooseOfficeView(pref, caps, { slowThisSession: slow, failed });

  if (choice.view === "3d") {
    return (
      <Office3D
        statuses={shown}
        selected={selected}
        onSelect={onSelect}
        onSlow={pref === "auto" ? onSlow : undefined}
        onFailed={onFailed}
      />
    );
  }
  return (
    <>
      <OfficeFloor statuses={shown} selected={selected} onSelect={onSelect} />
      {choice.fallbackReason && (
        <p className="mt-2 text-center text-xs text-muted" role="status">
          Showing the classic 2D office because {choice.fallbackReason}.{" "}
          <Link href="/settings" className="underline">
            Office view settings
          </Link>
        </p>
      )}
    </>
  );
}
