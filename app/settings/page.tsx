import Link from "next/link";
import { keyStatus } from "@/lib/key-checks";
import { MODELS } from "@/config/models";
import { SettingsClient } from "@/components/SettingsClient";
import { getDb, getDefaultJobCap } from "@/lib/db";
import { MAX_JOB_CAP_USD, MIN_JOB_CAP_USD } from "@/lib/job-cap";

export const dynamic = "force-dynamic";

export default function SettingsPage() {
  // Booleans + base URL only. Key values never leave the server.
  const status = keyStatus(process.env);
  // The spending cap new jobs start with (the owner's setting, or US$10).
  const jobCap = { usd: getDefaultJobCap(getDb()), min: MIN_JOB_CAP_USD, max: MAX_JOB_CAP_USD };

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-semibold">Settings</h1>
        <Link href="/" className="rounded-md border border-line bg-panel px-3 py-1.5 text-sm hover:bg-black/[0.03]">
          ← Back to office
        </Link>
      </div>
      <SettingsClient
        keys={{
          ANTHROPIC_API_KEY: status.ANTHROPIC_API_KEY,
          N8N_API_KEY: status.N8N_API_KEY,
          N8N_MCP_TOKEN: status.N8N_MCP_TOKEN,
          OPENAI_API_KEY: status.OPENAI_API_KEY,
        }}
        n8nBaseUrl={status.N8N_BASE_URL}
        ownerEmailSet={status.OWNER_TEST_EMAIL}
        testSheetSet={status.TEST_SHEET_ID}
        models={MODELS}
        jobCap={jobCap}
      />
    </div>
  );
}
