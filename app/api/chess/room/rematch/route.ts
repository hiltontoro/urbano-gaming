import { withChessEnv } from "@/lib/chess/http/env";
import { requestChessRematch } from "@/lib/chess/http/handlers";

/** POST /api/chess/room/rematch: asks for another match. */
export async function POST(request: Request) {
  return withChessEnv((env) => requestChessRematch(env, request));
}
