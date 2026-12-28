import { NextResponse } from "next/server";
import {
  getSupabaseCredentials,
  buildPredictionsRepo,
  requireAnyAdminAuthority,
  requirePlatformAuthorityHttp,
} from "@/lib/gaming/predictions/httpAuth";
import { createTeam, listTeams } from "@/lib/gaming/predictions/adminCatalog";
import { visibleInAdminView } from "@/lib/gaming/predictions/fixtureExclusion";

export async function GET(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500 }
    );
  }
  const admin = await requireAnyAdminAuthority(request, credentials);
  if ("errorResponse" in admin) return admin.errorResponse;

  const repo = buildPredictionsRepo(credentials);
  // Default view: the temporary fixture manifest is left out (?includeFixtures=1 brings the historical test data back).
  const teams = visibleInAdminView(request, await listTeams(repo), "teams", (team) => team.teamId);
  return NextResponse.json({ teams });
}

export async function POST(request: Request) {
  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500 }
    );
  }
  const admin = await requirePlatformAuthorityHttp(request, credentials, "OPERATIONAL");
  if ("errorResponse" in admin) return admin.errorResponse;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const { name, sport } = body;
  if (typeof name !== "string" || (sport !== undefined && sport !== "SOCCER" && sport !== "BASKETBALL")) {
    return NextResponse.json({ error: "Invalid team payload." }, { status: 400 });
  }

  const repo = buildPredictionsRepo(credentials);
  const team = await createTeam(repo, { name, ...(sport ? { sport } : {}) });
  return NextResponse.json({ team }, { status: 201 });
}
