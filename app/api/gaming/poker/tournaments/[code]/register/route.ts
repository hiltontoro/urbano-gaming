import { NextResponse } from "next/server";
import { leavePokerTournament, registerForPokerTournament } from "@/lib/gaming/poker/tournaments/commands";
import { tournamentFailure, tournamentRequest } from "@/lib/gaming/poker/tournaments/http";

const PROFILE_NEEDED = { error: "Finish creating your account to sign up.", code: "POKER_PROFILE_INCOMPLETE" };

/** POST — sign up with the signed-in account, under its own name. Asking twice changes nothing. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await tournamentRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    if (!member) return NextResponse.json(PROFILE_NEEDED, { status: 403 });
    await registerForPokerTournament(context.repos.tournaments, params.code, member);
    return NextResponse.json({ registered: true });
  } catch (err) {
    return tournamentFailure(err, "REGISTER_POKER_TOURNAMENT");
  }
}

/** DELETE — take my name off, while registration is open. */
export async function DELETE(request: Request, { params }: { params: { code: string } }) {
  const context = await tournamentRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    if (!member) return NextResponse.json(PROFILE_NEEDED, { status: 403 });
    await leavePokerTournament(context.repos.tournaments, params.code, member.gamingMemberId);
    return NextResponse.json({ registered: false });
  } catch (err) {
    return tournamentFailure(err, "LEAVE_POKER_TOURNAMENT");
  }
}
