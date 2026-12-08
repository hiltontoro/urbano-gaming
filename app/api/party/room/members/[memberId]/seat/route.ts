import { withPartyEnv } from "@/lib/party/http/env";
import { offerSeatRecovery } from "@/lib/party/http/handlers";

/** POST /api/party/room/members/[memberId]/seat — OFFER_SEAT_RECOVERY (host only, PR-6). */
export async function POST(request: Request, { params }: { params: { memberId: string } }) {
  return withPartyEnv((env) => offerSeatRecovery(env, request, params.memberId));
}
