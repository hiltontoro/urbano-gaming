import { SupabaseAuthUserVerifier, resolveGamingAuth } from "../../gaming/auth";
import { SupabaseGamingRepository } from "../../gaming/db/supabaseGamingRepository";
import { SupabasePartyRepository } from "../db/supabasePartyRepository";
import { ConfesionesService } from "../service/confesionesService";
import { ImpostorService } from "../service/impostorService";
import { PapelitosService } from "../service/papelitosService";
import { PartyService } from "../service/partyService";
import { PizarrazoService } from "../service/pizarrazoService";
import { PuraPajaService } from "../service/puraPajaService";
import { SumazoService } from "../service/sumazoService";
import { jsonResponse, type PartyHttpEnv } from "./handlers";

/** The real wiring of the Party Room routes: Supabase for the room, Supabase Auth for the account. */
export async function withPartyEnv(run: (env: PartyHttpEnv) => Promise<Response>): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse({ error: "SERVER_MISCONFIGURED" }, 500);
  }
  const repo = new SupabasePartyRepository(supabaseUrl, supabaseServiceKey);
  const service = new PartyService({ repo });
  return run({
    service,
    papelitos: new PapelitosService({ party: service, repo }),
    impostor: new ImpostorService({ party: service, repo }),
    pizarrazo: new PizarrazoService({ party: service, repo }),
    confesiones: new ConfesionesService({ party: service, repo }),
    puraPaja: new PuraPajaService({ party: service, repo }),
    sumazo: new SumazoService({ party: service, repo }),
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
