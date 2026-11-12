import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Native module: load from node_modules at runtime instead of bundling.
  serverExternalPackages: ["better-sqlite3"],
  poweredByHeader: false,
  devIndicators: false,
  // A stray package-lock.json exists in the user folder; pin the project root.
  turbopack: { root: import.meta.dirname },
};

export default nextConfig;
