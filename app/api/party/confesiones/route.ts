import { withPartyEnv } from "@/lib/party/http/env";
import { createConfesiones, readConfesiones } from "@/lib/party/http/handlers";

/**
 * GET /api/party/confesiones — the latest Confesiones match as the member holding X-Party-Token may see it.
 * POST /api/party/confesiones — whoever runs the room deals a match.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withPartyEnv((env) => readConfesiones(env, request));
}

export async function POST(request: Request) {
  return withPartyEnv((env) => createConfesiones(env, request));
}
