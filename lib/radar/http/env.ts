import { supabasePlayerResolver } from "../../gaming/playerAccount";
import { SupabaseRadarRepository } from "../db/supabaseRadarRepository";
import { RadarService } from "../service";
import { jsonResponse, type RadarHttpEnv } from "./handlers";

/** The real wiring of the Radar routes: Supabase with the server's key, Supabase Auth for the account. */
export async function withRadarEnv(run: (env: RadarHttpEnv) => Promise<Response>): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse({ error: "SERVER_MISCONFIGURED" }, 500);
  }
  const repo = new SupabaseRadarRepository(supabaseUrl, supabaseServiceKey);
  return run({ service: new RadarService({ repo }), player: supabasePlayerResolver(supabaseUrl, supabaseServiceKey) });
}
