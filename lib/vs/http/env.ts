import { SupabaseChessRepository } from "../../chess/db/supabaseChessRepository";
import { ChessService } from "../../chess/service";
import { SupabaseCruzaRepository } from "../../cruza/db/supabaseCruzaRepository";
import { CruzaService } from "../../cruza/service";
import { SupabaseDuelRepository } from "../../duel/db/supabaseDuelRepository";
import { DuelService } from "../../duel/service";
import { SupabaseLineaRepository } from "../../linea/db/supabaseLineaRepository";
import { LineaService } from "../../linea/service";
import { SupabaseRadarRepository } from "../../radar/db/supabaseRadarRepository";
import { RadarService } from "../../radar/service";
import { SupabaseNextGameRepository } from "../db/supabaseNextGameRepository";
import { seatOf, type VsRoomView } from "../seat";
import { NextGameService } from "../service";
import type { VsFamily } from "../types";
import { jsonResponse, type VsHttpEnv } from "./handlers";

export async function withVsEnv(run: (env: VsHttpEnv) => Promise<Response>): Promise<Response> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return jsonResponse({ error: "SERVER_MISCONFIGURED" }, 500);
  }
  // Each game reads its own seat, with its own rules for what a token is.
  const rooms: Record<VsFamily, (token: string | null) => Promise<VsRoomView>> = {
    duel: (token) => new DuelService({ repo: new SupabaseDuelRepository(url, key) }).read(token),
    radar: (token) => new RadarService({ repo: new SupabaseRadarRepository(url, key) }).read(token),
    linea: (token) => new LineaService({ repo: new SupabaseLineaRepository(url, key) }).read(token),
    chess: (token) => new ChessService({ repo: new SupabaseChessRepository(url, key) }).read(token),
    cruza: (token) => new CruzaService({ repo: new SupabaseCruzaRepository(url, key) }).read(token),
  };
  return run({
    service: new NextGameService({ repo: new SupabaseNextGameRepository(url, key) }),
    seat: async (family, token) => seatOf(await rooms[family](token)),
  });
}
