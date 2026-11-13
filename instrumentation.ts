/**
 * Runs once when the server starts. Starts Hana's background check of the
 * owner's n8n workflows (every 10 minutes, read-only, no AI cost).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startHanaWatch } = await import("./lib/hana/service");
  startHanaWatch();
}
