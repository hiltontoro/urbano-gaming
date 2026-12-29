import { NextResponse } from "next/server";

import { getSupabaseCredentials, requireGamingMember } from "@/lib/gaming/predictions/httpAuth";
import { NO_STORE, buildCanjeDeps, canjeFailure, unconfigured } from "@/lib/gaming/canjes/http";
import { portalFor } from "@/lib/gaming/canjes/service";

export const dynamic = "force-dynamic";

/** GET — what the signed-in employee works with: the businesses they belong to, their upcoming matches and their winners. */
export async function GET(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return unconfigured();
  const member = await requireGamingMember(request, credentials);
  if ("errorResponse" in member) return member.errorResponse;
  try {
    return NextResponse.json({ venues: await portalFor(buildCanjeDeps(credentials), member.gamingMemberId) }, { headers: NO_STORE });
  } catch (err) {
    return canjeFailure("CANJE_PORTAL", err);
  }
}
