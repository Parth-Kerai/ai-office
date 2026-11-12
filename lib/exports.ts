import { addEvent, getClient, getJob, latestDocument, type DB } from "./db";
import { writeJobLog } from "./orchestrator";
import { existingJobDir, listPackageFiles, packageName, zipJobFolder } from "./package";
import { PdfError, printToPdf } from "./pdf";
import fs from "node:fs";
import path from "node:path";

export class ExportError extends Error {}
export { PdfError };

function jobContext(db: DB, jobId: string) {
  const job = getJob(db, jobId);
  if (!job) throw new ExportError("Job not found.");
  const client = getClient(db, job.client_id)!;
  return { job, client, name: packageName(client.slug, job.title) };
}

/**
 * "Export proposal as PDF": prints the proposal page with the installed
 * browser, saves proposal.pdf in the job folder, and returns it.
 */
export async function exportProposalPdf(
  db: DB,
  jobId: string,
  origin: string,
  print: (url: string) => Promise<Buffer> = printToPdf,
): Promise<{ pdf: Buffer; fileName: string }> {
  const { client, name } = jobContext(db, jobId);
  if (!latestDocument(db, jobId, "leo")) throw new ExportError("Leo hasn't written a proposal for this job yet.");
  const pdf = await print(`${origin}/print/proposal/${jobId}`);
  const dir = existingJobDir(client.slug, jobId);
  if (dir) fs.writeFileSync(path.join(dir, "proposal.pdf"), pdf);
  addEvent(db, jobId, "leo", "export", "Proposal exported as PDF (proposal.pdf).");
  return { pdf, fileName: `${name}-proposal.pdf` };
}

/**
 * "Download package": a zip of everything in the job folder. Refreshes
 * job-log.json and (when a proposal exists and a browser is available)
 * proposal.pdf first, so the package is complete.
 */
export async function exportPackage(
  db: DB,
  jobId: string,
  origin: string,
  print: (url: string) => Promise<Buffer> = printToPdf,
): Promise<{ zip: Uint8Array; fileName: string; files: string[]; note: string | null }> {
  const { client, name } = jobContext(db, jobId);
  const dir = existingJobDir(client.slug, jobId);
  if (!dir) throw new ExportError("This job has no files yet. They appear once Maya's brief is written.");

  let note: string | null = null;
  if (latestDocument(db, jobId, "leo")) {
    try {
      await exportProposalPdf(db, jobId, origin, print);
    } catch (err) {
      note = `proposal.pdf was not added: ${err instanceof Error ? err.message : "PDF export failed"}`;
    }
  }
  addEvent(db, jobId, "sam", "export", `Package downloaded (${name}.zip).${note ? ` ${note}` : ""}`);
  writeJobLog(db, jobId);

  const files = listPackageFiles(dir).map((f) => f.rel);
  return { zip: zipJobFolder(dir, name), fileName: `${name}.zip`, files, note };
}
