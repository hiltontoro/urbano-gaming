import { withPartyEnv } from "@/lib/party/http/env";
import { createSumazo, readSumazo } from "@/lib/party/http/handlers";

/**
 * GET /api/party/sumazo — the latest Sumazo match as the member holding X-Party-Token may see it.
 * POST /api/party/sumazo — whoever runs the room deals a match.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withPartyEnv((env) => readSumazo(env, request));
}

export async function POST(request: Request) {
  return withPartyEnv((env) => createSumazo(env, request));
}
