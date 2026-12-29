import { NextResponse } from "next/server";
import { drawFifaTournament } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest } from "@/lib/gaming/fifa/http";

/** POST — the organizer closes registration and draws the bracket. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    await drawFifaTournament(context.repo, params.code, context.authUserId);
    return NextResponse.json({ drawn: true });
  } catch (err) {
    return fifaFailure(err, "DRAW_FIFA_TOURNAMENT");
  }
}
