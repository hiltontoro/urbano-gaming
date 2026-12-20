import { NextResponse } from "next/server";
import { getSupabaseCredentials, buildCompetitionsRepo, requireGamingMember, requireCompetitionsSchemaReady } from "@/lib/gaming/competitions/httpAuth";
import {
  LIFETIME_MATCHES_NOT_FOUND_MESSAGE,
  createLifetimeMatches,
  lifetimeMatchesFailure,
  parseOpenMatchesRequest,
} from "@/lib/gaming/competitions/lifetimeMatches";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function noStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", NO_STORE["Cache-Control"]);
  return response;
}

/**
 * One answer for everything that is not the active organizer of this competition: a malformed identifier, an unknown competition, an unrelated member, a captain, a
 * scorekeeper, a registrant, an operational grant, a former host. It carries no state, role or match and no hint of whether anything exists, and it is uncached. (The
 * existing authentication boundary still answers 401 first, from the credential alone.)
 */
function notAvailable() {
  return NextResponse.json({ error: LIFETIME_MATCHES_NOT_FOUND_MESSAGE }, { status: 404, headers: NO_STORE });
}

/**
 * POST /api/gaming/competitions/[competitionId]/lifetime-matches — OPEN_LIFETIME_MATCHES (UG-CR-GATE-CFM-027). Makes the three matches of an invite-only pilot from its
 * permanent draw: positions 1 and 2 play the first semifinal, 3 and 4 the second, and the final takes the winner of each. The body is empty: no team, pairing, roster, role,
 * time or actor is ever accepted — the organizer is always the verified caller, and every decision (lock, exact ownership, host revocation, replay, lifecycle, the draw,
 * the matches, the frozen rosters) is made inside the one atomic database operation, so this route is never the only guard.
 *
 * 201 for new matches; 200 for a replay (`alreadyCreated`); 400 for a body that names anything; 404 for anyone who is not the active organizer; 409 for a refusal with its
 * stable code (no draw yet, the wrong state of the competition, no team entries).
 */
export async function POST(request: Request, { params }: { params: { competitionId: string } }) {
  const unavailable = requireCompetitionsSchemaReady();
  if (unavailable) return noStore(unavailable);

  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500, headers: NO_STORE });
  }
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return noStore(auth.errorResponse);

  const competitionId = params?.competitionId;
  if (typeof competitionId !== "string" || !UUID.test(competitionId)) return notAvailable();

  let body: unknown;
  try {
    const text = await request.text();
    body = text.trim() === "" ? undefined : JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400, headers: NO_STORE });
  }

  try {
    parseOpenMatchesRequest(body);
    const repo = buildCompetitionsRepo(credentials);
    const result = await createLifetimeMatches(repo, competitionId, auth.gamingMemberId);
    return NextResponse.json(result, { status: result.alreadyCreated ? 200 : 201, headers: NO_STORE });
  } catch (err) {
    const failure = lifetimeMatchesFailure(err);
    if (failure) return NextResponse.json(failure.body, { status: failure.status, headers: NO_STORE });
    console.error("OPEN_LIFETIME_MATCHES failed:", (err as { code?: string } | null)?.code ?? (err as Error | null)?.name ?? "unknown");
    return NextResponse.json({ error: "Failed to open the matches." }, { status: 500, headers: NO_STORE });
  }
}
