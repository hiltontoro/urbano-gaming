import { withDuelEnv } from "@/lib/duel/http/env";
import { requestDuelRematch } from "@/lib/duel/http/handlers";

/** POST /api/duel/room/rematch: both must ask; HOME may change the category. */
export async function POST(request: Request) {
  return withDuelEnv((env) => requestDuelRematch(env, request));
}
