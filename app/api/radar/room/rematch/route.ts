import { withRadarEnv } from "@/lib/radar/http/env";
import { requestRadarRematch } from "@/lib/radar/http/handlers";

/** POST /api/radar/room/rematch: asks for another match. */
export async function POST(request: Request) {
  return withRadarEnv((env) => requestRadarRematch(env, request));
}
