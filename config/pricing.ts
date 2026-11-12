/**
 * YOUR agency prices (set by the owner on 2026-11-12). Leo (Proposals) uses
 * only these numbers and never makes up a price. A value of `null` shows as
 * "to be confirmed" in proposals.
 *
 * To change prices: edit the numbers (no quotes), save the file, then restart
 * the app (npm run dev).
 */
export const PRICING_CONFIG = {
  /** ISO currency code. */
  currency: "AUD" as string | null,

  /**
   * One-time setup fee. Leo picks the tier from what the job needs, using
   * these descriptions. Edit the descriptions if you draw the lines differently.
   */
  setupFeeTiers: [
    {
      id: "starter_workflow",
      label: "Starter workflow",
      description: "An automation built from standard steps only: no AI model is used anywhere in it.",
      setupFee: 750 as number | null,
    },
    {
      id: "ai_workflow",
      label: "AI workflow",
      description: "An automation where one or more fixed steps use an AI model (classify, extract, summarise or draft text), but the flow itself is fixed.",
      setupFee: 1500 as number | null,
    },
    {
      id: "ai_agent_system",
      label: "AI agent system",
      description: "A system built around one or more AI Agent nodes that decide what to do (tools, memory, conversation), or several connected workflows with AI at the centre.",
      setupFee: 3500 as number | null,
    },
  ],

  /** Optional monthly care plan. */
  monthlyCarePlan: {
    label: "Monthly care plan",
    description: "Monitoring, fixes when an app changes, and small adjustments.",
    monthlyFee: 250 as number | null,
  },

  /** Always listed in proposals as paid by the client directly to the provider. No amounts. */
  clientPaysSeparately: [
    { item: "n8n hosting", note: "Your own n8n plan or server, where the automation runs." },
    { item: "AI API usage", note: "Usage charges from the AI provider (for example OpenAI or Anthropic), if the automation uses AI." },
  ],

  paymentTerms: "50% upfront to start, 50% on delivery.",
} as const;

export type TierId = (typeof PRICING_CONFIG.setupFeeTiers)[number]["id"];
export const TIER_IDS = PRICING_CONFIG.setupFeeTiers.map((t) => t.id) as [TierId, ...TierId[]];

export function pricingIsSet(): boolean {
  return (
    PRICING_CONFIG.currency !== null &&
    PRICING_CONFIG.setupFeeTiers.every((t) => t.setupFee !== null) &&
    PRICING_CONFIG.monthlyCarePlan.monthlyFee !== null
  );
}

const SYMBOL: Record<string, string> = { AUD: "A$", USD: "US$", INR: "₹", GBP: "£", EUR: "€", NZD: "NZ$", CAD: "C$" };

/** "A$1,500". Unset prices show as "to be confirmed". */
export function money(amount: number | null): string {
  const cur = PRICING_CONFIG.currency as string | null;
  if (amount === null || cur === null) return "to be confirmed";
  return `${SYMBOL[cur] ?? cur + " "}${amount.toLocaleString("en-AU")}`;
}
