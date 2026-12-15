import { NextResponse } from "next/server";

import { GET as readAccess } from "@/app/api/gaming/predictions/admin/access/route";
import { GET as readActivations } from "@/app/api/gaming/predictions/admin/activations/route";
import { GET as readMatches } from "@/app/api/gaming/predictions/admin/matches/route";
import { GET as readResult, POST as saveResult } from "@/app/api/gaming/predictions/admin/matches/[matchId]/result/route";
import { POST as finalizeResult } from "@/app/api/gaming/predictions/admin/matches/[matchId]/result/finalize/route";
import { GET as readQualifications } from "@/app/api/gaming/predictions/admin/qualifications/route";
import { POST as redeemPrize } from "@/app/api/gaming/predictions/admin/qualifications/[qualificationId]/redeem/route";
import { GET as readPlayers } from "@/app/api/gaming/predictions/admin/teams/[teamId]/players/route";
import { getSupabaseCredentials, resolveRequestGamingAuth } from "@/lib/gaming/predictions/httpAuth";
import { readMemberEmails } from "@/lib/gaming/predictions/winnerContacts";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Context = { params: { resource: string[] } };
type Handler = (request: Request) => Promise<Response>;
type Credentials = NonNullable<ReturnType<typeof getSupabaseCredentials>>;

const noStore = { "Cache-Control": "no-store" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const recordId = /^[A-Za-z0-9_-]+$/;

/**
 * The only operations the portal reaches, all of Score's match day: read the matches and rosters, enter and finalize a result, see
 * the winners and record a handover. Teams, rosters, venues, prizes and new matches stay on Score's own panel.
 */
function selectHandler(resource: string[], method: "GET" | "POST", credentials: () => Credentials): Handler | undefined {
  const get = method === "GET";
  if (resource.length === 1 && resource[0] === "access") return get ? readAccess : undefined;
  if (resource[0] !== "score") return;

  const [, collection, id, action, step] = resource;
  if (id !== undefined && !recordId.test(id)) return;
  const length = resource.length;

  if (collection === "matches") {
    if (length === 2) return get ? readMatches : undefined;
    const context = { params: { matchId: id } };
    if (length === 4 && action === "result") {
      return (request) => (get ? readResult : saveResult)(request, context);
    }
    if (length === 5 && action === "result" && step === "finalize" && !get) {
      return (request) => finalizeResult(request, context);
    }
  }
  if (collection === "teams" && length === 4 && action === "players" && get) {
    return (request) => readPlayers(request, { params: { teamId: id } });
  }
  if (collection === "activations" && length === 2 && get) return readActivations;
  if (collection === "qualifications") {
    if (length === 2 && get) return (request) => withWinnerEmails(request, credentials());
    if (length === 4 && action === "redeem" && !get) {
      return (request) => redeemPrize(request, { params: { qualificationId: id } });
    }
  }
}

// Score's own answer, after its own authority check, with each winner's email added. A contact that cannot be read is null: the
// winners and their prizes are still listed.
async function withWinnerEmails(request: Request, credentials: Credentials): Promise<Response> {
  const response = await readQualifications(request);
  if (response.status !== 200) return response;
  const body = (await response.json()) as { qualifications: Array<{ gamingMemberId: string }> };
  let emails = new Map<string, string>();
  let contactsAvailable = true;
  try {
    emails = await readMemberEmails(credentials, [...new Set(body.qualifications.map((q) => q.gamingMemberId))]);
  } catch (err) {
    console.error("READ_WINNER_EMAILS failed:", err);
    contactsAvailable = false;
  }
  return NextResponse.json({
    qualifications: body.qualifications.map((q) => ({ ...q, memberEmail: emails.get(q.gamingMemberId) ?? null })),
    contactsAvailable,
  });
}

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status, headers: noStore });
}

async function handle(request: Request, { params }: Context, method: "GET" | "POST") {
  const credentials = getSupabaseCredentials();
  const handler = selectHandler(params.resource, method, () => credentials!);
  if (!handler) return error(404, "Unknown Admin Portal operation.");

  const ownerId = process.env.GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID?.trim().toLowerCase();
  if (!ownerId || !uuid.test(ownerId) || !credentials) {
    return error(503, "Admin Portal is unavailable.");
  }

  const auth = await resolveRequestGamingAuth(request, credentials);
  if (auth.status !== "authenticated") {
    return error(401, "An authenticated Gaming Member is required.");
  }
  if (auth.gamingMember.authUserId.toLowerCase() !== ownerId) {
    return error(403, "This account is not authorized to use the Admin Portal.");
  }

  // Score retains its normal per-action authority checks: OPERATIONAL to save, CONSEQUENTIAL_FINALIZER to finalize and hand over.
  const response = await handler(request);
  response.headers.set("Cache-Control", noStore["Cache-Control"]);
  return response;
}

export function GET(request: Request, context: Context) {
  return handle(request, context, "GET");
}

export function POST(request: Request, context: Context) {
  return handle(request, context, "POST");
}
