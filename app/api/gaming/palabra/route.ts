import { NextResponse } from "next/server";
import { getSupabaseCredentials, requireGamingMember } from "@/lib/gaming/predictions/httpAuth";
import { SupabasePalabraRepository } from "@/lib/palabra/db/supabaseRepository";
import { PalabraService } from "@/lib/palabra/service";
import { PalabraError } from "@/lib/palabra/types";

// Per-request and private: it answers for the signed-in member only. There is no playing without an account.
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

async function signedIn(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return { response: answer({ error: "Server misconfiguration: Supabase credentials not set." }, 500) };
  const member = await requireGamingMember(request, credentials);
  if ("errorResponse" in member) {
    member.errorResponse.headers.set("Cache-Control", "no-store");
    return { response: member.errorResponse };
  }
  return {
    gamingMemberId: member.gamingMemberId,
    service: new PalabraService(new SupabasePalabraRepository(credentials.url, credentials.serviceKey)),
  };
}

/** GET /api/gaming/palabra — today's game of the signed-in member. */
export async function GET(request: Request) {
  const who = await signedIn(request);
  if (who.response) return who.response;
  try {
    return answer(await who.service.view(who.gamingMemberId));
  } catch (err) {
    console.error("READ_PALABRA failed:", err);
    return answer({ error: "Failed to load today's word." }, 500);
  }
}

/** POST /api/gaming/palabra { word, day } — one try. */
export async function POST(request: Request) {
  const who = await signedIn(request);
  if (who.response) return who.response;

  const body = (await request.json().catch(() => null)) as { word?: unknown; day?: unknown } | null;
  if (typeof body?.word !== "string" || body.word.length > 20 || typeof body.day !== "string") {
    return answer({ error: "word and day are required." }, 400);
  }
  try {
    return answer(await who.service.guess(who.gamingMemberId, { word: body.word, day: body.day }));
  } catch (err) {
    if (err instanceof PalabraError) return answer({ error: err.code, code: err.code }, err.code === "NOT_A_WORD" ? 422 : 409);
    console.error("GUESS_PALABRA failed:", err);
    return answer({ error: "Failed to save your try." }, 500);
  }
}
