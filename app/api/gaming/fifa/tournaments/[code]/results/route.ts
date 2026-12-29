import { NextResponse } from "next/server";
import { recordFifaResult } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest, jsonBody } from "@/lib/gaming/fifa/http";

/** POST — the organizer records a score. Body: { round, match, goalsA, goalsB, penaltiesA?, penaltiesB? }. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  try {
    await recordFifaResult(context.repo, params.code, context.authUserId, body);
    return NextResponse.json({ recorded: true });
  } catch (err) {
    return fifaFailure(err, "RECORD_FIFA_RESULT");
  }
}
