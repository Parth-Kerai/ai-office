"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { detectDeviceCaps, slowDeviceReason } from "@/lib/office-view";

/**
 * Settings card: which office is in use, and one click to the other.
 * While the 3D office is a preview, the classic 2D office stays the office you work in.
 */
export function OfficeViewCard() {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const caps = detectDeviceCaps();
    if (!caps.webgl) setNote("This browser cannot show 3D (WebGL is off). The 2D office is not affected.");
    else {
      const slow = slowDeviceReason(caps);
      setNote(slow ? `The 3D office may be slow here, because ${slow}. It offers the 2D office by itself when that happens.` : "This computer can show the 3D office.");
    }
  }, []);
  return (
    <section className="rounded-2xl border border-line bg-panel p-5">
      <h2 className="font-semibold">Office view</h2>
      <p className="mb-3 text-sm text-muted">How the office is drawn. Both do the same job; the 2D office is lighter on older computers.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-xl border border-accent bg-accent-soft p-3 text-sm">
          <span className="font-medium">Classic 2D office</span>
          <span className="ml-2 rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-white">in use</span>
          <span className="mt-1 block text-xs text-muted">The office you work in today.</span>
          <Link href="/" className="mt-2 inline-block rounded-lg border border-line bg-panel px-3 py-1 text-sm hover:bg-black/[0.03]">
            Open the 2D office
          </Link>
        </div>
        <div className="rounded-xl border border-line p-3 text-sm">
          <span className="font-medium">3D office</span>
          <span className="ml-2 rounded-md bg-black/[0.06] px-1.5 py-0.5 text-xs font-medium">preview</span>
          <span className="mt-1 block text-xs text-muted">Ten rooms in a Japanese studio. Sample data only for now: nothing is sent or saved.</span>
          <Link href="/preview/office" className="mt-2 inline-block rounded-lg border border-line bg-panel px-3 py-1 text-sm hover:bg-black/[0.03]">
            Open the 3D preview
          </Link>
        </div>
      </div>
      {note && <p className="mt-3 text-xs text-muted">{note}</p>}
    </section>
  );
}
