import { withPartyEnv } from "@/lib/party/http/env";
import { transferHost } from "@/lib/party/http/handlers";

/** POST /api/party/room/host { memberId } — TRANSFER_PARTY_HOST (host only). */
export async function POST(request: Request) {
  return withPartyEnv((env) => transferHost(env, request));
}
