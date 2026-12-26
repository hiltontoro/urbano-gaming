import { withRadarEnv } from "@/lib/radar/http/env";
import { readRadarRoom } from "@/lib/radar/http/handlers";

/** GET /api/radar/room: the match as the player holding X-Radar-Token may see it. */
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return withRadarEnv((env) => readRadarRoom(env, request));
}
