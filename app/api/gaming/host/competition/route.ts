import { NextResponse } from "next/server";
import { getSupabaseCredentials, requireGamingMember, requireHostSchemaReady } from "@/lib/gaming/host/httpAuth";
import { requireCompetitionsSchemaReady } from "@/lib/gaming/competitions/httpAuth";

export const dynamic = "force-dynamic";

/**
 * POST /api/gaming/host/competition — once the way an approved host created one private pilot, which had no start date.
 * An approval now gives the organizer permission, and every tournament is created from Competitions, where the 24 hour
 * notice applies. The route stays so that a page still open from before is told where to go.
 */
export async function POST(request: Request) {
  const unavailable = requireHostSchemaReady();
  if (unavailable) return unavailable;
  const competitionsUnavailable = requireCompetitionsSchemaReady();
  if (competitionsUnavailable) return competitionsUnavailable;

  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  }
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return auth.errorResponse;

  return NextResponse.json({ error: "Create your tournaments from Competitions.", code: "USE_COMPETITIONS" }, { status: 409 });
}
