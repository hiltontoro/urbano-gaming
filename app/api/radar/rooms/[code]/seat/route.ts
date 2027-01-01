import { withRadarEnv } from "@/lib/radar/http/env";
import { radarSeat } from "@/lib/radar/http/handlers";

/** POST /api/radar/rooms/[code]/seat: seat recovery ({} asks, { take: true } moves the seat here). */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withRadarEnv((env) => radarSeat(env, request, params.code));
}
