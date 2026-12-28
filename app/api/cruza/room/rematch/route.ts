import { withCruzaEnv } from "@/lib/cruza/http/env";
import { requestCruzaRematch } from "@/lib/cruza/http/handlers";

/** POST /api/cruza/room/rematch: asks for another crossword. */
export async function POST(request: Request) {
  return withCruzaEnv((env) => requestCruzaRematch(env, request));
}
