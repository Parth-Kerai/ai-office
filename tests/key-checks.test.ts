import { describe, expect, it } from "vitest";
import { checkN8n, checkOpenAI, cleanValue, keyStatus, n8nBaseUrl } from "@/lib/key-checks";
import { isSameOrigin } from "@/lib/http";

const SECRET = "sk-test-SHOULD-NEVER-APPEAR";

function fakeFetch(status: number, seen?: { url?: string; headers?: HeadersInit }) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    if (seen) {
      seen.url = String(url);
      seen.headers = init?.headers;
    }
    return new Response("{}", { status });
  }) as typeof fetch;
}

describe("keyStatus", () => {
  it("reports booleans only, never values", () => {
    const s = keyStatus({ ANTHROPIC_API_KEY: SECRET, N8N_API_KEY: "", N8N_BASE_URL: "https://x.app.n8n.cloud/" });
    expect(s.ANTHROPIC_API_KEY).toBe(true);
    expect(s.N8N_API_KEY).toBe(false);
    expect(s.OPENAI_API_KEY).toBe(false);
    expect(s.N8N_BASE_URL).toBe("https://x.app.n8n.cloud");
    expect(JSON.stringify(s)).not.toContain(SECRET);
  });

  it("cleans pasted values and defaults the n8n URL", () => {
    expect(cleanValue('  "abc"  ')).toBe("abc");
    expect(n8nBaseUrl({})).toBe("http://localhost:5678");
  });
});

describe("checkN8n", () => {
  it("fails clearly when the key is missing", async () => {
    const r = await checkN8n({ N8N_API_KEY: "" }, fakeFetch(200));
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/Not set/);
  });

  it("calls the workflows endpoint with the API key header", async () => {
    const seen: { url?: string; headers?: HeadersInit } = {};
    const r = await checkN8n({ N8N_API_KEY: SECRET, N8N_BASE_URL: "http://n8n.local:5678/" }, fakeFetch(200, seen));
    expect(r.ok).toBe(true);
    expect(seen.url).toBe("http://n8n.local:5678/api/v1/workflows?limit=1");
    expect((seen.headers as Record<string, string>)["X-N8N-API-KEY"]).toBe(SECRET);
    expect(r.detail).not.toContain(SECRET);
  });

  it.each([
    [401, /rejected/],
    [404, /not found/],
    [500, /HTTP 500/],
  ])("maps HTTP %i to a plain-English fix", async (status, pattern) => {
    const r = await checkN8n({ N8N_API_KEY: SECRET }, fakeFetch(status));
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(pattern);
    expect(r.detail).not.toContain(SECRET);
  });

  it("handles an unreachable server", async () => {
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const r = await checkN8n({ N8N_API_KEY: SECRET }, failing);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/Could not reach/);
  });
});

describe("checkOpenAI", () => {
  it("is optional: empty key passes", async () => {
    const r = await checkOpenAI({}, fakeFetch(500));
    expect(r.ok).toBe(true);
    expect(r.required).toBe(false);
  });
});

describe("isSameOrigin", () => {
  const req = (origin?: string) =>
    new Request("http://127.0.0.1:3000/api/x", {
      method: "POST",
      headers: { host: "127.0.0.1:3000", ...(origin ? { origin } : {}) },
    });

  it("allows same-origin and no-origin requests", () => {
    expect(isSameOrigin(req("http://127.0.0.1:3000"))).toBe(true);
    expect(isSameOrigin(req())).toBe(true);
  });

  it("blocks other sites", () => {
    expect(isSameOrigin(req("https://evil.example"))).toBe(false);
  });
});
