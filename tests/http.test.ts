import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { isLocalHost, isSameOrigin } from "@/lib/http";
import { proxy } from "@/proxy";

/**
 * The office only answers requests addressed to this computer (found in the
 * review of 2026-11-15: a web page could otherwise reach it through "DNS
 * rebinding", where Origin and Host agree but are the attacker's name).
 */

const req = (headers: Record<string, string>, method = "POST") => new Request("http://127.0.0.1:3000/api/jobs/x/delete", { method, headers });

describe("requests are only answered when addressed to this computer", () => {
  it("knows this computer's own names, with any port, and nothing else", () => {
    for (const host of ["127.0.0.1:3000", "127.0.0.1", "localhost:3000", "LOCALHOST:3000", "[::1]:3000", "[::1]"]) expect(isLocalHost(host), host).toBe(true);
    for (const host of ["evil.example:3000", "127.0.0.1.evil.example", "localhost.evil.example:3000", "127.0.0.1:3000.evil.example", "192.168.1.20:3000", "[::2]:3000", "127.0.0.1:abc", "", null, undefined]) {
      expect(isLocalHost(host), String(host)).toBe(false);
    }
  });

  it("refuses a request that changes something when it is addressed to another name, even when Origin and Host agree", () => {
    // DNS rebinding: the attacker's page, under the attacker's name, which now points at 127.0.0.1.
    expect(isSameOrigin(req({ host: "evil.example:3000", origin: "http://evil.example:3000" }))).toBe(false);
    expect(isSameOrigin(req({ host: "evil.example:3000" }))).toBe(false);
    // An ordinary cross-site request: addressed to the office, sent from another site.
    expect(isSameOrigin(req({ host: "127.0.0.1:3000", origin: "https://evil.example" }))).toBe(false);
    expect(isSameOrigin(req({ host: "localhost:3000", origin: "http://127.0.0.1:3000" }))).toBe(false);
    // The office's own pages, and a command-line call.
    expect(isSameOrigin(req({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }))).toBe(true);
    expect(isSameOrigin(req({ host: "localhost:3000", origin: "http://localhost:3000" }))).toBe(true);
    expect(isSameOrigin(req({ host: "127.0.0.1:3000" }))).toBe(true);
    expect(isSameOrigin(req({ host: "127.0.0.1:3000", origin: "not a url" }))).toBe(false);
  });

  it("checks every request before a page, a file or an address sees it, reads included", () => {
    const at = (host: string, url = "http://127.0.0.1:3000/api/jobs/x/state") => proxy(new NextRequest(url, { headers: { host } }));
    for (const host of ["127.0.0.1:3000", "localhost:3000", "[::1]:3000"]) expect(at(host).status, host).toBe(200);
    for (const url of ["http://127.0.0.1:3000/api/jobs/x/state", "http://127.0.0.1:3000/", "http://127.0.0.1:3000/api/jobs/x/package", "http://127.0.0.1:3000/api/hana"]) {
      const res = at("evil.example:3000", url);
      expect(res.status, url).toBe(403);
    }
    // It runs for all addresses: the file names no narrower list.
    const source = readFileSync(path.join(process.cwd(), "proxy.ts"), "utf8");
    expect(source).not.toMatch(/matcher/);
  });
});
