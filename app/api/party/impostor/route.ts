import { withPartyEnv } from "@/lib/party/http/env";
import { createImpostor, readImpostor } from "@/lib/party/http/handlers";

/**
 * GET /api/party/impostor — the latest Impostor match as the member holding X-Party-Token may see it.
 * POST /api/party/impostor — whoever runs the room deals a match.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withPartyEnv((env) => readImpostor(env, request));
}

export async function POST(request: Request) {
  return withPartyEnv((env) => createImpostor(env, request));
}
