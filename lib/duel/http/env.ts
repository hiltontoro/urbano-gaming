import { supabasePlayerResolver } from "../../gaming/playerAccount";
import { SupabaseDuelRepository } from "../db/supabaseDuelRepository";
import { DuelService } from "../service";
import { jsonResponse, type DuelHttpEnv } from "./handlers";

/** The real wiring of the duel routes: Supabase with the server's key, Supabase Auth for the account. */
export async function withDuelEnv(run: (env: DuelHttpEnv) => Promise<Response>): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse({ error: "SERVER_MISCONFIGURED" }, 500);
  }
  const repo = new SupabaseDuelRepository(supabaseUrl, supabaseServiceKey);
  return run({ service: new DuelService({ repo }), player: supabasePlayerResolver(supabaseUrl, supabaseServiceKey) });
}
