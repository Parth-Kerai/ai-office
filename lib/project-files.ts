import fs from "node:fs";
import path from "node:path";

/** Root for job output. Gitignored. Overridable for tests. */
export function projectsRoot(): string {
  return process.env.PROJECTS_DIR || path.join(process.cwd(), "projects");
}

const SAFE = /^[a-z0-9][a-z0-9-]*$/;

/** /projects/<client-slug>/<job-id>/ (created if missing). */
export function jobDir(clientSlug: string, jobId: string): string {
  if (!SAFE.test(clientSlug)) throw new Error(`Unsafe client slug: ${clientSlug}`);
  if (!/^[0-9a-f-]{36}$/.test(jobId)) throw new Error(`Unsafe job id: ${jobId}`);
  const dir = path.join(/*turbopackIgnore: true*/ projectsRoot(), clientSlug, jobId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Writes a file inside the job folder (overwrites the same name). */
export function writeJobFile(clientSlug: string, jobId: string, name: string, content: string): string {
  if (!/^(test-payloads\/)?[\w][\w.-]*$/.test(name) || name.includes("..")) throw new Error(`Unsafe file name: ${name}`);
  const file = path.join(/*turbopackIgnore: true*/ jobDir(clientSlug, jobId), name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
  return file;
}

/** Removes one generated file (or the test-payloads folder) that a re-run made stale. */
export function removeJobFile(clientSlug: string, jobId: string, name: "error-workflow.json" | "test-payloads"): void {
  fs.rmSync(path.join(/*turbopackIgnore: true*/ jobDir(clientSlug, jobId), name), { recursive: true, force: true });
}
