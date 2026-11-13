import type { Metadata } from "next";
import { Inter, Shippori_Mincho } from "next/font/google";
import { StudioPreview } from "@/components/studio/StudioPreview";
import "./studio.css";

// Both fonts are downloaded once when the app is built and then served by the app itself:
// the browser never asks another website for them.
const inter = Inter({ subsets: ["latin"], variable: "--st-font-ui", display: "swap" });
const display = Shippori_Mincho({ subsets: ["latin"], weight: ["600", "700"], variable: "--st-font-display", display: "swap" });

export const metadata: Metadata = {
  title: "AI Office: 3D office preview",
  description: "Preview of the new 3D office. Sample data only.",
};

/** Phase A preview of the 3D office. It shows sample data only and changes nothing. */
export default function OfficePreviewPage() {
  return (
    <div className={`${inter.variable} ${display.variable}`}>
      <StudioPreview />
    </div>
  );
}
