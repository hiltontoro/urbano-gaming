import { withChessEnv } from "@/lib/chess/http/env";
import { joinChessRoom } from "@/lib/chess/http/handlers";

/** POST /api/chess/rooms/[code]/join: takes the AWAY seat. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withChessEnv((env) => joinChessRoom(env, request, params.code));
}
