import { withPartyEnv } from "@/lib/party/http/env";
import { joinRoom } from "@/lib/party/http/handlers";

/** POST /api/party/rooms/[code]/join — JOIN_PARTY_ROOM. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withPartyEnv((env) => joinRoom(env, request, params.code));
}
