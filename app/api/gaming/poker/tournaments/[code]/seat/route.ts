import { NextResponse } from "next/server";
import { drawPokerTournamentTables } from "@/lib/gaming/poker/tournaments/commands";
import { tournamentFailure, tournamentRequest } from "@/lib/gaming/poker/tournaments/http";
import { recordRoomOwner, SupabaseRoomOwnerRepository } from "@/lib/gaming/roomOwners";

/** POST — the organizer draws the tables. Registration closes; asking again once it is done changes nothing. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await tournamentRequest(request);
  if ("refusal" in context) return context.refusal;
  const owners = new SupabaseRoomOwnerRepository(context.url, context.serviceKey);
  try {
    await drawPokerTournamentTables(context.repos, params.code, context.authUserId, {
      onTableCreated: (id) => recordRoomOwner(owners, { kind: "POKER_TABLE", id }, context.authUserId),
    });
    return NextResponse.json({ seated: true });
  } catch (err) {
    return tournamentFailure(err, "SEAT_POKER_TOURNAMENT");
  }
}
