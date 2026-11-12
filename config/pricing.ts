/**
 * YOUR agency prices. Leo (Proposals) uses only these numbers and never makes
 * up a price. While a value is `null`, proposals say "to be confirmed".
 *
 * To set your prices: replace each `null` with a number (no quotes), set the
 * currency, save the file, then restart the app (npm run dev).
 */
export const PRICING_CONFIG = {
  /** e.g. "INR", "USD" */
  currency: null as string | null,

  /** One-time setup fee by job size. Leo picks the tier from the job's complexity. */
  setupFeeTiers: [
    { id: "simple", label: "Simple", description: "One workflow, up to about 8 nodes, 1-2 apps, no AI step.", setupFee: null as number | null },
    { id: "standard", label: "Standard", description: "One or two workflows, 3-4 apps, branching and error handling.", setupFee: null as number | null },
    { id: "complex", label: "Complex", description: "Several workflows, 5+ apps, AI steps, or heavy data handling.", setupFee: null as number | null },
  ],

  /** Optional monthly care plan (monitoring, fixes, small changes). */
  monthlyCarePlan: {
    label: "Monthly care plan",
    description: "Monitoring, fixes when an app changes, and small adjustments.",
    monthlyFee: null as number | null,
  },

  /** Fixed by the agency: 50% upfront, 50% on delivery. */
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

export function money(amount: number | null): string {
  if (amount === null || PRICING_CONFIG.currency === null) return "to be confirmed";
  return `${PRICING_CONFIG.currency} ${amount.toLocaleString("en-IN")}`;
}
