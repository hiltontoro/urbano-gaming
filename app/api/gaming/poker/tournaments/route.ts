import { NextResponse } from "next/server";
import { createPokerTournament } from "@/lib/gaming/poker/tournaments/commands";
import { tournamentFailure, tournamentRequest } from "@/lib/gaming/poker/tournaments/http";
import { mayOpenTournamentTable } from "@/lib/gaming/poker/tournamentOrganizer";
import { buildCompetitionsRepo, isCompetitionsSchemaReady } from "@/lib/gaming/competitions/httpAuth";
import { hasOrganizerAccess } from "@/lib/gaming/competitions/administration";

export const dynamic = "force-dynamic";

/** GET /api/gaming/poker/tournaments — the tournaments the signed-in account organizes, newest first. */
export async function GET(request: Request) {
  const context = await tournamentRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const mine = await context.repos.tournaments.listByHost(context.authUserId);
    return NextResponse.json({ tournaments: mine.map((t) => ({ code: t.code, name: t.name, status: t.status })) });
  } catch (err) {
    return tournamentFailure(err, "LIST_POKER_TOURNAMENTS");
  }
}

/**
 * POST /api/gaming/poker/tournaments — a competition organizer opens a multi-table tournament.
 * Body: { name, playerLimit, startingStack?, roundMinutes, finalLevelMinutes }.
 */
export async function POST(request: Request) {
  const context = await tournamentRequest(request);
  if ("refusal" in context) return context.refusal;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const opening = await mayOpenTournamentTable({
    competitionsReady: isCompetitionsSchemaReady(),
    resolveMemberId: async () => (await context.member())?.gamingMemberId ?? null,
    isOrganizer: (id) => hasOrganizerAccess(buildCompetitionsRepo({ url: context.url, serviceKey: context.serviceKey }), id),
  });
  if (!opening.allowed) return NextResponse.json({ error: opening.error, code: opening.code }, { status: opening.status });

  try {
    const tournament = await createPokerTournament(context.repos.tournaments, context.authUserId, body ?? {});
    return NextResponse.json({ code: tournament.code }, { status: 201 });
  } catch (err) {
    return tournamentFailure(err, "CREATE_POKER_TOURNAMENT");
  }
}
