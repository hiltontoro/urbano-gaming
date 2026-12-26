import { withLineaEnv } from "@/lib/linea/http/env";
import { createLineaRoom } from "@/lib/linea/http/handlers";

/** POST /api/linea/rooms: creates a Linea room; the caller takes the HOME seat. */
export async function POST(request: Request) {
  return withLineaEnv((env) => createLineaRoom(env, request));
}
