import { withChessEnv } from "@/lib/chess/http/env";
import { createChessRoom } from "@/lib/chess/http/handlers";

/** POST /api/chess/rooms: creates a chess room; the caller takes the HOME seat. */
export async function POST(request: Request) {
  return withChessEnv((env) => createChessRoom(env, request));
}
