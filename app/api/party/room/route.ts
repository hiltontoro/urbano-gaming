import { withPartyEnv } from "@/lib/party/http/env";
import { endSession, readRoom } from "@/lib/party/http/handlers";

/**
 * GET /api/party/room — what the member holding X-Party-Token may see.
 * DELETE /api/party/room — the host ends the session; nothing is kept (PR-8).
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withPartyEnv((env) => readRoom(env, request));
}

export async function DELETE(request: Request) {
  return withPartyEnv((env) => endSession(env, request));
}
