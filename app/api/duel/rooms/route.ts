import { withDuelEnv } from "@/lib/duel/http/env";
import { createDuelRoom } from "@/lib/duel/http/handlers";

/** POST /api/duel/rooms: creates a duel room; the caller takes the HOME seat. */
export async function POST(request: Request) {
  return withDuelEnv((env) => createDuelRoom(env, request));
}
