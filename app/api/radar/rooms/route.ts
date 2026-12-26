import { withRadarEnv } from "@/lib/radar/http/env";
import { createRadarRoom } from "@/lib/radar/http/handlers";

/** POST /api/radar/rooms: creates a Radar room; the caller takes the HOME seat. */
export async function POST(request: Request) {
  return withRadarEnv((env) => createRadarRoom(env, request));
}
