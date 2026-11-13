import type { Metadata } from "next";
import { StudioPreview } from "@/components/studio/StudioPreview";
import "./studio.css";

export const metadata: Metadata = {
  title: "AI Office: 3D office preview",
  description: "Preview of the new 3D office. Sample data only.",
};

/** Phase A preview of the 3D office. It shows sample data only and changes nothing. */
export default function OfficePreviewPage() {
  return <StudioPreview />;
}
