import { NextResponse } from "next/server";

import { GET as readAccess } from "@/app/api/gaming/predictions/admin/access/route";
import { GET as readTeams, POST as createTeam } from "@/app/api/gaming/predictions/admin/teams/route";
import { GET as readPlayers, POST as createPlayer } from "@/app/api/gaming/predictions/admin/teams/[teamId]/players/route";
import { getSupabaseCredentials, resolveRequestGamingAuth } from "@/lib/gaming/predictions/httpAuth";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type Context = { params: { resource: string[] } };
type Handler = (request: Request) => Promise<Response>;

const noStore = { "Cache-Control": "no-store" };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function selectHandler(resource: string[], method: "GET" | "POST"): Handler | undefined {
  if (resource.length === 1 && resource[0] === "access" && method === "GET") {
    return readAccess;
  }

  const [experience, collection, teamId, subcollection] = resource;
  if (experience !== "score" || collection !== "teams") return;

  if (resource.length === 2) {
    return method === "GET" ? readTeams : createTeam;
  }

  if (resource.length === 4 && subcollection === "players" && /^[A-Za-z0-9_-]+$/.test(teamId)) {
    const handler = method === "GET" ? readPlayers : createPlayer;
    return (request) => handler(request, { params: { teamId } });
  }
}

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status, headers: noStore });
}

async function handle(request: Request, { params }: Context, method: "GET" | "POST") {
  const handler = selectHandler(params.resource, method);
  if (!handler) return error(404, "Unknown Admin Portal operation.");

  const ownerId = process.env.GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID?.trim().toLowerCase();
  const credentials = getSupabaseCredentials();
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

  // Score retains its normal per-action authority checks, including OPERATIONAL for writes.
  const response = await handler(request);
  response.headers.set("Cache-Control", noStore["Cache-Control"]);
  return response;
}

export async function GET(request: Request, context: Context) {
  return handle(request, context, "GET");
}

export async function POST(request: Request, context: Context) {
  return handle(request, context, "POST");
}
