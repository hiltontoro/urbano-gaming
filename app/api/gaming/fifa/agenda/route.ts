import { NextResponse } from "next/server";
import { fifaAgenda } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest } from "@/lib/gaming/fifa/http";

export const dynamic = "force-dynamic";

/** GET — the signed-in player's FIFA matches still ahead (fifaAgenda). */
export async function GET(request: Request) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    return NextResponse.json({ items: member ? await fifaAgenda(context.repo, member.gamingMemberId) : [] });
  } catch (err) {
    return fifaFailure(err, "FIFA_AGENDA");
  }
}
