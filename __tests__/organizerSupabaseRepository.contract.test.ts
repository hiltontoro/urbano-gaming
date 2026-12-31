// Real-database contract for organizer permissions and start times (20261231250000). Mutates the database it is given: run only against a disposable one.
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { loadEnv } from "vite";
import { describe, expect, it } from "vitest";
import { createCompetition } from "../lib/gaming/competitions/createCompetition";
import { SupabaseCompetitionsRepository } from "../lib/gaming/competitions/db/supabaseCompetitionsRepository";
import { SupabaseGamingRepository } from "../lib/gaming/db/supabaseGamingRepository";
import { createFifaTournament } from "../lib/gaming/fifa/commands";
import { SupabaseFifaRepository } from "../lib/gaming/fifa/supabaseRepository";
import { SupabaseOrganizerRepository } from "../lib/gaming/organizers/supabaseRepository";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const url = supabaseUrl;
const key = env.SUPABASE_SERVICE_ROLE_KEY!;
const db = createClient(url, key, { auth: { persistSession: false } });
const organizers = new SupabaseOrganizerRepository(url, key);
const competitions = new SupabaseCompetitionsRepository(url, key);
const fifa = new SupabaseFifaRepository(url, key);
const members = new SupabaseGamingRepository(url, key);
const inHours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();

async function newMember() {
  const { data, error } = await db.auth.admin.createUser({ email: `org-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("could not create a test auth user");
  return (await members.createGamingMember(data.user.id, `Org ${randomUUID().slice(0, 8)}`)).gamingMemberId;
}

describe("organizers on the real database", () => {
  it("lets an in-person organizer create a dated competition, early only with an approval spent once", async () => {
    const me = await newMember();
    const make = (startsAt: string) => createCompetition(competitions, me, `Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5", undefined, startsAt);
    await expect(make(inHours(48))).rejects.toThrow("OPERATIONAL");
    await organizers.grant({ gamingMemberId: me, kind: "IN_PERSON", grantedBy: me });
    await organizers.grant({ gamingMemberId: me, kind: "IN_PERSON", grantedBy: me });
    expect(await organizers.kindsOf(me)).toEqual(["IN_PERSON"]);
    const made = await make(inHours(48));
    expect((await competitions.getCompetitionById(made.competitionId))!.startsAt).toBeDefined();
    await expect(make(inHours(24 * 15))).rejects.toThrow("two weeks");
    await expect(make(inHours(3))).rejects.toThrow("24 hours");
    await organizers.saveRequest({ gamingMemberId: me, kind: "IN_PERSON", name: "Ya", startsAt: inHours(2) });
    const [request] = await organizers.listRequests({ gamingMemberId: me });
    expect(await organizers.decideRequest({ requestId: request.requestId, accept: true, decidedBy: me })).toBe(true);
    await make(inHours(3));
    await expect(make(inHours(3))).rejects.toThrow("24 hours");

    // No match before the start.
    const early = await db.from("competition_fixtures").insert({ competition_id: made.competitionId, fixture_role: "SEMIFINAL_1", state: "SCHEDULED", scheduled_at: inHours(5) });
    expect(early.error?.message).toContain("BEFORE_COMPETITION_START");

    const cancel = (actor: string) => db.rpc("urbano_cancel_competition_atomically", { p_competition_id: made.competitionId, p_actor_gaming_member_id: actor, p_reason: "Contract" });
    expect((await cancel(me)).error?.message).toContain("OPERATIONAL_AUTHORITY_REQUIRED");
    const operator = await newMember();
    expect((await db.from("authority_grants").insert({ gaming_member_id: operator, authority_class: "OPERATIONAL" })).error).toBeNull();
    expect((await cancel(operator)).data).toBe("CANCELLED_WITHOUT_CHAMPION");
  });

  it("spends a virtual approval once, cancels a FIFA tournament, and keeps client roles out", async () => {
    const me = await newMember();
    await organizers.saveRequest({ gamingMemberId: me, kind: "VIRTUAL", name: "Copa", startsAt: inHours(2) });
    const [request] = await organizers.listRequests({ gamingMemberId: me });
    await organizers.decideRequest({ requestId: request.requestId, accept: true, decidedBy: me });
    const spend = () => organizers.spendRequest({ gamingMemberId: me, kind: "VIRTUAL", startsAt: inHours(3) });
    const both = await Promise.all([spend(), spend()]);
    expect(both.filter(Boolean)).toHaveLength(1);

    const { tournamentId, code } = await createFifaTournament(fifa, randomUUID(), { name: "Start", playerLimit: 2 }, { startsAt: inHours(48) });
    expect((await fifa.getByCode(code))!.startsAt).not.toBeNull();
    expect((await fifa.listOpen()).map((t) => t.tournamentId)).toContain(tournamentId);
    expect(await fifa.cancel({ tournamentId, reason: "Contract" })).toBe(true);
    expect(await fifa.cancel({ tournamentId, reason: "Contract" })).toBe(false);
    expect((await fifa.listOpen()).map((t) => t.tournamentId)).not.toContain(tournamentId);

    const anon = createClient(url, env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    expect((await anon.from("organizer_permissions").select("*")).error).not.toBeNull();
    expect((await anon.from("organizer_early_requests").select("*")).error).not.toBeNull();
    expect((await anon.rpc("urbano_cancel_competition_atomically", { p_competition_id: randomUUID(), p_actor_gaming_member_id: me, p_reason: "x" })).error).not.toBeNull();
  });
});
