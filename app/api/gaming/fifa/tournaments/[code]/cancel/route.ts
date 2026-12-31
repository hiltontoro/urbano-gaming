import { NextResponse } from "next/server";
import { cancelOwnFifaTournament } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest, jsonBody } from "@/lib/gaming/fifa/http";

export const dynamic = "force-dynamic";

/** POST — the organizer cancels their own tournament, saying why. The players see the reason. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  try {
    await cancelOwnFifaTournament(context.repo, params.code, context.authUserId, body.reason);
    return NextResponse.json({ cancelled: true });
  } catch (err) {
    return fifaFailure(err, "CANCEL_FIFA_TOURNAMENT");
  }
}
