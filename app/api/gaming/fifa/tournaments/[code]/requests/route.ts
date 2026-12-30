import { NextResponse } from "next/server";
import { decideFifaRequest } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest, jsonBody } from "@/lib/gaming/fifa/http";

/** POST — the organizer accepts a request, or does not. Body: { requestId, accept }. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  try {
    await decideFifaRequest(context.repo, params.code, context.authUserId, body);
    return NextResponse.json({ decided: true });
  } catch (err) {
    return fifaFailure(err, "DECIDE_FIFA_REQUEST");
  }
}
