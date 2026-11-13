import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * PDF export by printing a page of this app with the Edge or Chrome that is
 * already installed, run headless. No extra software, and the PDF looks like
 * the page (any language, tables, proper fonts).
 */

export class PdfError extends Error {}

/** Where Edge/Chrome usually live. PDF_BROWSER in .env overrides. */
export function browserCandidates(platform: NodeJS.Platform, env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  if (env.PDF_BROWSER?.trim()) out.push(env.PDF_BROWSER.trim().replace(/^["']|["']$/g, ""));
  if (platform === "win32") {
    const roots = [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter((r): r is string => !!r);
    for (const r of roots) out.push(path.win32.join(r, "Microsoft", "Edge", "Application", "msedge.exe"));
    for (const r of roots) out.push(path.win32.join(r, "Google", "Chrome", "Application", "chrome.exe"));
  } else if (platform === "darwin") {
    out.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
  } else {
    out.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge");
  }
  return [...new Set(out)];
}

export function findBrowser(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  exists: (p: string) => boolean = fs.existsSync,
): string | null {
  return browserCandidates(platform, env).find((p) => exists(p)) ?? null;
}

/** Command-line arguments for a headless print. Pure. */
export function printArgs(url: string, outFile: string, profileDir: string): string[] {
  return [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    `--user-data-dir=${profileDir}`,
    "--no-pdf-header-footer",
    "--virtual-time-budget=10000",
    `--print-to-pdf=${outFile}`,
    url,
  ];
}

/** Prints `url` (a page of this app on 127.0.0.1/localhost only) to a PDF and returns its bytes. */
export async function printToPdf(url: string, opts: { timeoutMs?: number } = {}): Promise<Buffer> {
  const host = new URL(url).hostname;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) throw new PdfError("PDF export only prints pages of this app.");
  const browser = findBrowser();
  if (!browser) {
    throw new PdfError("No Microsoft Edge or Google Chrome was found to make the PDF. Open the proposal page and use Ctrl+P → Save as PDF, or set PDF_BROWSER in .env to your browser's .exe.");
  }
  const work = fs.mkdtempSync(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "ai-office-pdf-"));
  const outFile = path.join(/*turbopackIgnore: true*/ work, "out.pdf");
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(/*turbopackIgnore: true*/ browser, printArgs(url, outFile, path.join(/*turbopackIgnore: true*/ work, "profile")), { timeout: opts.timeoutMs ?? 45_000, windowsHide: true }, (err) => {
        // Chromium can exit non-zero after writing the file; the file decides.
        if (fs.existsSync(outFile) && fs.statSync(outFile).size > 0) resolve();
        else reject(new PdfError(err && (err as { killed?: boolean }).killed ? "Making the PDF took too long and was stopped. Try again." : "The browser could not make the PDF. Try again, or use Ctrl+P → Save as PDF on the proposal page."));
      });
    });
    const pdf = fs.readFileSync(outFile);
    if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new PdfError("The browser produced a file that is not a PDF.");
    return pdf;
  } finally {
    // The headless profile is a throwaway copy made a moment ago by this function.
    fs.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }, () => {});
  }
}
