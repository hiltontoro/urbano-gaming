import { resolveGamingAuth, SupabaseAuthUserVerifier } from "./auth";
import { SupabaseGamingRepository } from "./db/supabaseGamingRepository";

/**
 * Who may create or join a game: a signed-in URBANO account, playing under its own name. Nobody plays without one
 * (Founder, 2026-12-27). The seat's own token, handed out at that moment, still governs every later request.
 */
export type PlayerAccount =
  // accountId: the account itself (its gaming member id), for what has to know it is the same one and not just the same
  // name (a Level 33 seat). It stays on the server: nothing sent to a phone carries it.
  // nameMayBeShared: another account may carry this name, so the name never proves that a seat is this account's (seat
  // recovery, 2026-12-31). That is an older account without its name's key, and also the one that holds the key while such
  // an older one has the name.
  | { status: "player"; displayName: string; accountId?: string; nameMayBeShared?: true }
  | { status: "sign_in_required" }
  | { status: "profile_incomplete" };

/** Reads the account behind an `Authorization: Bearer <account token>` header. */
export type ResolvePlayer = (authorizationHeader: string | null) => Promise<PlayerAccount>;

export function supabasePlayerResolver(supabaseUrl: string, supabaseServiceKey: string): ResolvePlayer {
  return async (authorizationHeader) => {
    const repo = new SupabaseGamingRepository(supabaseUrl, supabaseServiceKey);
    const state = await resolveGamingAuth(repo, new SupabaseAuthUserVerifier(supabaseUrl, supabaseServiceKey), authorizationHeader);
    if (state.status === "authenticated") {
      const { gamingMemberId, displayName, holdsNoNameKey } = state.gamingMember;
      // A look that fails counts as shared: the worst of that is a name that gets no seat back.
      const shared = holdsNoNameKey === true || (await repo.isDisplayNameShared(state.gamingMember).catch((error) => {
        console.error("PLAYER_ACCOUNT name check failed:", error);
        return true;
      }));
      return { status: "player", displayName, accountId: gamingMemberId, ...(shared ? { nameMayBeShared: true as const } : {}) };
    }
    return { status: state.status === "profile_incomplete" ? "profile_incomplete" : "sign_in_required" };
  };
}

/** The player's name, or what to answer someone who is not a player yet. */
export async function playerOrRefusal(
  resolve: ResolvePlayer,
  request: Request
): Promise<
  | { displayName: string; accountId?: string; nameMayBeShared?: true }
  | { error: "SIGN_IN_REQUIRED" | "PROFILE_INCOMPLETE"; status: 401 | 403 }
> {
  const account = await resolve(request.headers.get("authorization"));
  if (account.status === "player") {
    const { displayName, accountId, nameMayBeShared } = account;
    return { displayName, ...(accountId ? { accountId } : {}), ...(nameMayBeShared ? { nameMayBeShared: true as const } : {}) };
  }
  if (account.status === "profile_incomplete") return { error: "PROFILE_INCOMPLETE", status: 403 };
  return { error: "SIGN_IN_REQUIRED", status: 401 };
}
