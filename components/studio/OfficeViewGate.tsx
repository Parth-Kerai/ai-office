"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  detectDeviceCaps, readFailedThisSession, readOfficeViewPref, readSlowThisSession, slowDeviceReason, startsIn3d, subscribeOfficeViewPref,
  writeOfficeViewPref, type OfficeViewPref,
} from "@/lib/office-view";

/**
 * On the app's first address ("/"): if the owner chose the 3D office (or Automatic) in Settings, and this
 * computer can show it, go there. With the default choice, the classic 2D office, this does nothing at all.
 * `/?view=2d` always shows the 2D office, whatever the choice: that is where the 3D office's "2D office"
 * button leads.
 */
export function OfficeViewGate() {
  const router = useRouter();
  useEffect(() => {
    const pref = readOfficeViewPref();
    if (pref === "2d") return;
    const askedFor2d = new URLSearchParams(window.location.search).get("view") === "2d";
    if (startsIn3d(pref, detectDeviceCaps(), { slowThisSession: readSlowThisSession(), failed: readFailedThisSession(), askedFor2d })) router.replace("/preview/office");
  }, [router]);
  return null;
}

/** The owner's choice of office, kept in this browser, with a line about what this computer can do. */
export function useOfficeViewPref(): { pref: OfficeViewPref; choose: (pref: OfficeViewPref) => void; note: string | null } {
  const [pref, setPref] = useState<OfficeViewPref>("2d");
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setPref(readOfficeViewPref());
    read();
    const caps = detectDeviceCaps();
    if (!caps.webgl) setNote("This browser cannot show 3D (WebGL is off), so the 2D office is used whatever is chosen here.");
    else {
      const slow = slowDeviceReason(caps);
      setNote(slow ? `The 3D office may be slow here, because ${slow}. With “Automatic” the 2D office is used by itself.` : "This computer can show the 3D office.");
    }
    return subscribeOfficeViewPref(read);
  }, []);
  return { pref, choose: writeOfficeViewPref, note };
}
