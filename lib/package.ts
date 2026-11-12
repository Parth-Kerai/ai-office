import { zipSync, type Zippable } from "fflate";
import fs from "node:fs";
import path from "node:path";
import { slugify } from "./db";
import { projectsRoot } from "./project-files";

/** The job's output folder, or null if nothing has been written yet. Never creates it. */
export function existingJobDir(clientSlug: string, jobId: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(clientSlug) || !/^[0-9a-f-]{36}$/.test(jobId)) return null;
  const dir = path.join(/*turbopackIgnore: true*/ projectsRoot(), clientSlug, jobId);
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? dir : null;
}

export interface PackageFile {
  /** Path inside the package, with forward slashes. */
  rel: string;
  abs: string;
  size: number;
}

/** Every file in the job folder (recursive), sorted. Symlinks are skipped. */
export function listPackageFiles(dir: string): PackageFile[] {
  const out: PackageFile[] = [];
  const walk = (current: string, prefix: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile()) out.push({ rel, abs, size: fs.statSync(abs).size });
    }
  };
  walk(dir, "");
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/**
 * Zips the job folder. Everything sits inside one top folder named after the
 * package, so unzipping never spills files into the client's Downloads.
 */
export function zipJobFolder(dir: string, topFolder: string): Uint8Array {
  const files = listPackageFiles(dir);
  if (files.length === 0) throw new Error("This job has no files yet.");
  const tree: Zippable = {};
  for (const f of files) tree[`${topFolder}/${f.rel}`] = [new Uint8Array(fs.readFileSync(f.abs)), { mtime: fs.statSync(f.abs).mtime }];
  return zipSync(tree, { level: 6 });
}

/** "dental-wu-website-appointment-form" (safe for file names on every system). */
export function packageName(clientSlug: string, jobTitle: string): string {
  const title = slugify(jobTitle).slice(0, 60).replace(/-+$/, "");
  return title && title !== "client" ? `${clientSlug}-${title}` : clientSlug;
}
