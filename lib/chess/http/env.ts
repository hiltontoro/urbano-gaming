import { SupabaseChessRepository } from "../db/supabaseChessRepository";
import { ChessService } from "../service";
import { jsonResponse, type ChessHttpEnv } from "./handlers";

/** The real wiring of the chess routes: Supabase with the server's key, no account. */
export async function withChessEnv(run: (env: ChessHttpEnv) => Promise<Response>): Promise<Response> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return jsonResponse({ error: "SERVER_MISCONFIGURED" }, 500);
  }
  const repo = new SupabaseChessRepository(supabaseUrl, supabaseServiceKey);
  return run({ service: new ChessService({ repo }) });
}
