import { withLineaEnv } from "@/lib/linea/http/env";
import { playLineaMove } from "@/lib/linea/http/handlers";

/** POST /api/linea/room/move: one move. */
export async function POST(request: Request) {
  return withLineaEnv((env) => playLineaMove(env, request));
}
