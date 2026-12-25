import { withPartyEnv } from "@/lib/party/http/env";
import { findSeat } from "@/lib/party/http/handlers";

/** POST /api/party/rooms/[code]/seat — FIND_PARTY_SEAT: the caller's own account seat in that room. Reads only. */
export async function POST(request: Request, { params }: { params: { code: string } }) {
  return withPartyEnv((env) => findSeat(env, request, params.code));
}
