import { withDuelEnv } from "@/lib/duel/http/env";
import { reportDuelQuestion } from "@/lib/duel/http/handlers";

/** POST /api/duel/room/report: flags the question of a round the player has seen. */
export async function POST(request: Request) {
  return withDuelEnv((env) => reportDuelQuestion(env, request));
}
