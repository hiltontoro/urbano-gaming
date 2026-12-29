import { NextResponse } from "next/server";
import { viewFifaTournament } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest } from "@/lib/gaming/fifa/http";

export const dynamic = "force-dynamic";

/** GET — what this account may see of the tournament (viewFifaTournament decides). */
export async function GET(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    return NextResponse.json(
      await viewFifaTournament(context.repo, params.code, { authUserId: context.authUserId, gamingMemberId: member?.gamingMemberId ?? null })
    );
  } catch (err) {
    return fifaFailure(err, "VIEW_FIFA_TOURNAMENT");
  }
}
