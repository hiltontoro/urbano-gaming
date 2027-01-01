import { withChessEnv } from "@/lib/chess/http/env";
import { chessRoomSeat } from "@/lib/chess/http/handlers";

/** POST /api/chess/rooms/[code]/seat: the signed-in account's own seat there; { take: true } moves it to this phone. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withChessEnv((env) => chessRoomSeat(env, request, params.code));
}
