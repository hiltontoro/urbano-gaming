import { NextResponse } from "next/server";
import { submitFifaReport } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest } from "@/lib/gaming/fifa/http";
import { FIFA_PHOTO_INPUT_MAX, normalizeResultPhoto } from "@/lib/gaming/fifa/photo";

export const runtime = "nodejs";

const PHOTO_NEEDED = { error: "Add a photo of the final score (JPG, PNG or WebP, up to 4 MB)." };

/** POST (form data) — a player sends the final score with its photo: round, match, goalsA, goalsB, penaltiesA?, penaltiesB?, photo. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  if (Number(request.headers.get("content-length")) > FIFA_PHOTO_INPUT_MAX + 64 * 1024) return NextResponse.json(PHOTO_NEEDED, { status: 413 });

  let fields: Record<string, number | undefined>;
  let jpeg: Buffer;
  try {
    const form = await request.formData();
    const file = form.get("photo");
    if (!file || typeof file === "string") throw new Error("no photo");
    jpeg = await normalizeResultPhoto(Buffer.from(await file.arrayBuffer()));
    const number = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" && value !== "" ? Number(value) : undefined;
    };
    fields = Object.fromEntries(["round", "match", "goalsA", "goalsB", "penaltiesA", "penaltiesB"].map((name) => [name, number(name)]));
  } catch {
    return NextResponse.json(PHOTO_NEEDED, { status: 400 });
  }

  try {
    const member = await context.member();
    if (!member) return NextResponse.json({ error: "Only the players of this match may do that." }, { status: 403 });
    return NextResponse.json(await submitFifaReport(context.repo, context.photos, params.code, member.gamingMemberId, fields, jpeg));
  } catch (err) {
    return fifaFailure(err, "REPORT_FIFA_RESULT");
  }
}
