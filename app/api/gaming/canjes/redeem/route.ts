import { NextResponse } from "next/server";

import { getSupabaseCredentials, requireGamingMember } from "@/lib/gaming/predictions/httpAuth";
import { NO_STORE, buildCanjeDeps, canjeFailure, readBody, unconfigured } from "@/lib/gaming/canjes/http";
import { redeemByCode } from "@/lib/gaming/canjes/service";

/** POST {code, confirm} — an employee marks a prize of their business as delivered. */
export async function POST(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return unconfigured();
  const member = await requireGamingMember(request, credentials);
  if ("errorResponse" in member) return member.errorResponse;
  try {
    const body = await readBody(request);
    const result = await redeemByCode(buildCanjeDeps(credentials), member.gamingMemberId, { code: body.code, confirm: body.confirm });
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (err) {
    return canjeFailure("CANJE_REDEEM", err);
  }
}
