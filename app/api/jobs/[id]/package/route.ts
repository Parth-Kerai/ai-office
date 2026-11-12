import { getDb } from "@/lib/db";
import { ExportError, exportPackage } from "@/lib/exports";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** "Download package": the whole job folder as one zip. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const { zip, fileName } = await exportPackage(getDb(), id, new URL(req.url).origin);
    return new Response(Buffer.from(zip), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${fileName}"`,
        "content-length": String(zip.byteLength),
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ExportError) return new Response(err.message, { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    throw err;
  }
}
