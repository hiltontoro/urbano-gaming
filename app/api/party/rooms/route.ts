import { withPartyEnv } from "@/lib/party/http/env";
import { createRoom } from "@/lib/party/http/handlers";

/** POST /api/party/rooms — CREATE_PARTY_ROOM (the caller becomes the host). */
export async function POST(request: Request) {
  return withPartyEnv((env) => createRoom(env, request));
}
