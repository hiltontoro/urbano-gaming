import { NextResponse } from "next/server";
import { getSupabaseCredentials, buildCompetitionsRepo, requireGamingMember, requireCompetitionsSchemaReady } from "@/lib/gaming/competitions/httpAuth";
import { soccerAgenda } from "@/lib/gaming/competitions/agenda";

export const dynamic = "force-dynamic";

/** GET — the signed-in member's soccer matches still ahead (soccerAgenda). */
export async function GET(request: Request) {
  const unavailable = requireCompetitionsSchemaReady();
  if (unavailable) return unavailable;
  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  }
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return auth.errorResponse;
  try {
    const items = await soccerAgenda(buildCompetitionsRepo(credentials), auth.gamingMemberId);
    return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (err) {
    console.error("SOCCER_AGENDA failed:", err);
    return NextResponse.json({ error: "Failed to load the schedule." }, { status: 500 });
  }
}
