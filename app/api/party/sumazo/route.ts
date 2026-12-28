import { withPartyEnv } from "@/lib/party/http/env";
import { jsonResponse, readSumazo } from "@/lib/party/http/handlers";

/**
 * GET /api/party/sumazo — the latest Sumazo match as the member holding X-Party-Token may see it.
 * POST /api/party/sumazo — refused: Sumazo is a solo game now (Founder, 2026-12-28; /sumazo.html). The match engine and
 * the stored matches stay, so a match opened before can be read and finished.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withPartyEnv((env) => readSumazo(env, request));
}

export async function POST() {
  return jsonResponse({ error: "GAME_RETIRED" }, 410);
}
