import { OfficeApp } from "@/components/OfficeApp";
import { OfficeViewGate } from "@/components/studio/OfficeViewGate";
import { getDb, listClientsWithJobs, type AgentRunRow } from "@/lib/db";

export const dynamic = "force-dynamic";

export default function Home() {
  const db = getDb();
  const clients = listClientsWithJobs(db);
  const runs = db.prepare("SELECT * FROM agent_runs ORDER BY started_at DESC").all() as AgentRunRow[];
  // The gate does nothing unless the owner chose the 3D office in Settings ("Office view"); the 2D office is the default.
  return (
    <>
      <OfficeViewGate />
      <OfficeApp clients={clients} runs={runs} />
    </>
  );
}
