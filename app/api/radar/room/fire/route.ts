import { withRadarEnv } from "@/lib/radar/http/env";
import { fireRadarShot } from "@/lib/radar/http/handlers";

/** POST /api/radar/room/fire: one shot at the rival's board. */
export async function POST(request: Request) {
  return withRadarEnv((env) => fireRadarShot(env, request));
}
