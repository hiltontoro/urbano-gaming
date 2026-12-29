import { NextResponse } from "next/server";
import { createFifaTournament, listFifaTournaments } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest, jsonBody } from "@/lib/gaming/fifa/http";
import { mayOpenTournamentTable } from "@/lib/gaming/poker/tournamentOrganizer";
import { buildCompetitionsRepo, isCompetitionsSchemaReady } from "@/lib/gaming/competitions/httpAuth";
import { hasOrganizerAccess } from "@/lib/gaming/competitions/administration";

export const dynamic = "force-dynamic";

/** GET — what Competitions lists for the signed-in account (listFifaTournaments). */
export async function GET(request: Request) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    return NextResponse.json(
      await listFifaTournaments(context.repo, { authUserId: context.authUserId, gamingMemberId: member?.gamingMemberId ?? null })
    );
  } catch (err) {
    return fifaFailure(err, "LIST_FIFA_TOURNAMENTS");
  }
}

/** POST — a competition organizer opens a tournament. Body: { name, playerLimit }. */
export async function POST(request: Request) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });

  // The same rule, and the same answers, as for a Poker tournament.
  const opening = await mayOpenTournamentTable({
    competitionsReady: isCompetitionsSchemaReady(),
    resolveMemberId: async () => (await context.member())?.gamingMemberId ?? null,
    isOrganizer: (id) => hasOrganizerAccess(buildCompetitionsRepo({ url: context.url, serviceKey: context.serviceKey }), id),
  });
  if (!opening.allowed) return NextResponse.json({ error: opening.error, code: opening.code }, { status: opening.status });

  try {
    const tournament = await createFifaTournament(context.repo, context.authUserId, body);
    return NextResponse.json({ code: tournament.code }, { status: 201 });
  } catch (err) {
    return fifaFailure(err, "CREATE_FIFA_TOURNAMENT");
  }
}
