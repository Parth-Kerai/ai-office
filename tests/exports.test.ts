import { strFromU8, unzipSync } from "fflate";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRICING_CONFIG } from "@/config/pricing";
import type { FinalMessage, ModelStreamer } from "@/lib/agents/llm";
import { createClient, createJob, getJob, insertRun, latestDocument, listEvents, listRuns, openDb, updateJob, type DB } from "@/lib/db";
import { ExportError, exportPackage, exportProposalPdf } from "@/lib/exports";
import { ActionError, redoProposal } from "@/lib/orchestrator";
import { existingJobDir, listPackageFiles, packageName, zipJobFolder } from "@/lib/package";
import { PdfError, browserCandidates, findBrowser, printArgs, printToPdf } from "@/lib/pdf";
import { writeJobFile } from "@/lib/project-files";
import { proposalTierIsCurrent, renderProposalMd } from "@/lib/render";
import { ProposalSchema } from "@/lib/schemas/team";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_PROPOSAL, SAMPLE_REQUIREMENTS } from "./fixtures";

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-exports-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});

const FAKE_PDF = Buffer.from("%PDF-1.7\nfake proposal\n%%EOF");
const fakePrint = (calls: string[] = []) => async (url: string) => {
  calls.push(url);
  return FAKE_PDF;
};

/** A finished job with files on disk, as the pipeline leaves it. */
function finishedJob(db: DB, name = "Green Leaf Cafe") {
  const client = createClient(db, name);
  const job = createJob(db, client.id, "Online orders to Google Sheets + kitchen alert");
  const done = (agent: string, json: unknown, md: string | null = null) =>
    insertRun(db, { job_id: job.id, agent_id: agent, status: "done", output_json: JSON.stringify(json), output_md: md, finished_at: new Date().toISOString() });
  done("maya", SAMPLE_BRIEF);
  done("arjun", SAMPLE_REQUIREMENTS);
  done("lena", SAMPLE_ARCHITECTURE);
  done("leo", SAMPLE_PROPOSAL, renderProposalMd(ProposalSchema.parse(SAMPLE_PROPOSAL), client.name, job.title));
  updateJob(db, job.id, { stage: "done", status: "done", cost_usd: 0.8 });
  writeJobFile(client.slug, job.id, "brief.md", "# Brief\n");
  writeJobFile(client.slug, job.id, "workflow.json", '{"name":"x"}\n');
  writeJobFile(client.slug, job.id, "proposal.md", "# Proposal\n");
  writeJobFile(client.slug, job.id, "test-payloads/happy-path.json", '{"a":1}\n');
  return { job, client, dir: path.join(tmp, client.slug, job.id) };
}

describe("job package (zip)", () => {
  it("lists every file in the job folder, including sub-folders", () => {
    const { dir } = finishedJob(openDb(":memory:"));
    expect(listPackageFiles(dir).map((f) => f.rel)).toEqual(["brief.md", "proposal.md", "test-payloads/happy-path.json", "workflow.json"]);
  });

  it("zips them under one top folder, with contents intact", () => {
    const { dir } = finishedJob(openDb(":memory:"), "Zip Test Cafe");
    const files = unzipSync(zipJobFolder(dir, "zip-test-cafe-orders"));
    expect(Object.keys(files).sort()).toEqual([
      "zip-test-cafe-orders/brief.md", "zip-test-cafe-orders/proposal.md",
      "zip-test-cafe-orders/test-payloads/happy-path.json", "zip-test-cafe-orders/workflow.json",
    ]);
    expect(strFromU8(files["zip-test-cafe-orders/workflow.json"])).toBe('{"name":"x"}\n');
    expect(strFromU8(files["zip-test-cafe-orders/test-payloads/happy-path.json"])).toBe('{"a":1}\n');
  });

  it("makes safe package names and never creates or escapes folders", () => {
    expect(packageName("dental-wu", "Website appointment form to Google Sheets + Gmail confirmation")).toBe("dental-wu-website-appointment-form-to-google-sheets-gmail-confirmation");
    expect(packageName("acme", "../../etc/passwd")).toBe("acme-etcpasswd");
    expect(packageName("acme", "!!!")).toBe("acme");
    expect(existingJobDir("../secret", "00000000-0000-0000-0000-000000000000")).toBeNull();
    expect(existingJobDir("acme", "not-a-job-id")).toBeNull();
    expect(existingJobDir("no-such-client", "00000000-0000-0000-0000-000000000000")).toBeNull();
    expect(fs.existsSync(path.join(tmp, "no-such-client"))).toBe(false);
  });

  it("refuses an empty folder", () => {
    const empty = fs.mkdtempSync(path.join(tmp, "empty-"));
    expect(() => zipJobFolder(empty, "x")).toThrow(/no files/);
  });
});

describe("Download package", () => {
  it("adds a fresh proposal.pdf and job-log.json, then zips everything", async () => {
    const db = openDb(":memory:");
    const { job } = finishedJob(db, "Package Cafe");
    const printed: string[] = [];
    const r = await exportPackage(db, job.id, "http://127.0.0.1:3000", fakePrint(printed));

    expect(r.fileName).toBe("package-cafe-online-orders-to-google-sheets-kitchen-alert.zip");
    expect(printed).toEqual([`http://127.0.0.1:3000/print/proposal/${job.id}`]);
    expect(r.files).toEqual(["brief.md", "job-log.json", "proposal.md", "proposal.pdf", "test-payloads/happy-path.json", "workflow.json"]);
    expect(r.note).toBeNull();
    const top = r.fileName.replace(/\.zip$/, "");
    const unzipped = unzipSync(r.zip);
    expect(Buffer.from(unzipped[`${top}/proposal.pdf`]).equals(FAKE_PDF)).toBe(true);
    const log = JSON.parse(strFromU8(unzipped[`${top}/job-log.json`]));
    expect(log.events.at(-1).message).toMatch(/Package downloaded/);
    expect(getJob(db, job.id)!.status).toBe("done"); // exporting never changes the job
  });

  it("still delivers the package when the PDF can't be made, and says why", async () => {
    const db = openDb(":memory:");
    const { job } = finishedJob(db, "No Browser Cafe");
    const r = await exportPackage(db, job.id, "http://127.0.0.1:3000", async () => { throw new PdfError("No Microsoft Edge or Google Chrome was found"); });
    expect(r.files).not.toContain("proposal.pdf");
    expect(r.note).toMatch(/proposal\.pdf was not added: No Microsoft Edge/);
    expect(Object.keys(unzipSync(r.zip)).length).toBe(5);
  });

  it("explains when a job has no files yet", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Fresh Client");
    const job = createJob(db, client.id, "New job");
    await expect(exportPackage(db, job.id, "http://127.0.0.1:3000", fakePrint())).rejects.toThrow(ExportError);
    await expect(exportPackage(db, "missing", "http://127.0.0.1:3000", fakePrint())).rejects.toThrow(/Job not found/);
  });
});

describe("Export proposal as PDF", () => {
  it("prints the job's proposal page, saves proposal.pdf in the job folder and logs it", async () => {
    const db = openDb(":memory:");
    const { job, dir } = finishedJob(db, "PDF Cafe");
    const printed: string[] = [];
    const r = await exportProposalPdf(db, job.id, "http://127.0.0.1:3000", fakePrint(printed));
    expect(r.fileName).toBe("pdf-cafe-online-orders-to-google-sheets-kitchen-alert-proposal.pdf");
    expect(r.pdf.equals(FAKE_PDF)).toBe(true);
    expect(fs.readFileSync(path.join(dir, "proposal.pdf")).equals(FAKE_PDF)).toBe(true);
    expect(listEvents(db, job.id).at(-1)).toMatchObject({ agent_id: "leo", type: "export" });
  });

  it("refuses when Leo hasn't written a proposal", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Early Client");
    const job = createJob(db, client.id, "Early job");
    await expect(exportProposalPdf(db, job.id, "http://127.0.0.1:3000", fakePrint())).rejects.toThrow(/hasn't written a proposal/);
  });

  it("only prints pages of this app", async () => {
    await expect(printToPdf("https://example.com/print/proposal/x")).rejects.toThrow(/only prints pages of this app/);
  });

  it("finds Edge or Chrome in the usual places, with PDF_BROWSER taking priority", () => {
    const env = { "ProgramFiles(x86)": "C:\\Program Files (x86)", ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
    const list = browserCandidates("win32", env);
    expect(list[0]).toBe("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
    expect(list).toContain("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
    expect(findBrowser("win32", env, (p) => p.endsWith("chrome.exe") && p.startsWith("C:\\Program Files\\"))).toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
    expect(findBrowser("win32", env, () => false)).toBeNull();
    expect(findBrowser("win32", { ...env, PDF_BROWSER: '"D:\\Apps\\brave.exe"' }, (p) => p === "D:\\Apps\\brave.exe")).toBe("D:\\Apps\\brave.exe");
    expect(browserCandidates("darwin", {})[0]).toContain("Google Chrome.app");
    expect(browserCandidates("linux", {})).toContain("/usr/bin/chromium");
  });

  it("runs the browser headless with a throwaway profile and no header/footer", () => {
    const args = printArgs("http://127.0.0.1:3000/print/proposal/abc", "C:\\tmp\\out.pdf", "C:\\tmp\\profile");
    expect(args).toEqual(expect.arrayContaining(["--headless=new", "--no-pdf-header-footer", "--print-to-pdf=C:\\tmp\\out.pdf", "--user-data-dir=C:\\tmp\\profile"]));
    expect(args.at(-1)).toBe("http://127.0.0.1:3000/print/proposal/abc");
  });
});

describe("proposal prices", () => {
  const proposal = ProposalSchema.parse(SAMPLE_PROPOSAL);

  it("always renders the current price list, payment terms and what the client pays separately", () => {
    const md = renderProposalMd(proposal, "Green Leaf Cafe", "Orders");
    expect(md).toContain("**Setup fee (Starter workflow):** A$750");
    expect(md).toContain("A$250 per month");
    expect(md).toContain("**n8n hosting:**");
    expect(md).toContain("**AI API usage:**");
    expect(md).toContain(PRICING_CONFIG.paymentTerms);
    expect(md).not.toContain("to be confirmed");
  });

  it("keeps timeline ranges like 'Day 1-2' on one line", () => {
    const md = renderProposalMd(proposal, "Green Leaf Cafe", "Orders");
    expect(md).toContain("| Build | Day\u00a01\u20112 |");
    expect(md).not.toContain("Day 1-2");
  });

  it("flags a proposal written against an old price list instead of crashing or guessing a price", () => {
    const old = { ...proposal, tier: "standard" } as unknown as typeof proposal;
    expect(proposalTierIsCurrent(old)).toBe(false);
    expect(proposalTierIsCurrent(proposal)).toBe(true);
    const md = renderProposalMd(old, "Green Leaf Cafe", "Orders");
    expect(md).toContain("**Setup fee:** to be confirmed (the price list changed");
    expect(md).not.toMatch(/Setup fee[^\n]*A\$/);
  });
});

describe("Redo proposal", () => {
  let n = 0;
  function leoModel(reply: unknown) {
    const requests: string[] = [];
    const streamer: ModelStreamer = {
      async stream(req) {
        requests.push(String(req.messages[0].content));
        return {
          id: `msg_${++n}`, type: "message", role: "assistant", model: req.model,
          content: [{ type: "tool_use", id: `toolu_${n}`, name: "submit_proposal", input: reply }],
          stop_reason: "tool_use", stop_sequence: null,
          usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        } as unknown as FinalMessage;
      },
    };
    return { streamer, requests };
  }

  it("lets Leo rewrite the proposal on a finished job, with the current tiers, and charges the job", async () => {
    const db = openDb(":memory:");
    const { job, dir } = finishedJob(db, "Redo Cafe");
    const m = leoModel({ ...SAMPLE_PROPOSAL, tier: "ai_workflow", tierReason: "One AI step." });
    const message = await redoProposal(db, job.id, m.streamer);

    expect(message).toMatch(/rewritten/);
    expect(m.requests[0]).toContain("starter_workflow");
    expect(m.requests[0]).toContain("ai_agent_system");
    expect(m.requests[0]).not.toMatch(/750|1500|3500/); // Leo is never shown amounts
    expect(latestDocument(db, job.id, "leo")).toContain("**Setup fee (AI workflow):** A$1,500");
    expect(fs.readFileSync(path.join(dir, "proposal.md"), "utf8")).toContain("A$1,500");
    const after = getJob(db, job.id)!;
    expect(after).toMatchObject({ stage: "done", status: "done" });
    expect(after.cost_usd).toBeCloseTo(0.8 + 0.007, 6);
    expect(listRuns(db, job.id).filter((r) => r.agent_id === "leo")).toHaveLength(2);
  });

  it("respects the cost cap and needs the earlier documents", async () => {
    const db = openDb(":memory:");
    const { job } = finishedJob(db, "Capped Cafe");
    updateJob(db, job.id, { cost_usd: 2.5, cost_cap_usd: 2 }); // over its cap (new jobs start at the owner's setting, US$10)
    const m = leoModel(SAMPLE_PROPOSAL);
    await expect(redoProposal(db, job.id, m.streamer)).rejects.toThrow(/cap/);
    expect(m.requests).toHaveLength(0);

    const db2 = openDb(":memory:");
    const client = createClient(db2, "Empty");
    const job2 = createJob(db2, client.id, "Nothing yet");
    await expect(redoProposal(db2, job2.id, m.streamer)).rejects.toThrow(ActionError);
  });
});
