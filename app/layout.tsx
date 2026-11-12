import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AI Office",
  description: "Your AI automation agency's office",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
