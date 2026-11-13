import { hanaOverview, startHanaWatch } from "@/lib/hana/service";

export const dynamic = "force-dynamic";

/** Hana's issues, status light and last check time. Starts the background check if it isn't running. */
export async function GET() {
  startHanaWatch();
  return Response.json(hanaOverview());
}
