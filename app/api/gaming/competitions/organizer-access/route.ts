import { NextResponse } from "next/server";
import { getSupabaseCredentials, buildCompetitionsRepo, requireGamingMember, requireCompetitionsSchemaReady } from "@/lib/gaming/competitions/httpAuth";
import { hasOrganizerAccess } from "@/lib/gaming/competitions/administration";

import { buildOrganizerRepo } from "@/lib/gaming/organizers/build";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };

function noStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", NO_STORE["Cache-Control"]);
  return response;
}

/**
 * GET /api/gaming/competitions/organizer-access — whether the signed-in member currently holds Organizer Access, as one
 * bounded boolean: `{ "organizerAccess": true | false }` and nothing else (UG-CR-GATE-100).
 *
 * Route name: it lives in the Competitions API, gated only by Competitions readiness — NOT under /host/, whose routes are
 * gated by the application-availability flag and carry the retired "host" vocabulary. It therefore keeps working while
 * applications to host competitions are closed, which is exactly when an already-approved Competition Organizer must still be
 * recognized. A static segment, it takes precedence over [competitionId] (as /resolve already does), and it mirrors the
 * public label "Organizer Access".
 *
 * True means: the caller organizes at least one competition they may still open — one that is being run, or a finished or cancelled one, which they keep read access to
 * (Founder decision 2026-12-11; it replaces the GATE-100 rule that a finished competition gives none). A host's pilot counts only while that access has not been revoked.
 * Applicants, rejected applicants, approved members who have not yet created a pilot (an unused capability is not authority over any
 * competition), revoked organizers, scorekeepers (a scorekeeper is never global organizer access), captains, registrants and members who
 * merely hold the internal OPERATIONAL authority all receive false. The response never carries a name, identifier, count, role,
 * application, capability or authority detail, and is never cached.
 *
 * Authentication follows the existing bounded contract (requireGamingMember): a missing, invalid or expired token is a 401.
 * Any internal failure is a 500 with a generic message, never a `true`.
 *
 * HOME INTEGRATION CONTRACT (the consumer is the Home page; this route changes nothing there). Since 2026-12-14 (Founder) the Home
 * shows the `Organizer Access` button to everyone and asks when it is pressed; before that, it showed the entry only to organizers.
 *   - open the destination ONLY when the page has an authenticated session AND this request returned HTTP 200 with a body
 *     that is exactly one key, `organizerAccess`, whose value is the boolean `true`;
 *   - signed out, `false`, 401/403/500/503, timeout, network error or any malformed body: do not open it; the Home says the access
 *     is not authorized and offers to apply;
 *   - destination: /competitions-admin.html. This route says nothing about member discovery or about application availability.
 */
export async function GET(request: Request) {
  const unavailable = requireCompetitionsSchemaReady();
  if (unavailable) return noStore(unavailable);

  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500, headers: NO_STORE });
  }
  const auth = await requireGamingMember(request, credentials);
  if ("errorResponse" in auth) return noStore(auth.errorResponse);

  try {
    // Somebody URBANO has just made an organizer gets in before their first tournament.
    const organizerAccess =
      (await buildOrganizerRepo(credentials).kindsOf(auth.gamingMemberId)).length > 0 ||
      (await hasOrganizerAccess(buildCompetitionsRepo(credentials), auth.gamingMemberId)) === true;
    return NextResponse.json({ organizerAccess }, { headers: NO_STORE });
  } catch (err) {
    console.error("GET_ORGANIZER_ACCESS failed:", (err as { code?: string } | null)?.code ?? (err as Error | null)?.name ?? "unknown");
    return NextResponse.json({ error: "Could not determine organizer access." }, { status: 500, headers: NO_STORE });
  }
}
