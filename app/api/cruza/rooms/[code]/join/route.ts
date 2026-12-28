import { withCruzaEnv } from "@/lib/cruza/http/env";
import { joinCruzaRoom } from "@/lib/cruza/http/handlers";

/** POST /api/cruza/rooms/[code]/join: takes the AWAY seat. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withCruzaEnv((env) => joinCruzaRoom(env, request, params.code));
}
