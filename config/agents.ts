import type { ModelTier } from "./models";

export type AgentId =
  | "maya"
  | "arjun"
  | "lena"
  | "kai"
  | "rosa"
  | "omar"
  | "priya"
  | "leo"
  | "sam"
  | "hana";

export type HairStyle = "bun" | "short" | "curly" | "bob" | "spiky" | "long" | "waves" | "ponytail" | "crop";
export type Accessory = "headset" | "glasses" | "none" | "pencil" | "beanie" | "earring" | "bowtie";

export interface AgentLook {
  skin: string;
  hair: string;
  hairStyle: HairStyle;
  shirt: string;
  accessory: Accessory;
}

export interface AgentDef {
  id: AgentId;
  name: string;
  role: string;
  tier: ModelTier;
  /** Accent colour used for name tag and panel header */
  color: string;
  look: AgentLook;
  /** Desk centre as a percentage of the office floor (x: 0-100, y: 0-100) */
  desk: { x: number; y: number };
}

export const AGENTS: AgentDef[] = [
  {
    id: "maya", name: "Maya", role: "Receptionist", tier: "worker", color: "#e07a5f",
    look: { skin: "#c68863", hair: "#2b1d16", hairStyle: "bun", shirt: "#e07a5f", accessory: "headset" },
    desk: { x: 13, y: 80 },
  },
  {
    id: "arjun", name: "Arjun", role: "Business Analyst", tier: "worker", color: "#3d8bfd",
    look: { skin: "#a8714f", hair: "#1b1b1b", hairStyle: "short", shirt: "#3d8bfd", accessory: "glasses" },
    desk: { x: 18, y: 26 },
  },
  {
    id: "lena", name: "Lena", role: "Solutions Architect", tier: "senior", color: "#7c5cd6",
    look: { skin: "#f1c9a5", hair: "#c9a227", hairStyle: "bob", shirt: "#7c5cd6", accessory: "pencil" },
    desk: { x: 39, y: 26 },
  },
  {
    id: "kai", name: "Kai", role: "n8n Builder", tier: "worker", color: "#f08c2e",
    look: { skin: "#e0b48c", hair: "#3a2a20", hairStyle: "spiky", shirt: "#f08c2e", accessory: "beanie" },
    desk: { x: 61, y: 26 },
  },
  {
    id: "rosa", name: "Rosa", role: "QA Engineer", tier: "worker", color: "#2fa37a",
    look: { skin: "#8d5a3b", hair: "#120c0a", hairStyle: "curly", shirt: "#2fa37a", accessory: "glasses" },
    desk: { x: 82, y: 26 },
  },
  {
    id: "omar", name: "Omar", role: "Security Reviewer", tier: "worker", color: "#46505e",
    look: { skin: "#b9825a", hair: "#241a14", hairStyle: "crop", shirt: "#46505e", accessory: "none" },
    desk: { x: 39, y: 80 },
  },
  {
    id: "priya", name: "Priya", role: "Documentation", tier: "worker", color: "#d6457a",
    look: { skin: "#b07650", hair: "#1e130e", hairStyle: "long", shirt: "#d6457a", accessory: "earring" },
    desk: { x: 61, y: 80 },
  },
  {
    id: "leo", name: "Leo", role: "Proposals", tier: "worker", color: "#c9a227",
    look: { skin: "#f3d2b3", hair: "#8a4b22", hairStyle: "waves", shirt: "#c9a227", accessory: "bowtie" },
    desk: { x: 82, y: 80 },
  },
  {
    id: "sam", name: "Sam", role: "Office Manager", tier: "senior", color: "#0f8b8d",
    look: { skin: "#d39c76", hair: "#5b5b5b", hairStyle: "ponytail", shirt: "#0f8b8d", accessory: "none" },
    desk: { x: 88, y: 53 },
  },
  {
    // The 10th agent. She is not part of the job pipeline: she watches the owner's live n8n workflows.
    id: "hana", name: "Hana", role: "Fixer", tier: "worker", color: "#4f46e5",
    look: { skin: "#e8b98f", hair: "#3b2314", hairStyle: "waves", shirt: "#4f46e5", accessory: "headset" },
    desk: { x: 13, y: 53 },
  },
];

export const AGENT_BY_ID: Record<AgentId, AgentDef> = Object.fromEntries(
  AGENTS.map((a) => [a.id, a]),
) as Record<AgentId, AgentDef>;

export const AGENT_STATUSES = ["idle", "thinking", "waiting", "done", "error"] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const JOB_STAGES = [
  "intake",
  "brief_review",
  "requirements",
  "architecture",
  "architecture_review",
  "build_qa",
  "security",
  "docs_proposal",
  "done",
] as const;
export type JobStage = (typeof JOB_STAGES)[number];

export const STAGE_LABEL: Record<JobStage, string> = {
  intake: "Intake with Maya",
  brief_review: "Brief: waiting for your approval",
  requirements: "Requirements",
  architecture: "Architecture",
  architecture_review: "Architecture: waiting for your approval",
  build_qa: "Build + QA",
  security: "Security review",
  docs_proposal: "Docs + proposal",
  done: "Done",
};
