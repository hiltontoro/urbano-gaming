import { withDuelEnv } from "@/lib/duel/http/env";
import { joinDuelRoom } from "@/lib/duel/http/handlers";

/** POST /api/duel/rooms/[code]/join: takes the AWAY seat. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withDuelEnv((env) => joinDuelRoom(env, request, params.code));
}
