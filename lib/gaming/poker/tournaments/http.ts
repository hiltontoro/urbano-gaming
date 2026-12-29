import { NextResponse } from "next/server";
import { SupabasePokerRepository } from "../db/supabasePokerRepository";
import { SupabaseGamingRepository } from "../../db/supabaseGamingRepository";
import { resolveGamingAuth, SupabaseAuthUserVerifier } from "../../auth";
import { SupabasePokerTournamentRepository } from "./supabaseRepository";
import {
  PokerTournamentAccessDeniedError,
  PokerTournamentFullError,
  PokerTournamentNotFoundError,
  PokerTournamentRegistrationClosedError,
  PokerTournamentTooFewPlayersError,
  PokerTournamentInputError,
} from "./types";

/** What the tournament routes share. Every one of them needs a signed-in account. */
export async function tournamentRequest(request: Request) {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return { refusal: NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 }) };
  }
  const verifier = new SupabaseAuthUserVerifier(url, serviceKey);
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  const verified = match ? await verifier.verifyAccessToken(match[1]) : null;
  if (!verified) {
    return { refusal: NextResponse.json({ error: "Sign in to take part.", code: "SIGN_IN_REQUIRED" }, { status: 401 }) };
  }
  return {
    url,
    serviceKey,
    authUserId: verified.authUserId,
    repos: { tournaments: new SupabasePokerTournamentRepository(url, serviceKey), poker: new SupabasePokerRepository(url, serviceKey) },
    /** The account's member profile, or null while the profile is unfinished. */
    async member() {
      const state = await resolveGamingAuth(new SupabaseGamingRepository(url, serviceKey), verifier, request.headers.get("authorization"));
      return state.status === "authenticated" ? state.gamingMember : null;
    },
  };
}

export function tournamentFailure(err: unknown, what: string): NextResponse {
  if (err instanceof PokerTournamentNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 });
  if (err instanceof PokerTournamentAccessDeniedError) return NextResponse.json({ error: err.message }, { status: 403 });
  if (
    err instanceof PokerTournamentFullError ||
    err instanceof PokerTournamentRegistrationClosedError ||
    err instanceof PokerTournamentTooFewPlayersError
  ) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  if (err instanceof PokerTournamentInputError) return NextResponse.json({ error: err.message }, { status: 400 });
  console.error(`${what} failed:`, err);
  return NextResponse.json({ error: "Something went wrong with the tournament." }, { status: 500 });
}
