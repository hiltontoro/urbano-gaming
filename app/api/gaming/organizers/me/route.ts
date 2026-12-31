import { NextResponse } from "next/server";

import { getSupabaseCredentials, requireGamingMember } from "@/lib/gaming/competitions/httpAuth";
import { buildOrganizerRepo, isUrbanoMember } from "@/lib/gaming/organizers/build";
import { requestEarlyStart, startFailure } from "@/lib/gaming/organizers/commands";
import { OrganizerInputError } from "@/lib/gaming/organizers/types";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

async function signedIn(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return { refusal: NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 }) };
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return { refusal: auth.errorResponse };
  return { repo: buildOrganizerRepo(credentials), gamingMemberId: auth.gamingMemberId, isUrbano: isUrbanoMember(credentials, auth.gamingMemberId) };
}

function failure(err: unknown, what: string) {
  if (err instanceof OrganizerInputError) return NextResponse.json({ error: err.message }, { status: 400 });
  const refused = startFailure(err);
  if (refused) return refused;
  console.error(`${what} failed:`, err);
  return NextResponse.json({ error: "Something went wrong." }, { status: 500 });
}

/** GET — the caller's own organizer permissions and requests to start sooner. */
export async function GET(request: Request) {
  const context = await signedIn(request);
  if ("refusal" in context) return context.refusal;
  try {
    const [kinds, requests] = await Promise.all([
      context.repo.kindsOf(context.gamingMemberId),
      context.repo.listRequests({ gamingMemberId: context.gamingMemberId }),
    ]);
    const operator = await context.isUrbano();
    return NextResponse.json(
      { ...(operator ? { operator: true } : {}), kinds, requests: requests.slice(0, 10).map(({ kind, name, startsAt, status }) => ({ kind, name, startsAt, status })) },
      { headers: NO_STORE }
    );
  } catch (err) {
    return failure(err, "READ_ORGANIZER");
  }
}

/** POST — ask to start sooner than 24 hours from now. Body: { kind, name, startsAt }. */
export async function POST(request: Request) {
  const context = await signedIn(request);
  if ("refusal" in context) return context.refusal;
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
    await requestEarlyStart(context.repo, context.gamingMemberId, body);
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (err) {
    return failure(err, "REQUEST_EARLY_START");
  }
}
