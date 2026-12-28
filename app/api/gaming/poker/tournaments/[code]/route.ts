import { NextResponse } from "next/server";
import { advancePokerTournament, findPokerTournament, viewPokerTournament } from "@/lib/gaming/poker/tournaments/commands";
import { tournamentFailure, tournamentRequest } from "@/lib/gaming/poker/tournaments/http";
import { recordRoomOwner, SupabaseRoomOwnerRepository } from "@/lib/gaming/roomOwners";

export const dynamic = "force-dynamic";

/**
 * GET — what this account may see of the tournament (viewPokerTournament decides). Looking is also what moves it on: when every
 * table of a round is closed, the next one is drawn here, whoever is looking.
 */
export async function GET(request: Request, { params }: { params: { code: string } }) {
  const context = await tournamentRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    try {
      const owners = new SupabaseRoomOwnerRepository(context.url, context.serviceKey);
      const host = (await findPokerTournament(context.repos.tournaments, params.code)).hostAuthUserId;
      await advancePokerTournament(context.repos, params.code, {
        onTableCreated: (id) => recordRoomOwner(owners, { kind: "POKER_TABLE", id }, host),
      });
    } catch (err) {
      // What is there is still shown; the next look tries again.
      console.error("ADVANCE_POKER_TOURNAMENT failed:", err);
    }
    const member = await context.member();
    const view = await viewPokerTournament(context.repos, params.code, {
      authUserId: context.authUserId,
      gamingMemberId: member?.gamingMemberId ?? null,
    });
    return NextResponse.json(view);
  } catch (err) {
    return tournamentFailure(err, "VIEW_POKER_TOURNAMENT");
  }
}
