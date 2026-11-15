import { NextResponse, type NextRequest } from "next/server";
import { isLocalHost } from "./lib/http";

/**
 * Runs before every request (Next.js 16 calls this file "proxy"; it was
 * "middleware" before). The office answers only requests addressed to this
 * computer by one of its own names: 127.0.0.1, localhost or [::1]. A request
 * addressed to any other name is refused before a page, a file or an API
 * route sees it. That is what stops a web page from reading a job or
 * pressing a button through "DNS rebinding" (see lib/http.ts).
 */
export function proxy(request: NextRequest) {
  if (isLocalHost(request.headers.get("host"))) return NextResponse.next();
  return new NextResponse("AI Office only answers on this computer. Open http://127.0.0.1:3000", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
}
