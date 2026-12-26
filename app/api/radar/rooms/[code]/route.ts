import { withRadarEnv } from "@/lib/radar/http/env";
import { previewRadarRoom } from "@/lib/radar/http/handlers";

/** GET /api/radar/rooms/[code]: the challenger's name and whether there is room. */
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: { params: { code: string } }) {
  return withRadarEnv((env) => previewRadarRoom(env, params.code));
}
