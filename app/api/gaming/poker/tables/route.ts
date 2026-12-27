import { NextResponse } from "next/server";
import { createTable } from "@/lib/gaming/poker/createTable";
import { signedInHost } from "@/lib/gaming/hostSignIn";
import { recordRoomOwner, SupabaseRoomOwnerRepository } from "@/lib/gaming/roomOwners";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import { mayOpenTournamentTable } from "@/lib/gaming/poker/tournamentOrganizer";
import { buildCompetitionsRepo, isCompetitionsSchemaReady, requireGamingMember } from "@/lib/gaming/competitions/httpAuth";
import { hasOrganizerAccess } from "@/lib/gaming/competitions/administration";

/**
 * POST /api/gaming/poker/tables — CREATE_POKER_TABLE
 *
 * Host-initiated only, by a signed-in account — the same rule as POST
 * /api/sessions. No Gaming Member profile is needed, and the host token
 * returned here is still this table's entire host authority.
 * Body fields are all optional gameplay config (maxSeats, startingStack,
 * smallBlind, bigBlind) — createTable.ts applies sane defaults and
 * validates whatever is supplied. recordsHistory: true makes a table with history: its seats belong to signed-in members
 * and what is played there is kept against their accounts (only the creator, who is signed in already, can ask for it).
 * tournament: { preset?, levelMinutes?, levels?, advanceCount?, timeLimitMinutes? } makes a TOURNAMENT table (always a table with
 * history): blinds that rise on a clock, nobody sits out, and a table that ends by itself — see lib/gaming/poker/tournament.ts.
 * Only a competition organizer may ask for one (lib/gaming/poker/tournamentOrganizer.ts): anyone else is answered 403
 * ORGANIZER_REQUIRED before anything is created. A request without a `tournament` never asks Competitions anything.
 */
export async function POST(request: Request) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500 }
    );
  }

  const host = await signedInHost(request, supabaseUrl, supabaseServiceKey);
  if (host.refusal) return host.refusal;

  let body: Record<string, unknown> = {};
  try {
    const text = await request.text();
    if (text.trim().length > 0) body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const { maxSeats, startingStack, smallBlind, bigBlind, recordsHistory, tournament } = body;
  const config: {
    maxSeats?: number;
    startingStack?: number;
    smallBlind?: number;
    bigBlind?: number;
    recordsHistory?: boolean;
    tournament?: unknown;
  } = {};
  if (recordsHistory === true) config.recordsHistory = true;
  // Handed over as it came: createTable checks every part of it (and answers a message starting "Poker table" that becomes a 400).
  if (tournament !== undefined && tournament !== null) {
    // Before anything is created: a tournament table is for competition organizers (Competitions' own answer).
    const credentials = { url: supabaseUrl, serviceKey: supabaseServiceKey };
    const opening = await mayOpenTournamentTable({
      competitionsReady: isCompetitionsSchemaReady(),
      resolveMemberId: async () => {
        const member = await requireGamingMember(request, credentials);
        return "gamingMemberId" in member ? member.gamingMemberId : null;
      },
      isOrganizer: (gamingMemberId) => hasOrganizerAccess(buildCompetitionsRepo(credentials), gamingMemberId),
    });
    if (!opening.allowed) {
      return NextResponse.json({ error: opening.error, code: opening.code }, { status: opening.status });
    }
    config.tournament = tournament;
  }
  if (typeof maxSeats === "number") config.maxSeats = maxSeats;
  if (typeof startingStack === "number") config.startingStack = startingStack;
  if (typeof smallBlind === "number") config.smallBlind = smallBlind;
  if (typeof bigBlind === "number") config.bigBlind = bigBlind;

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    const result = await createTable(repo, config);
    await recordRoomOwner(new SupabaseRoomOwnerRepository(supabaseUrl, supabaseServiceKey), { kind: "POKER_TABLE", id: result.pokerTableId }, host.authUserId);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Poker table")) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("CREATE_POKER_TABLE failed:", err);
    return NextResponse.json(
      { error: "Failed to create poker table." },
      { status: 500 }
    );
  }
}
