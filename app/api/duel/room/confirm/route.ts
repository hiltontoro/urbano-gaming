import { withDuelEnv } from "@/lib/duel/http/env";
import { confirmDuel } from "@/lib/duel/http/handlers";

/** POST /api/duel/room/confirm: ready. The first match starts when both are. */
export async function POST(request: Request) {
  return withDuelEnv((env) => confirmDuel(env, request));
}
