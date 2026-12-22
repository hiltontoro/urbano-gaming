import { withRadarEnv } from "@/lib/radar/http/env";
import { setupRadarBoard } from "@/lib/radar/http/handlers";

/** POST /api/radar/room/setup: hides the player's figures. */
export async function POST(request: Request) {
  return withRadarEnv((env) => setupRadarBoard(env, request));
}
