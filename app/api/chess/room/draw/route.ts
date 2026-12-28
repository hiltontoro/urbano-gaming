import { withChessEnv } from "@/lib/chess/http/env";
import { answerChessDraw } from "@/lib/chess/http/handlers";

/** POST /api/chess/room/draw: offers, accepts or declines a draw. */
export async function POST(request: Request) {
  return withChessEnv((env) => answerChessDraw(env, request));
}
