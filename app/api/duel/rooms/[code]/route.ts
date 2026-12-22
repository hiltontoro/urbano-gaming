import { withDuelEnv } from "@/lib/duel/http/env";
import { previewDuelRoom } from "@/lib/duel/http/handlers";

/** GET /api/duel/rooms/[code]: what the link shows before joining. No token, changes nothing. */
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: { code: string } }) {
  return withDuelEnv((env) => previewDuelRoom(env, params.code));
}
