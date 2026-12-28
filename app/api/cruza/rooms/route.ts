import { withCruzaEnv } from "@/lib/cruza/http/env";
import { createCruzaRoom } from "@/lib/cruza/http/handlers";

/** POST /api/cruza/rooms: creates a Cruza room; the caller takes the HOME seat. */
export async function POST(request: Request) {
  return withCruzaEnv((env) => createCruzaRoom(env, request));
}
