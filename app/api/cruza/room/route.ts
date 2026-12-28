import { withCruzaEnv } from "@/lib/cruza/http/env";
import { readCruzaRoom } from "@/lib/cruza/http/handlers";

/** GET /api/cruza/room: the match as the player holding X-Cruza-Token may see it. */
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return withCruzaEnv((env) => readCruzaRoom(env, request));
}
