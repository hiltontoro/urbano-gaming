import { NextResponse } from "next/server";
import { saveFifaGamertag } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest, jsonBody } from "@/lib/gaming/fifa/http";

export const dynamic = "force-dynamic";

const PROFILE_NEEDED = { error: "Finish creating your account to sign up.", code: "PROFILE_INCOMPLETE" };

/** GET — the signed-in account's console and gamertag, or null. */
export async function GET(request: Request) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    if (!member) return NextResponse.json(PROFILE_NEEDED, { status: 403 });
    const saved = await context.repo.getGamertags([member.gamingMemberId]);
    return NextResponse.json({ gamertag: saved.get(member.gamingMemberId) ?? null });
  } catch (err) {
    return fifaFailure(err, "READ_FIFA_GAMERTAG");
  }
}

/** PUT { platform: "PS5"|"XBOX", gamertag } — only ever the caller's own. */
export async function PUT(request: Request) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Choose your console." }, { status: 400 });
  try {
    const member = await context.member();
    if (!member) return NextResponse.json(PROFILE_NEEDED, { status: 403 });
    return NextResponse.json({ gamertag: await saveFifaGamertag(context.repo, member.gamingMemberId, body) });
  } catch (err) {
    return fifaFailure(err, "SAVE_FIFA_GAMERTAG");
  }
}
