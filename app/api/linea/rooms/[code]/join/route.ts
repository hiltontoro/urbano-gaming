import { withLineaEnv } from "@/lib/linea/http/env";
import { joinLineaRoom } from "@/lib/linea/http/handlers";

/** POST /api/linea/rooms/[code]/join: takes the AWAY seat. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withLineaEnv((env) => joinLineaRoom(env, request, params.code));
}
