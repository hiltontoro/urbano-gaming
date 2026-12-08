import { withDuelEnv } from "@/lib/duel/http/env";
import { readDuelRoom } from "@/lib/duel/http/handlers";

/** GET /api/duel/room: the duel as the player holding X-Duel-Token may see it, with the server's time. */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withDuelEnv((env) => readDuelRoom(env, request));
}
