import { NextResponse } from "next/server";
import { leaveFifaTournament, registerForFifaTournament } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest } from "@/lib/gaming/fifa/http";
import { isUrbanoMember } from "@/lib/gaming/organizers/build";

const PROFILE_NEEDED = { error: "Finish creating your account to sign up.", code: "PROFILE_INCOMPLETE" };

/** POST — sign up, or ask to, with the signed-in account under its own name. Asking twice changes nothing. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    if (!member) return NextResponse.json(PROFILE_NEEDED, { status: 403 });
    if (await isUrbanoMember(context, member.gamingMemberId)()) {
      return NextResponse.json({ error: "The administration account does not play in tournaments." }, { status: 403 });
    }
    const status = await registerForFifaTournament(context.repo, params.code, member);
    return NextResponse.json({ registered: status === "REGISTERED", status });
  } catch (err) {
    return fifaFailure(err, "REGISTER_FIFA_TOURNAMENT");
  }
}

/** DELETE — take my name off, or cancel my request, while registration is open. */
export async function DELETE(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    if (!member) return NextResponse.json(PROFILE_NEEDED, { status: 403 });
    await leaveFifaTournament(context.repo, params.code, member.gamingMemberId);
    return NextResponse.json({ registered: false });
  } catch (err) {
    return fifaFailure(err, "LEAVE_FIFA_TOURNAMENT");
  }
}
