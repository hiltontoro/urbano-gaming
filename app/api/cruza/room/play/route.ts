import { withCruzaEnv } from "@/lib/cruza/http/env";
import { playCruzaTurn } from "@/lib/cruza/http/handlers";

/** POST /api/cruza/room/play: one turn's letters. */
export async function POST(request: Request) {
  return withCruzaEnv((env) => playCruzaTurn(env, request));
}
