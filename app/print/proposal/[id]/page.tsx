import { notFound } from "next/navigation";
import { Markdown } from "@/components/Markdown";
import { AGENCY } from "@/config/agency";
import { getClient, getDb, getJob, latestDocument, latestOutput } from "@/lib/db";
import { renderProposalMd } from "@/lib/render";
import { ProposalSchema } from "@/lib/schemas/team";

export const dynamic = "force-dynamic";

const PRINT_CSS = `
  @page { size: A4; margin: 18mm 17mm 20mm; }
  html, body { background: #fff !important; }
  .proposal { max-width: 760px; margin: 0 auto; padding: 32px 28px 48px; color: #1f2933; font-size: 11.5pt; line-height: 1.55; }
  .proposal .md { font-size: inherit; line-height: inherit; }
  .proposal .md h1 { font-size: 22pt; line-height: 1.2; margin: 0 0 6pt; letter-spacing: -0.01em; }
  .proposal .md h2 { font-size: 13.5pt; margin: 20pt 0 6pt; padding-bottom: 3pt; border-bottom: 1.5px solid #0f8b8d; break-after: avoid; }
  .proposal .md p, .proposal .md li { orphans: 3; widows: 3; }
  .proposal .md table { width: 100%; font-size: 10.5pt; break-inside: avoid; }
  .proposal .md th { background: #f3f1ec; }
  .proposal .md ul { break-inside: avoid; }
  .proposal-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-end; border-bottom: 3px solid #0f8b8d; padding-bottom: 10pt; margin-bottom: 18pt; font-size: 10pt; color: #6b7280; }
  .proposal-head strong { display: block; font-size: 13pt; color: #1f2933; }
  .screen-only { margin: 0 auto 0; max-width: 760px; padding: 12px 28px; font-size: 13px; color: #6b7280; }
  @media print {
    .screen-only { display: none !important; }
    .proposal { padding: 0; max-width: none; }
  }
`;

/** A print-ready proposal page. The PDF export prints exactly this page. */
export default async function ProposalPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const job = getJob(db, id);
  const stored = job ? latestDocument(db, id, "leo") : null;
  if (!job || !stored) notFound();
  // Render from Leo's structured output so the page always shows the current price list.
  const parsed = ProposalSchema.safeParse(latestOutput(db, id, "leo"));
  const client = getClient(db, job.client_id);
  const md = parsed.success && client ? renderProposalMd(parsed.data, client.name, job.title) : stored;
  const date = new Date().toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });

  return (
    <>
      <style>{PRINT_CSS}</style>
      <p className="screen-only">This is the print view of the proposal. Use “Proposal PDF” in the office, or press Ctrl+P and choose “Save as PDF”.</p>
      <article className="proposal">
        <header className="proposal-head">
          <div>
            {AGENCY.name && <strong>{AGENCY.name}</strong>}
            {AGENCY.contactLine && <span>{AGENCY.contactLine}</span>}
          </div>
          <div>{date}</div>
        </header>
        <Markdown text={md} />
      </article>
    </>
  );
}
