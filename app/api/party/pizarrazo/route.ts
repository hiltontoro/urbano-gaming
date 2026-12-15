import { withPartyEnv } from "@/lib/party/http/env";
import { createPizarrazo, readPizarrazo } from "@/lib/party/http/handlers";

/**
 * GET /api/party/pizarrazo — the latest Pizarrazo match as the member holding X-Party-Token may see it.
 * POST /api/party/pizarrazo — whoever runs the room starts a match.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withPartyEnv((env) => readPizarrazo(env, request));
}

export async function POST(request: Request) {
  return withPartyEnv((env) => createPizarrazo(env, request));
}
