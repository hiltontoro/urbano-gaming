import { withDuelEnv } from "@/lib/duel/http/env";
import { answerDuelRound } from "@/lib/duel/http/handlers";

/** POST /api/duel/room/answer: one answer per player and round. */
export async function POST(request: Request) {
  return withDuelEnv((env) => answerDuelRound(env, request));
}
