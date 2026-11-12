/**
 * Blocks cross-site requests to our local API (a web page you visit can send
 * requests to 127.0.0.1). Browsers always send Origin on cross-site POSTs.
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin GETs, curl, server-side calls
  const host = req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function forbidden() {
  return Response.json({ error: "Cross-origin request blocked" }, { status: 403 });
}
