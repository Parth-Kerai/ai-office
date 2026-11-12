/**
 * npm run check:keys
 * Tests each key in .env WITHOUT printing it. Exits 1 if a required key fails.
 */
import { config } from "dotenv";
import { checkAllKeys } from "../lib/key-checks";

config({ path: ".env", quiet: true });

const results = await checkAllKeys(process.env);

console.log("\nKey check (values are never shown)\n");
for (const r of results) {
  console.log(`  ${r.ok ? "OK    " : "FAILED"}  ${r.name}${r.required ? "" : " (optional)"}`);
  console.log(`          ${r.detail}`);
}
const requiredFailed = results.some((r) => r.required && !r.ok);
console.log(requiredFailed ? "\nSome required keys failed. Fix them in .env and run: npm run check:keys\n" : "\nAll required keys pass.\n");
process.exit(requiredFailed ? 1 : 0);
