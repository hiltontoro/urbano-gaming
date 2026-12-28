import { withChessEnv } from "@/lib/chess/http/env";
import { resignChessMatch } from "@/lib/chess/http/handlers";

/** POST /api/chess/room/resign: gives the match up. */
export async function POST(request: Request) {
  return withChessEnv((env) => resignChessMatch(env, request));
}
