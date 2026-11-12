import type { AgentRunRow, ClientRow, JobRow } from "@/lib/db";

export type ClientWithJobs = ClientRow & { jobs: JobRow[] };
export type { AgentRunRow, ClientRow, JobRow };
