import { withCruzaEnv } from "@/lib/cruza/http/env";
import { resignCruzaMatch } from "@/lib/cruza/http/handlers";

/** POST /api/cruza/room/resign: gives the match up. */
export async function POST(request: Request) {
  return withCruzaEnv((env) => resignCruzaMatch(env, request));
}
