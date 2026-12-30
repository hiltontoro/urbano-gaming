import { NextResponse } from "next/server";

import { getSupabaseCredentials, requireGamingMember } from "@/lib/gaming/predictions/httpAuth";
import { NO_STORE, buildCanjeDeps, canjeFailure, readBody, unconfigured } from "@/lib/gaming/canjes/http";
import { setMatchPrizes } from "@/lib/gaming/canjes/service";

/** POST {venueActivationId, labels} — change what a business offers on a match. Who may, and until when, is decided by storage. */
export async function POST(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return unconfigured();
  const member = await requireGamingMember(request, credentials);
  if ("errorResponse" in member) return member.errorResponse;
  try {
    const body = await readBody(request);
    await setMatchPrizes(buildCanjeDeps(credentials), member.gamingMemberId, { venueActivationId: body.venueActivationId, labels: body.labels });
    return NextResponse.json({ saved: true }, { headers: NO_STORE });
  } catch (err) {
    return canjeFailure("CANJE_PRIZES", err);
  }
}
