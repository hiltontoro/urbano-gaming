import { NextResponse } from "next/server";
import { getSupabaseCredentials, buildCompetitionsRepo, requireGamingMember, statusForCompetitionsError, requireCompetitionsSchemaReady } from "@/lib/gaming/competitions/httpAuth";
import { addCompetitionTeam } from "@/lib/gaming/competitions/addCompetitionTeam";
import { hasBlockedWord, NAME_PROBLEM_MESSAGE } from "@/lib/gaming/nameRules";
import { OPERATOR_DOES_NOT_PLAY, operatorMayNotPlay } from "@/lib/gaming/organizers/build";

/** POST /api/gaming/competitions/[competitionId]/teams — ADD_COMPETITION_TEAM. Organizer-only, DRAFT-only — enforced inside the RPC. */
export async function POST(request: Request, { params }: { params: { competitionId: string } }) {
  const unavailable = requireCompetitionsSchemaReady();
  if (unavailable) return unavailable;

  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  }
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return auth.errorResponse;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const { name, captainGamingMemberId } = body;
  if (typeof name !== "string" || typeof captainGamingMemberId !== "string") {
    return NextResponse.json({ error: "Invalid team payload." }, { status: 400 });
  }
  if (hasBlockedWord(name)) {
    return NextResponse.json({ error: NAME_PROBLEM_MESSAGE.NAME_NOT_ALLOWED, code: "NAME_NOT_ALLOWED" }, { status: 400 });
  }

  if (await operatorMayNotPlay(credentials, captainGamingMemberId)) return NextResponse.json({ error: OPERATOR_DOES_NOT_PLAY }, { status: 403 });

  const repo = buildCompetitionsRepo(credentials);
  try {
    const team = await addCompetitionTeam(repo, params.competitionId, auth.gamingMemberId, name, captainGamingMemberId);
    return NextResponse.json({ team }, { status: 201 });
  } catch (err) {
    const status = statusForCompetitionsError(err);
    if (status) return NextResponse.json({ error: (err as Error).message }, { status });
    console.error("ADD_COMPETITION_TEAM failed:", err);
    return NextResponse.json({ error: "Failed to add team." }, { status: 500 });
  }
}
