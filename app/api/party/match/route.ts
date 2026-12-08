import { withPartyEnv } from "@/lib/party/http/env";
import { createPapelitosMatch, readMatch } from "@/lib/party/http/handlers";

/**
 * GET /api/party/match — the latest match as the member holding X-Party-Token may see it.
 * POST /api/party/match — the host opens a match.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withPartyEnv((env) => readMatch(env, request));
}

export async function POST(request: Request) {
  return withPartyEnv((env) => createPapelitosMatch(env, request));
}
