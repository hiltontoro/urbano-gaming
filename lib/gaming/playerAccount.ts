import { resolveGamingAuth, SupabaseAuthUserVerifier } from "./auth";
import { SupabaseGamingRepository } from "./db/supabaseGamingRepository";

/**
 * Who may create or join a game: a signed-in URBANO account, playing under its own name. Nobody plays without one
 * (Founder, 2026-12-27). The seat's own token, handed out at that moment, still governs every later request.
 */
export type PlayerAccount =
  | { status: "player"; displayName: string }
  | { status: "sign_in_required" }
  | { status: "profile_incomplete" };

/** Reads the account behind an `Authorization: Bearer <account token>` header. */
export type ResolvePlayer = (authorizationHeader: string | null) => Promise<PlayerAccount>;

export function supabasePlayerResolver(supabaseUrl: string, supabaseServiceKey: string): ResolvePlayer {
  return async (authorizationHeader) => {
    const state = await resolveGamingAuth(
      new SupabaseGamingRepository(supabaseUrl, supabaseServiceKey),
      new SupabaseAuthUserVerifier(supabaseUrl, supabaseServiceKey),
      authorizationHeader
    );
    if (state.status === "authenticated") return { status: "player", displayName: state.gamingMember.displayName };
    return { status: state.status === "profile_incomplete" ? "profile_incomplete" : "sign_in_required" };
  };
}

/** The player's name, or what to answer someone who is not a player yet. */
export async function playerOrRefusal(
  resolve: ResolvePlayer,
  request: Request
): Promise<{ displayName: string } | { error: "SIGN_IN_REQUIRED" | "PROFILE_INCOMPLETE"; status: 401 | 403 }> {
  const account = await resolve(request.headers.get("authorization"));
  if (account.status === "player") return { displayName: account.displayName };
  if (account.status === "profile_incomplete") return { error: "PROFILE_INCOMPLETE", status: 403 };
  return { error: "SIGN_IN_REQUIRED", status: 401 };
}
