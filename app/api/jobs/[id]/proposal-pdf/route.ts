import { getDb } from "@/lib/db";
import { ExportError, PdfError, exportProposalPdf } from "@/lib/exports";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** One PDF at a time: each export starts a headless browser. */
let busy = false;

/** "Export proposal as PDF". */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const text = (message: string, status: number) => new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
  if (busy) return text("A PDF is already being made. Try again in a few seconds.", 409);
  busy = true;
  try {
    const { pdf, fileName } = await exportProposalPdf(getDb(), id, new URL(req.url).origin);
    return new Response(new Uint8Array(pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${fileName}"`,
        "content-length": String(pdf.byteLength),
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ExportError) return text(err.message, 404);
    if (err instanceof PdfError) return text(err.message, 500);
    throw err;
  } finally {
    busy = false;
  }
}
