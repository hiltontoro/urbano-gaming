import { NextResponse } from "next/server";
import { getSupabaseCredentials, requireGamingMember } from "@/lib/gaming/predictions/httpAuth";
import { SupabasePuzzleProgressRepository } from "@/lib/gaming/puzzles/db/supabasePuzzleProgressRepository";
import { readClaims } from "@/lib/gaming/puzzles/readClaims";
import { recordSolved } from "@/lib/gaming/puzzles/recordSolved";
import { MAX_CLAIMS } from "@/lib/gaming/puzzles/types";
import { SupabaseRutasRepository } from "@/lib/gaming/rutas/db/supabaseRutasRepository";
import { SupabaseTowersRepository } from "@/lib/gaming/towers/db/supabaseTowersRepository";

// Per-request and private: it answers for the signed-in member only.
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
    credentials,
    gamingMemberId: member.gamingMemberId,
    progress: new SupabasePuzzleProgressRepository(credentials.url, credentials.serviceKey),
  };
}

/**
 * GET /api/gaming/puzzles/progress — the levels of Towers and Rutas the SIGNED-IN member has solved.
 * Whose list it is comes from the verified session only; nothing the client sends can name another member.
 */
export async function GET(request: Request) {
  const who = await signedIn(request);
  if (who.response) return who.response;
  try {
    return answer({ solved: await who.progress.listForMember(who.gamingMemberId) });
  } catch (err) {
    console.error("LIST_PUZZLE_PROGRESS failed:", err);
    return answer({ error: "Failed to load your progress." }, 500);
  }
}

/**
 * POST /api/gaming/puzzles/progress { claims: [{ game, attemptId }] } — saves the levels behind completed attempts.
 * The server reads each attempt itself; the browser never states a level or a move count. Answers with the whole list.
 */
export async function POST(request: Request) {
  const who = await signedIn(request);
  if (who.response) return who.response;

  const claims = readClaims(await request.json().catch(() => null));
  if (!claims) return answer({ error: `claims must be 1 to ${MAX_CLAIMS} entries of { game, attemptId }.` }, 400);

  const { url, serviceKey } = who.credentials;
  try {
    const { saved } = await recordSolved(
      {
        progress: who.progress,
        attempts: { towers: new SupabaseTowersRepository(url, serviceKey), rutas: new SupabaseRutasRepository(url, serviceKey) },
      },
      who.gamingMemberId,
      claims
    );
    return answer({ saved, solved: await who.progress.listForMember(who.gamingMemberId) });
  } catch (err) {
    console.error("RECORD_PUZZLE_PROGRESS failed:", err);
    return answer({ error: "Failed to save your progress." }, 500);
  }
}
