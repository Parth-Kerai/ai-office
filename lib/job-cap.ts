/**
 * The spending cap a NEW job starts with (the owner's request of 2026-12-08: "I keep having to raise it").
 * The owner sets it under Settings, "Spending cap for new jobs", in both offices; it is kept in the office's
 * own database (`office_settings`, see `getDefaultJobCap` in `lib/db.ts`). It only decides where a new job
 * starts: every job keeps its own cap afterwards, and "Raise cap" works on it as before.
 *
 * Pure, and imports nothing.
 */

/** A new job's cap when the owner never saved one. */
export const DEFAULT_JOB_CAP_USD = 10;
/** The lowest cap the setting accepts. */
export const MIN_JOB_CAP_USD = 1;
/** The highest: the same ceiling "Raise cap" has (`cap_raised` in `lib/job-state.ts`). */
export const MAX_JOB_CAP_USD = 50;

/** The amount as the office keeps it (whole cents), or why it is not accepted. */
export function checkJobCap(value: unknown): { ok: true; usd: number } | { ok: false; error: string } {
  const usd = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(usd)) return { ok: false, error: "Enter an amount in US dollars, for example 10." };
  const cents = Math.round(usd * 100) / 100;
  if (cents < MIN_JOB_CAP_USD || cents > MAX_JOB_CAP_USD) {
    return { ok: false, error: `The cap for new jobs must be between US$${MIN_JOB_CAP_USD} and US$${MAX_JOB_CAP_USD}.` };
  }
  return { ok: true, usd: cents };
}

/** A saved value read back from the database; anything unreadable or out of range counts as never saved. */
export function storedJobCap(raw: string | null | undefined): number {
  if (raw == null) return DEFAULT_JOB_CAP_USD;
  const c = checkJobCap(raw);
  return c.ok ? c.usd : DEFAULT_JOB_CAP_USD;
}
