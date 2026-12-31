import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

import { getSupabaseCredentials, requirePlatformAuthorityHttp } from "@/lib/gaming/predictions/httpAuth";
import { SupabaseGamingRepository } from "@/lib/gaming/db/supabaseGamingRepository";
import { SupabaseFifaRepository } from "@/lib/gaming/fifa/supabaseRepository";
import { organizerAction, organizerOverview, type OrganizerAdminDeps } from "@/lib/gaming/organizers/admin";
import { buildOrganizerRepo } from "@/lib/gaming/organizers/build";
import { OrganizerInputError } from "@/lib/gaming/organizers/types";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

const NO_STORE = { "Cache-Control": "no-store" };

function buildDeps(credentials: { url: string; serviceKey: string }): OrganizerAdminDeps {
  const client = createClient(credentials.url, credentials.serviceKey, {
    auth: { persistSession: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });
  const members = new SupabaseGamingRepository(credentials.url, credentials.serviceKey);
  return {
    organizers: buildOrganizerRepo(credentials),
    fifa: new SupabaseFifaRepository(credentials.url, credentials.serviceKey),
    async listCompetitions() {
      const { data, error } = await client.from("competitions")
        .select("competition_id, name, state, organizer_gaming_member_id, starts_at")
        .not("state", "in", "(COMPLETE,CANCELLED_WITHOUT_CHAMPION)")
        .order("created_at", { ascending: false }).limit(100);
      if (error) throw new Error(`list competitions failed: ${error.message}`);
      return (data ?? []).map((row) => ({
        competitionId: row.competition_id,
        name: row.name,
        state: row.state,
        organizerGamingMemberId: row.organizer_gaming_member_id,
        startsAt: row.starts_at ?? undefined,
      }));
    },
    async cancelCompetition(input) {
      const { error } = await client.rpc("urbano_cancel_competition_atomically", {
        p_competition_id: input.competitionId,
        p_actor_gaming_member_id: input.actorId,
        p_reason: input.reason,
      });
      if (error?.code === "P0001") throw new OrganizerInputError("That competition can no longer be cancelled.");
      if (error) throw new Error(`cancel competition failed: ${error.message}`);
    },
    async findMember(username) {
      // Usernames are unique without regard to case; % and _ are written as themselves.
      const { data, error } = await client.from("gaming_members").select("gaming_member_id, display_name")
        .ilike("display_name", username.replace(/[\\%_]/g, "\\$&")).limit(2);
      if (error) throw new Error(`find member failed: ${error.message}`);
      return data?.length === 1 ? { gamingMemberId: data[0].gaming_member_id, displayName: data[0].display_name } : null;
    },
    async nameOf(gamingMemberId) {
      const { data, error } = await client.from("gaming_members").select("display_name").eq("gaming_member_id", gamingMemberId).maybeSingle();
      if (error) throw new Error(`read member failed: ${error.message}`);
      return data?.display_name ?? null;
    },
    nameOfAccount: async (authUserId) => (await members.resolveGamingMemberByAuthUserId(authUserId))?.displayName ?? null,
  };
}

async function handle(request: Request, write: boolean) {
  const credentials = getSupabaseCredentials();
  if (!credentials) return NextResponse.json({ error: "Server misconfiguration: Supabase credentials not set." }, { status: 500 });
  const admin = await requirePlatformAuthorityHttp(request, credentials, "OPERATIONAL");
  if ("errorResponse" in admin) return admin.errorResponse;
  try {
    const deps = buildDeps(credentials);
    if (write) {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body !== "object") return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
      await organizerAction(deps, admin.gamingMemberId, body);
    }
    return NextResponse.json(await organizerOverview(deps), { headers: NO_STORE });
  } catch (err) {
    if (err instanceof OrganizerInputError) return NextResponse.json({ error: err.message }, { status: 400, headers: NO_STORE });
    console.error("ORGANIZER_ADMIN failed:", err);
    return NextResponse.json({ error: "Something went wrong." }, { status: 500, headers: NO_STORE });
  }
}

/** The «Organizadores» tab of the Admin Portal: permissions, requests to start sooner and cancelling tournaments. OPERATIONAL only. */
export const GET = (request: Request) => handle(request, false);
export const POST = (request: Request) => handle(request, true);
