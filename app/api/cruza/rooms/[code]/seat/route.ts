import { withCruzaEnv } from "@/lib/cruza/http/env";
import { cruzaRoomSeat } from "@/lib/cruza/http/handlers";

/** POST /api/cruza/rooms/[code]/seat: the signed-in account's own seat there; { take: true } moves it to this phone. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withCruzaEnv((env) => cruzaRoomSeat(env, request, params.code));
}
