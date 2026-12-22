import { NextResponse } from "next/server";

import { requireGamingMember } from "../competitions/httpAuth";
import { getSupabaseCredentials, requirePlatformAuthorityHttp } from "../predictions/httpAuth";
import {
  AccessRequestError,
  SupabaseAccessRequestRepository,
  messageForAccessRequestError,
  statusForAccessRequestError,
  type AccessRequestRepository,
} from "./adminAccess";

type Credentials = NonNullable<ReturnType<typeof getSupabaseCredentials>>;
const noStore = { "Cache-Control": "no-store" };

/** Answers are per caller and per call: never cached. */
export const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

export const buildAccessRepo = (credentials: Credentials): AccessRequestRepository =>
  new SupabaseAccessRequestRepository(credentials.url, credentials.serviceKey);

export async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The caller as a finished Gaming Member (whoever is asking for access), or the refusal to send. */
export async function asMember(request: Request, run: (memberId: string, repo: AccessRequestRepository) => Promise<Response>) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return answer({ error: "Server misconfiguration: Supabase credentials not set." }, 500);
  const member = await requireGamingMember(request, credentials);
  if ("errorResponse" in member) return member.errorResponse;
  return guarded(() => run(member.gamingMemberId, buildAccessRepo(credentials)));
}

/** The caller as an active Product Governance holder, checked live on every call. The database checks again when it decides. */
export async function asGovernance(request: Request, run: (memberId: string, repo: AccessRequestRepository) => Promise<Response>) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return answer({ error: "Server misconfiguration: Supabase credentials not set." }, 500);
  const governance = await requirePlatformAuthorityHttp(request, credentials, "PRODUCT_GOVERNANCE");
  if ("errorResponse" in governance) return governance.errorResponse;
  return guarded(() => run(governance.gamingMemberId, buildAccessRepo(credentials)));
}

async function guarded(run: () => Promise<Response>) {
  try {
    return await run();
  } catch (err) {
    const status = statusForAccessRequestError(err);
    if (status && err instanceof AccessRequestError) return answer({ error: messageForAccessRequestError(err), code: err.code }, status);
    console.error("ADMIN_ACCESS_REQUEST failed:", (err as { code?: string })?.code ?? "unknown");
    return answer({ error: "Could not complete that. Please try again." }, 500);
  }
}
