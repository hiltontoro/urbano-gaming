import { withRadarEnv } from "@/lib/radar/http/env";
import { joinRadarRoom } from "@/lib/radar/http/handlers";

/** POST /api/radar/rooms/[code]/join: takes the AWAY seat. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withRadarEnv((env) => joinRadarRoom(env, request, params.code));
}
