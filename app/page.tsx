import { OfficeApp } from "@/components/OfficeApp";
import { getDb, listClientsWithJobs, type AgentRunRow } from "@/lib/db";

export const dynamic = "force-dynamic";

export default function Home() {
  const db = getDb();
  const clients = listClientsWithJobs(db);
  const runs = db.prepare("SELECT * FROM agent_runs ORDER BY started_at DESC").all() as AgentRunRow[];
  return <OfficeApp clients={clients} runs={runs} />;
}
