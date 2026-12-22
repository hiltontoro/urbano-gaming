import { withPartyEnv } from "@/lib/party/http/env";
import { createPuraPaja, readPuraPaja } from "@/lib/party/http/handlers";

/**
 * GET /api/party/pura-paja — the latest Pura Paja match as the member holding X-Party-Token may see it.
 * POST /api/party/pura-paja — whoever runs the room deals a match.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withPartyEnv((env) => readPuraPaja(env, request));
}

export async function POST(request: Request) {
  return withPartyEnv((env) => createPuraPaja(env, request));
}
