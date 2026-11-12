/**
 * npm run n8n:openapi
 * Read-only: downloads the public API description from YOUR n8n instance and
 * saves it to knowledge/n8n-openapi.json, so the n8n client only uses
 * endpoints and fields your n8n version really has. Never prints the key.
 */
import { config } from "dotenv";
import fs from "node:fs";
import { cleanValue, n8nBaseUrl } from "../lib/key-checks";

config({ path: ".env", quiet: true });
const base = n8nBaseUrl(process.env);
const key = cleanValue(process.env.N8N_API_KEY);
if (!key) {
  console.error("N8N_API_KEY is not set in .env");
  process.exit(1);
}

for (const p of ["/api/v1/openapi.json", "/api/v1/openapi.yml", "/api/v1/docs/swagger-ui-init.js"]) {
  const res = await fetch(base + p, { headers: { "X-N8N-API-KEY": key }, signal: AbortSignal.timeout(20_000) });
  const text = res.ok ? await res.text() : "";
  console.log(`${p}: HTTP ${res.status}, ${text.length} chars`);
  if (!res.ok || text.length < 500) continue;
  const out = p.endsWith(".json") ? "knowledge/n8n-openapi.json" : p.endsWith(".yml") ? "knowledge/n8n-openapi.yml" : "knowledge/n8n-openapi.swagger-init.js";
  fs.writeFileSync(out, text, "utf8");
  console.log(`saved ${out}`);
  break;
}
