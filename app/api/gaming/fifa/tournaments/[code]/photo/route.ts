import { readFifaPhoto } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest } from "@/lib/gaming/fifa/http";

export const dynamic = "force-dynamic";

/** GET ?round=&match=&side=A|B — the photo a player sent, for the organizer and the two players of that match. */
export async function GET(request: Request, { params }: { params: { code: string } }) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  const query = new URL(request.url).searchParams;
  try {
    const member = await context.member();
    const photo = await readFifaPhoto(
      context.repo,
      context.photos,
      params.code,
      { authUserId: context.authUserId, gamingMemberId: member?.gamingMemberId ?? null },
      { round: Number(query.get("round")), match: Number(query.get("match")), side: query.get("side") ?? "" }
    );
    return new Response(new Uint8Array(photo), {
      headers: { "content-type": "image/jpeg", "x-content-type-options": "nosniff", "cache-control": "no-store", "content-disposition": "inline" },
    });
  } catch (err) {
    return fifaFailure(err, "READ_FIFA_PHOTO");
  }
}
