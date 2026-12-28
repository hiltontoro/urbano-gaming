import { withChessEnv } from "@/lib/chess/http/env";
import { previewChessRoom } from "@/lib/chess/http/handlers";

/** GET /api/chess/rooms/[code]: the challenger's name, the clock and whether there is room. */
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: { params: { code: string } }) {
  return withChessEnv((env) => previewChessRoom(env, params.code));
}
