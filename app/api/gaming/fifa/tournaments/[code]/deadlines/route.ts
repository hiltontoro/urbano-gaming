import { NextResponse } from "next/server";
import { setFifaDeadline } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest, jsonBody } from "@/lib/gaming/fifa/http";

/** POST — the organizer sets the day a round has to be played by. Body: { round, dueOn: "YYYY-MM-DD" | null }. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  try {
    await setFifaDeadline(context.repo, params.code, context.authUserId, body);
    return NextResponse.json({ saved: true });
  } catch (err) {
    return fifaFailure(err, "SET_FIFA_DEADLINE");
  }
}
