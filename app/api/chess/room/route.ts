import { withChessEnv } from "@/lib/chess/http/env";
import { readChessRoom } from "@/lib/chess/http/handlers";

/** GET /api/chess/room: the match as the player holding X-Chess-Token may see it. */
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return withChessEnv((env) => readChessRoom(env, request));
}
