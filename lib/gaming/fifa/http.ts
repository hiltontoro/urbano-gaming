import { NextResponse } from "next/server";
import { SupabaseGamingRepository } from "../db/supabaseGamingRepository";
import { resolveGamingAuth, SupabaseAuthUserVerifier } from "../auth";
import { SupabaseFifaPhotoStore, SupabaseFifaRepository } from "./supabaseRepository";
import {
  FifaAccessDeniedError,
  FifaCancelledError,
  FifaChangedError,
  FifaNotStartedError,
  FifaGamertagRequiredError,
  FifaInputError,
  FifaMatchNotOpenError,
  FifaNotYourMatchError,
  FifaPhotoNotFoundError,
  FifaRegistrationClosedError,
  FifaRequestNotFoundError,
  FifaTooFewPlayersError,
  FifaTournamentFullError,
  FifaTournamentNotFoundError,
} from "./types";

/** What the FIFA tournament routes share. Every one of them needs a signed-in account. */
export async function fifaRequest(request: Request) {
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
    repo: new SupabaseFifaRepository(url, serviceKey),
    photos: new SupabaseFifaPhotoStore(url, serviceKey),
    /** The account's member profile, or null while the profile is unfinished. */
    async member() {
      const state = await resolveGamingAuth(new SupabaseGamingRepository(url, serviceKey), verifier, request.headers.get("authorization"));
      return state.status === "authenticated" ? state.gamingMember : null;
    },
  };
}

export async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

export function fifaFailure(err: unknown, what: string): NextResponse {
  if (err instanceof FifaPhotoNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 });
  if (err instanceof FifaRequestNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 });
  if (err instanceof FifaNotYourMatchError) return NextResponse.json({ error: err.message }, { status: 403 });
  if (err instanceof FifaTournamentNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 });
  if (err instanceof FifaAccessDeniedError) return NextResponse.json({ error: err.message }, { status: 403 });
  if (
    err instanceof FifaCancelledError ||
    err instanceof FifaNotStartedError ||
    err instanceof FifaGamertagRequiredError ||
    err instanceof FifaTournamentFullError ||
    err instanceof FifaRegistrationClosedError ||
    err instanceof FifaTooFewPlayersError ||
    err instanceof FifaMatchNotOpenError ||
    err instanceof FifaChangedError
  ) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  if (err instanceof FifaInputError) return NextResponse.json({ error: err.message }, { status: 400 });
  console.error(`${what} failed:`, err);
  return NextResponse.json({ error: "Something went wrong with the tournament." }, { status: 500 });
}
