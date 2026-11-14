"use client";

import Link from "next/link";
import { OFFICE_VIEW_LABEL, type OfficeViewPref } from "@/lib/office-view";
import { useOfficeViewPref } from "./OfficeViewGate";

const ORDER: OfficeViewPref[] = ["2d", "3d", "auto"];

/**
 * Settings card (on the 2D office's Settings page): which office the app opens in, and one click to the other.
 * The classic 2D office is the default. The choice is kept in this browser.
 */
export function OfficeViewCard() {
  const { pref, choose, note } = useOfficeViewPref();
  return (
    <section className="rounded-2xl border border-line bg-panel p-5">
      <h2 className="font-semibold">Office view</h2>
      <p className="mb-3 text-sm text-muted">Which office the app opens in. Both do the same job; the 2D office is lighter on older computers.</p>
      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Office view">
        {ORDER.map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={pref === p}
            onClick={() => choose(p)}
            className={`rounded-xl border p-3 text-left text-sm ${pref === p ? "border-accent bg-accent-soft" : "border-line hover:bg-black/[0.03]"}`}
          >
            <span className="font-medium">{OFFICE_VIEW_LABEL[p].title}</span>
            {pref === p && <span className="ml-2 rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-white">in use</span>}
            <span className="mt-1 block text-xs text-muted">{OFFICE_VIEW_LABEL[p].about}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <Link href="/?view=2d" className="rounded-lg border border-line bg-panel px-3 py-1 hover:bg-black/[0.03]">
          Open the 2D office
        </Link>
        <Link href="/preview/office" className="rounded-lg border border-line bg-panel px-3 py-1 hover:bg-black/[0.03]">
          Open the 3D office
        </Link>
      </p>
      {note && <p className="mt-3 text-xs text-muted">{note}</p>}
    </section>
  );
}
