import { isTournamentStructure } from "@/lib/gaming/competitions/tournamentStructure";
import { NextResponse } from "next/server";
import { getSupabaseCredentials, buildCompetitionsRepo, requireGamingMember, statusForCompetitionsError, requireCompetitionsSchemaReady } from "@/lib/gaming/competitions/httpAuth";
import { createCompetition } from "@/lib/gaming/competitions/createCompetition";
import { hasBlockedWord, NAME_PROBLEM_MESSAGE } from "@/lib/gaming/nameRules";
import { isListedFor, toPublicCompetition } from "@/lib/gaming/competitions/organizerAccess";

import { approveOwnEarlyStart, startFailure } from "@/lib/gaming/organizers/commands";
import { buildOrganizerRepo, isUrbanoMember } from "@/lib/gaming/organizers/build";
import { readStart } from "@/lib/gaming/organizers/start";

export const dynamic = "force-dynamic";

/**
 * GET /api/gaming/competitions — every competition the caller may
 * discover. UG-CR-RPT-041 §4/§7: a DRAFT competition is organizer-only —
 * an organizer preparing a tournament before opening it must not be
 * visible to an ordinary member browsing the list. This filter is the
 * actual privacy boundary; it is enforced here, server-side, on every
 * request — never left to client-side presentation alone.
 *
 * UG-CR-GATE-088: a private pilot created through an approved host
 * capability is never enumerable: it is listed only to its own organizer and
 * to members who hold a role in it (see isListedFor), and the host-binding
 * flags are never part of the response.
 *
 * myTeamPlace is set on the ones where the caller holds a place in a team, so
 * «My competitions» can show them without opening each one.
 */
export async function GET(request: Request) {
  const unavailable = requireCompetitionsSchemaReady();
  if (unavailable) return unavailable;

  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  }
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return auth.errorResponse;

  const repo = buildCompetitionsRepo(credentials);
  const [allCompetitions, teamPlaceIds] = await Promise.all([repo.listCompetitions(), repo.listCompetitionIdsWithTeamMembership(auth.gamingMemberId)]);
  const teamPlaces = new Set<string>(teamPlaceIds);
  // Private (host-bound) pilots owned by somebody else are listed only to members who hold a role in them; the role lookup
  // is made only when such a pilot exists, so ordinary requests cost nothing extra.
  const needsInvolvement = allCompetitions.some((c) => c.hostBound === true && c.organizerGamingMemberId !== auth.gamingMemberId);
  const involved = needsInvolvement ? new Set(await repo.listCompetitionIdsInvolvingMember(auth.gamingMemberId)) : new Set<string>();
  const competitions = allCompetitions
    .filter((c) => isListedFor(c, auth.gamingMemberId, involved))
    .map((c) => (teamPlaces.has(c.competitionId) ? { ...toPublicCompetition(c), myTeamPlace: true } : toPublicCompetition(c)));
  return NextResponse.json({ competitions });
}

/**
 * POST /api/gaming/competitions — CREATE_COMPETITION. The caller becomes
 * the organizer; organizerGamingMemberId is always the verified caller's
 * own, never accepted from the body. Requires active platform OPERATIONAL
 * authority — enforced inside the atomic RPC (UG-CR-REV-026 condition 1).
 */
export async function POST(request: Request) {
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

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Expected a competition object." }, { status: 400 });
  }
  const { name, activityKey, structure } = body;
  if (structure !== undefined && !isTournamentStructure(structure)) {
    return NextResponse.json({ error: "Select 4, 8 or 16 teams for knockout, or 5–10 for a league." }, { status: 400 });
  }
  if (typeof name !== "string" || typeof activityKey !== "string") {
    return NextResponse.json({ error: "Invalid competition payload." }, { status: 400 });
  }
  if (hasBlockedWord(name)) {
    return NextResponse.json({ error: NAME_PROBLEM_MESSAGE.NAME_NOT_ALLOWED, code: "NAME_NOT_ALLOWED" }, { status: 400 });
  }

  const repo = buildCompetitionsRepo(credentials);
  try {
    // The database decides who may create (in-person organizers and URBANO's operators), checks the window again and spends
    // the approval of an early start, all in the same step as the creation.
    const { startsAt } = readStart(body.startsAt);
    await approveOwnEarlyStart(buildOrganizerRepo(credentials), { gamingMemberId: auth.gamingMemberId, kind: "IN_PERSON", name, startsAt: body.startsAt },
      isUrbanoMember(credentials, auth.gamingMemberId));
    const competition = await createCompetition(repo, auth.gamingMemberId, name, activityKey, structure, startsAt);
    return NextResponse.json({ competition }, { status: 201 });
  } catch (err) {
    const refused = startFailure(err);
    if (refused) return refused;
    const status = statusForCompetitionsError(err);
    if (status) return NextResponse.json({ error: (err as Error).message }, { status });
    console.error("CREATE_COMPETITION failed:", err);
    return NextResponse.json({ error: "Failed to create competition." }, { status: 500 });
  }
}
