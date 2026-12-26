import { withLineaEnv } from "@/lib/linea/http/env";
import { readLineaRoom } from "@/lib/linea/http/handlers";

/** GET /api/linea/room: the match as the player holding X-Linea-Token may see it. */
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return withLineaEnv((env) => readLineaRoom(env, request));
}
