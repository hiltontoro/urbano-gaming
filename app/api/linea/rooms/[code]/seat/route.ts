import { withLineaEnv } from "@/lib/linea/http/env";
import { lineaRoomSeat } from "@/lib/linea/http/handlers";

/** POST /api/linea/rooms/[code]/seat: the signed-in account's own seat there; { take: true } moves it to this phone. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withLineaEnv((env) => lineaRoomSeat(env, request, params.code));
}
