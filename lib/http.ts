/**
 * Guards for the local API. The office only listens on this computer, but a
 * web page you visit can still make your browser send it requests, in two
 * ways:
 *
 * - a cross-site request: the browser says where it comes from (Origin),
 *   and it is refused when that is not the office itself;
 * - "DNS rebinding": a page under the attacker's own name makes that name
 *   point at 127.0.0.1, so to the browser the office IS the attacker's site
 *   and Origin and Host agree. The only thing that gives it away is the name
 *   the request is addressed to (Host). So the office answers only requests
 *   addressed to this computer by one of its own names (`proxy.ts` checks
 *   every request; `isSameOrigin` checks again on everything that changes
 *   something).
 */

const LOCAL_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Is this Host header one of this computer's own names (with any port)? */
export function isLocalHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase();
  // "[::1]:3000" keeps its brackets; "127.0.0.1:3000" and "localhost:3000" lose the port.
  const name = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0];
  const port = h.startsWith("[") ? h.slice(h.indexOf("]") + 1) : h.slice(name.length);
  return LOCAL_NAMES.has(name) && /^(:\d{1,5})?$/.test(port);
}

/**
 * Blocks cross-site requests to our local API (a web page you visit can send
 * requests to 127.0.0.1). Browsers always send Origin on cross-site POSTs.
 */
export function isSameOrigin(req: Request): boolean {
  const host = req.headers.get("host");
  // Addressed to a name that is not this computer's: never ours, whatever the Origin says.
  if (host && !isLocalHost(host)) return false;
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin GETs, curl, server-side calls
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function forbidden() {
  return Response.json({ error: "Cross-origin request blocked" }, { status: 403 });
}
