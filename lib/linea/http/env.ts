import { supabasePlayerResolver } from "../../gaming/playerAccount";
import { SupabaseLineaRepository } from "../db/supabaseLineaRepository";
import { LineaService } from "../service";
import { jsonResponse, type LineaHttpEnv } from "./handlers";

/** The real wiring of the line games' routes: Supabase with the server's key, Supabase Auth for the account. */
export async function withLineaEnv(run: (env: LineaHttpEnv) => Promise<Response>): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse({ error: "SERVER_MISCONFIGURED" }, 500);
  }
  const repo = new SupabaseLineaRepository(supabaseUrl, supabaseServiceKey);
  return run({ service: new LineaService({ repo }), player: supabasePlayerResolver(supabaseUrl, supabaseServiceKey) });
}
