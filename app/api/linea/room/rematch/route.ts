import { withLineaEnv } from "@/lib/linea/http/env";
import { requestLineaRematch } from "@/lib/linea/http/handlers";

/** POST /api/linea/room/rematch: asks for another match. */
export async function POST(request: Request) {
  return withLineaEnv((env) => requestLineaRematch(env, request));
}
