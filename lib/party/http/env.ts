import { SupabaseAuthUserVerifier, resolveGamingAuth } from "../../gaming/auth";
import { SupabaseGamingRepository } from "../../gaming/db/supabaseGamingRepository";
import { SupabasePartyRepository } from "../db/supabasePartyRepository";
import { PartyService } from "../service/partyService";
import { jsonResponse, type PartyHttpEnv } from "./handlers";

/** The real wiring of the Party Room routes: Supabase for the room, Supabase Auth for the account. */
export async function withPartyEnv(run: (env: PartyHttpEnv) => Promise<Response>): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse({ error: "SERVER_MISCONFIGURED" }, 500);
  }
  return run({
    service: new PartyService({ repo: new SupabasePartyRepository(supabaseUrl, supabaseServiceKey) }),
    async resolveAccount(authorizationHeader) {
      // A guest never touches Supabase Auth.
      if (!authorizationHeader) return { status: "guest" };
      const state = await resolveGamingAuth(
        new SupabaseGamingRepository(supabaseUrl, supabaseServiceKey),
        new SupabaseAuthUserVerifier(supabaseUrl, supabaseServiceKey),
        authorizationHeader
      );
      if (state.status === "authenticated") {
        return {
          status: "authenticated",
          accountId: state.gamingMember.gamingMemberId,
          displayName: state.gamingMember.displayName,
        };
      }
      return { status: state.status };
    },
  });
}
