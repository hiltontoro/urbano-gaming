import { withPartyEnv } from "@/lib/party/http/env";
import { claimSeat } from "@/lib/party/http/handlers";

/** POST /api/party/seats/claim — CLAIM_PARTY_SEAT with a one-time code (PR-6). */
export async function POST(request: Request) {
  return withPartyEnv((env) => claimSeat(env, request));
}
