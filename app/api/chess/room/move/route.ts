import { withChessEnv } from "@/lib/chess/http/env";
import { playChessMove } from "@/lib/chess/http/handlers";

/** POST /api/chess/room/move: one move. */
export async function POST(request: Request) {
  return withChessEnv((env) => playChessMove(env, request));
}
