import { NextResponse } from "next/server";
import { getMemberHistory } from "@/lib/gaming/poker/getMemberHistory";
import { SupabasePokerRepository } from "@/lib/gaming/poker/db/supabasePokerRepository";
import { PokerAccountRequiredError, PokerProfileIncompleteError, type PokerMemberIdentity } from "@/lib/gaming/poker/types";
import { SupabaseGamingRepository } from "@/lib/gaming/db/supabaseGamingRepository";
import { resolveGamingAuth, SupabaseAuthUserVerifier } from "@/lib/gaming/auth";

/**
 * GET /api/gaming/poker/history — GET_POKER_HISTORY
 *
 * The signed-in member's OWN Poker history: the tables with history they sat at, newest first, with where they finished. The
 * caller's Authorization bearer token is the only input; nothing in the request names whose history to read, so nobody can ask
 * for another player's. Without a signed-in member (401 POKER_ACCOUNT_REQUIRED) or without a finished profile (403
 * POKER_PROFILE_INCOMPLETE) the answer is a refusal, never an empty list.
 */
export async function GET(request: Request) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  }

  const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceKey);

  try {
    const resolveMember = async (): Promise<PokerMemberIdentity> => {
      const authState = await resolveGamingAuth(
        new SupabaseGamingRepository(supabaseUrl, supabaseServiceKey),
        new SupabaseAuthUserVerifier(supabaseUrl, supabaseServiceKey),
        request.headers.get("authorization")
      );
      if (authState.status === "authenticated") {
        return { status: "member", gamingMemberId: authState.gamingMember.gamingMemberId, displayName: authState.gamingMember.displayName };
      }
      return { status: authState.status };
    };
    const history = await getMemberHistory(repo, resolveMember);
    // A member's own record: never shared by a cache between people.
    return NextResponse.json(history, { status: 200, headers: { "cache-control": "private, no-store" } });
  } catch (err) {
    if (err instanceof PokerAccountRequiredError) {
      return NextResponse.json({ code: "POKER_ACCOUNT_REQUIRED", error: "Sign in with your URBANO Gaming account to see your poker history." }, { status: 401 });
    }
    if (err instanceof PokerProfileIncompleteError) {
      return NextResponse.json({ code: "POKER_PROFILE_INCOMPLETE", error: "Finish your URBANO Gaming profile to see your poker history." }, { status: 403 });
    }
    console.error("GET_POKER_HISTORY failed:", err);
    return NextResponse.json({ error: "Failed to read poker history." }, { status: 500 });
  }
}
