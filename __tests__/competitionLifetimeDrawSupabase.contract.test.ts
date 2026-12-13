import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { loadEnv } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { createHarness, type BuiltTeam, type LifetimeTestCompetition, type Person } from "./helpers/lifetimeContract";
import { CompetitionDrawError, DRAW_NOT_FOUND_MESSAGE, permuteTeams, verifyDraw } from "../lib/gaming/competitions/draw";
import { cancelCompetition } from "../lib/gaming/competitions/cancelCompetition";
import { openTeamRegistration } from "../lib/gaming/competitions/openTeamRegistration";
import { parsePlanningPlan } from "../lib/gaming/competitions/planning";
import { CompetitionAccessDeniedError, CompetitionNotFoundError, HostAccessRevokedError } from "../lib/gaming/competitions/types";
import { decideHostApplication } from "../lib/gaming/host/decideHostApplication";
import { SupabaseHostRepository } from "../lib/gaming/host/db/supabaseHostRepository";
import { revokeHostCapability } from "../lib/gaming/host/revokeHostCapability";
import { submitHostApplication } from "../lib/gaming/host/submitHostApplication";
// The REAL route handlers, called with real user access tokens against the real local database.
import { GET as drawGet, POST as drawPost } from "../app/api/gaming/competitions/[competitionId]/draw/route";
import { POST as hostCreateRoute } from "../app/api/gaming/host/competition/route";

/**
 * UG-CR-GATE-CFM-025 — the invite-only five-a-side pilot's permanent draw from exactly four entries of its immutable lifetime freeze, against a real (disposable,
 * loopback-only) Postgres. The V1 draw's own behavior is pinned by competitionDrawSupabase.contract.test.ts, which runs unchanged against the same schema.
 */

const supabaseUrl = loadEnv("development", process.cwd(), "").SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
// Every frozen competition is built from real people and teams through the real operations, and each waits for its registration deadline to pass.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 300_000 });

const h = createHarness("fd");
const { rawQuery, rawTransaction } = h;
const id = (p: Person) => p.gamingMemberId;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const ENV_KEYS = ["COMPETITIONS_SCHEMA_READY", "BECOME_A_HOST_SCHEMA_READY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY"] as const;
const originalEnv: Record<string, string | undefined> = {};
/** People the real cancel and hosting operations wrote about: their hosting rows and append-only audit rows are removed by the database owner before the shared cleanup. */
const auditedMembers: string[] = [];

beforeAll(() => {
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
  process.env.COMPETITIONS_SCHEMA_READY = "true";
  delete process.env.BECOME_A_HOST_SCHEMA_READY;
  process.env.SUPABASE_URL ??= supabaseUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= h.serviceKey;
  process.env.SUPABASE_ANON_KEY ??= h.anonKey;
});

afterAll(async () => {
  if (auditedMembers.length > 0) {
    const db = new Client({ connectionString: h.dbUrl, statement_timeout: 60000 });
    await db.connect();
    try {
      await db.query("set session_replication_role = replica");
      await db.query("delete from competition_host_capabilities where gaming_member_id = any($1)", [auditedMembers]);
      await db.query("delete from competition_host_applications where gaming_member_id = any($1)", [auditedMembers]);
      await db.query("delete from admin_audit_events where actor_id = any($1)", [auditedMembers]);
    } finally {
      await db.end().catch(() => {});
    }
  }
  await h.cleanup();
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
}, 600_000);

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Building a frozen pilot
// ---------------------------------------------------------------------------------------------------------------------------------------------

interface Entered { team: BuiltTeam; entryId: string }

/** `count` five-player teams, each entered, with all five places accepted and approved by the organizer. */
async function enterApproved(competition: LifetimeTestCompetition, label: string, count: number): Promise<Entered[]> {
  const out: Entered[] = [];
  for (let i = 0; i < count; i++) {
    const team = await h.buildTeam(`${label}${i}`, 5);
    const { entryId } = await h.enterTeam(competition, team);
    await h.rosterUp(entryId, team.captain, competition, team.everyone);
    await h.approveEntries(competition, entryId);
    out.push({ team, entryId });
  }
  return out;
}

const freezeArgs = (c: LifetimeTestCompetition) => ({ p_competition_id: c.competitionId, p_organizer_gaming_member_id: id(c.organizer) });

async function freeze(competition: LifetimeTestCompetition, count: number) {
  await h.passDeadline(competition.competitionId);
  expect(await h.one("freeze_lifetime_competition_entries_atomically", freezeArgs(competition))).toMatchObject({ entry_count: count, claim_count: 5 * count });
}

async function frozenLifetime(label: string, count = 4) {
  const competition = await h.setUpCompetition(label);
  const teams = await enterApproved(competition, label, count);
  await freeze(competition, count);
  return { competition, teams };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------------------------------------

const draw = (c: LifetimeTestCompetition, intent: string = randomUUID(), caller: string = id(c.organizer)) => h.compRepo.createCompetitionDraw(c.competitionId, caller, intent);
const readDraw = (c: LifetimeTestCompetition, who: Person) => h.compRepo.getCompetitionDraw(c.competitionId, id(who));
const drawCount = async (competitionId: string) => (await rawQuery(
  "select (select count(*)::int from competition_draws where competition_id = $1) as draws, (select count(*)::int from competition_draw_entries where competition_id = $1) as entries", [competitionId]))[0];
const NO_DRAW = { draws: 0, entries: 0 };

/** Everything else the competition carries: none of it may change when a draw is made or refused. */
const COLLATERAL = [
  "competitions", "competition_teams", "competition_registrations", "competition_lifetime_flows", "competition_lifetime_freezes", "competition_lifetime_roster_claims",
  "competition_lifetime_entry_decisions", "competition_planning_revisions", "competition_fixtures", "competition_registration_freezes", "competition_team_memberships", "competition_join_requests",
];
async function collateralHash(competitionId: string): Promise<string> {
  const parts = COLLATERAL.map((table) => `(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]') from ${table} x where x.competition_id = $1) as ${table}`);
  parts.push(`(select count(*) from lifetime_team_events ev where ev.lifetime_team_id in (select lifetime_team_id from competition_teams where competition_id = $1)) as team_events`);
  return sha(JSON.stringify((await rawQuery(`select ${parts.join(", ")}`, [competitionId]))[0]));
}
async function drawRowsHash(competitionId: string): Promise<string> {
  const [row] = await rawQuery(
    `select (select coalesce(jsonb_agg(to_jsonb(d) order by to_jsonb(d)::text), '[]') from competition_draws d where d.competition_id = $1) as draws,
            (select coalesce(jsonb_agg(to_jsonb(e) order by to_jsonb(e)::text), '[]') from competition_draw_entries e where e.competition_id = $1) as entries`, [competitionId]);
  return sha(JSON.stringify(row));
}

/** The lifetime freeze's canonical text, computed here from the rows (independently of the database helper). */
async function expectedFreezeDigest(competitionId: string): Promise<string> {
  const [f] = await rawQuery(
    `select planning_revision_id, roster_minimum, roster_maximum, entry_count, claim_count,
            to_char(registration_deadline_utc at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as deadline,
            to_char(frozen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as frozen
       from competition_lifetime_freezes where competition_id = $1`, [competitionId]);
  const [revision] = await rawQuery("select format_key from competition_planning_revisions where planning_revision_id = $1", [f.planning_revision_id]);
  const entries = await rawQuery(
    "select competition_team_id, lifetime_team_id, captain_gaming_member_id, sub_captain_gaming_member_id from competition_teams where competition_id = $1 and entry_flow = 'LIFETIME' and status = 'ACCEPTED'", [competitionId]);
  const lines = [
    "URBANO-LIFETIME-FREEZE-V1", `competition:${competitionId}`, `revision:${f.planning_revision_id}`, `format:${revision.format_key}`, `roster:${f.roster_minimum}-${f.roster_maximum}`,
    `deadline:${f.deadline}`, `frozen:${f.frozen}`, `entries:${f.entry_count}`, `places:${f.claim_count}`,
  ];
  for (const e of [...entries].sort((a, b) => (a.competition_team_id < b.competition_team_id ? -1 : 1))) {
    const players = (await rawQuery("select gaming_member_id from competition_lifetime_roster_claims where competition_team_id = $1 and status = 'ACCEPTED'", [e.competition_team_id])).map((c) => c.gaming_member_id as string).sort();
    lines.push(`entry:${e.competition_team_id}|team:${e.lifetime_team_id}|captain:${e.captain_gaming_member_id}|sub-captain:${e.sub_captain_gaming_member_id ?? ""}|players:${players.join(",")}`);
  }
  return sha(lines.join("\n"));
}

async function expectRejects<E extends Error>(promise: Promise<unknown>, type: new (...args: any[]) => E, label = ""): Promise<void> {
  const outcome = await promise.then(() => null, (err: unknown) => err);
  expect(outcome, `${label} must be refused with ${type.name}`).toBeInstanceOf(type);
}
async function expectRefusal(promise: Promise<unknown>, code: string): Promise<void> {
  const outcome = await promise.then(() => null, (err: unknown) => err);
  expect(outcome, `must be refused with ${code}`).toBeInstanceOf(CompetitionDrawError);
  expect((outcome as CompetitionDrawError).code).toBe(code);
}

const routeUrl = (competitionId: string) => `http://localhost/api/gaming/competitions/${competitionId}/draw`;
async function route(method: "GET" | "POST", competitionId: string, token: string | null, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const request = new Request(routeUrl(competitionId), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const response = await (method === "GET" ? drawGet : drawPost)(request, { params: { competitionId } });
  return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() };
}

/** The message a statement raises inside a rolled-back transaction in which the database owner changed rows with row triggers off (null: it succeeded). */
async function refusedAfter(tamper: string, competition: LifetimeTestCompetition, params: unknown[] = [competition.competitionId]): Promise<string | null> {
  return rawTransaction(async (db) => {
    await db.query("set local session_replication_role = replica");
    const changed = await db.query(tamper, params);
    expect(changed.rowCount, "the owner change touched rows").toBeGreaterThan(0);
    await db.query("set local session_replication_role = origin");
    try {
      await db.query("select create_competition_draw_atomically($1, $2, $3)", [competition.competitionId, id(competition.organizer), randomUUID()]);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  });
}

// =============================================================================================================================================
describe("[schema] one internal helper, a second exclusive source, and no new privilege", () => {
  it("the digest helper is executable by nobody and pins its search path; the draw operations stay service-role only", async () => {
    const rows = await rawQuery(
      `select p.proname, p.prosecdef, array_to_string(p.proconfig, ',') as config, has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated, has_function_privilege('service_role', p.oid, 'EXECUTE') as service,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1) order by p.proname`,
      [["competition_lifetime_freeze_digest", "competition_draw_eligibility_problem", "competition_draw_evidence", "competition_draw_verify", "create_competition_draw_atomically", "get_competition_draw"]]);
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect([r.anon, r.authenticated, r.public], r.proname).toEqual([false, false, false]);
      expect(r.service, r.proname).toBe(r.proname === "create_competition_draw_atomically" || r.proname === "get_competition_draw");
      expect(r.config, r.proname).toContain("search_path=public, pg_temp");
    }
    expect(rows.find((r) => r.proname === "competition_lifetime_freeze_digest")!.prosecdef).toBe(false);
  });

  it("both tables take exactly one of the two sources, by constraint", async () => {
    const columns = await rawQuery(
      "select table_name, column_name, is_nullable from information_schema.columns where table_schema = 'public' and table_name in ('competition_draws', 'competition_draw_entries') and column_name in ('registration_freeze_id', 'lifetime_freeze_competition_id', 'lifetime_team_id') order by table_name, column_name");
    expect(columns.map((c) => `${c.table_name}.${c.column_name}:${c.is_nullable}`)).toEqual([
      "competition_draw_entries.lifetime_team_id:YES", "competition_draw_entries.registration_freeze_id:YES",
      "competition_draws.lifetime_freeze_competition_id:YES", "competition_draws.registration_freeze_id:YES",
    ]);
    const constraints = await rawQuery("select conname from pg_constraint where conname = any($1) order by conname", [[
      "competition_draws_one_source", "competition_draws_own_lifetime_freeze", "competition_draws_lifetime_freeze_fkey", "competition_draw_entries_one_source", "competition_draw_entries_lifetime_entry_fkey"]]);
    expect(constraints).toHaveLength(5);
  });
});

// =============================================================================================================================================
describe("[draw] exactly four entries of a lifetime freeze", () => {
  it("the active organizer draws from the frozen four: one permanent record that reproduces itself from the lifetime freeze, read by the organizer alone, and nothing else changes", async () => {
    const { competition, teams } = await frozenLifetime("D4A");
    const cid = competition.competitionId;
    const before = await collateralHash(cid);
    expect(await readDraw(competition, competition.organizer)).toEqual({ draw: null });

    const intent = randomUUID();
    const made = await draw(competition, intent);
    expect(made.alreadyDrawn).toBe(false);
    const frozenIds = teams.map((t) => t.entryId).sort();
    expect(made.draw.input.map((t) => t.teamId)).toEqual(frozenIds);
    expect(made.draw.input.map((t) => t.teamName)).toEqual(frozenIds.map((entryId) => teams.find((t) => t.entryId === entryId)!.team.name));
    expect(made.draw.order.map((t) => t.teamId)).toEqual(permuteTeams(frozenIds, made.draw.permutationIndex));
    expect(verifyDraw(cid, made.draw)).toEqual({ ok: true });
    expect(made.draw.freezeDigest).toBe(await expectedFreezeDigest(cid));

    const [row] = await rawQuery("select registration_freeze_id, lifetime_freeze_competition_id, drawn_by_gaming_member_id, intent_id from competition_draws where competition_id = $1", [cid]);
    expect(row).toEqual({ registration_freeze_id: null, lifetime_freeze_competition_id: cid, drawn_by_gaming_member_id: id(competition.organizer), intent_id: intent });
    const entries = await rawQuery(
      `select e.registration_freeze_id, e.lifetime_team_id, t.lifetime_team_id as entry_team, e.input_position, e.draw_position, e.competition_team_id
         from competition_draw_entries e join competition_teams t on t.competition_team_id = e.competition_team_id where e.competition_id = $1 order by e.draw_position`, [cid]);
    expect(entries.map((e) => e.competition_team_id)).toEqual(made.draw.order.map((t) => t.teamId));
    for (const e of entries) {
      expect(e.registration_freeze_id).toBeNull();
      expect(e.lifetime_team_id).toBe(e.entry_team);
      expect(e.input_position).toBe(frozenIds.indexOf(e.competition_team_id) + 1);
    }

    expect((await readDraw(competition, competition.organizer))!.draw).toEqual(made.draw);
    const stranger = await h.newPerson("Stranger");
    for (const who of [teams[0].team.captain, teams[1].team.subCaptain!, teams[2].team.members[0], stranger]) expect(await readDraw(competition, who)).toBeNull();

    const evidence = await drawRowsHash(cid);
    const replay = await draw(competition, intent);
    expect(replay).toEqual({ draw: made.draw, alreadyDrawn: true });
    await expectRefusal(draw(competition), "ALREADY_DRAWN");
    expect(await drawRowsHash(cid)).toBe(evidence);
    expect(await drawCount(cid)).toEqual({ draws: 1, entries: 4 });
    expect(await collateralHash(cid)).toBe(before);
    expect((await rawQuery("select state, published_at from competitions where competition_id = $1", [cid]))[0]).toEqual({ state: "TEAM_REGISTRATION_OPEN", published_at: null });
    // What the next slice depends on: scheduling still asks for a V1 registration freeze and READY_TO_PUBLISH, so this drawn pilot is refused.
    expect((await rawQuery("select competition_schedule_eligibility_problem($1, competition_registration_clock()) as problem", [cid]))[0].problem).toBe("WRONG_STATE");
  });

  it("concurrent requests make exactly one draw: different identifiers get one winner, one identifier gets one draw answered to all", async () => {
    const first = (await frozenLifetime("D4B")).competition;
    const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => draw(first)));
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    for (const a of attempts) if (a.status === "rejected") expect(a.reason).toMatchObject({ name: "CompetitionDrawError", code: "ALREADY_DRAWN" });
    expect(await drawCount(first.competitionId)).toEqual({ draws: 1, entries: 4 });

    const second = (await frozenLifetime("D4C")).competition;
    const intent = randomUUID();
    const same = await Promise.all(Array.from({ length: 6 }, () => draw(second, intent)));
    expect(new Set(same.map((r) => r.draw.drawDigest)).size).toBe(1);
    expect(same.filter((r) => !r.alreadyDrawn)).toHaveLength(1);
    expect(await drawCount(second.competitionId)).toEqual({ draws: 1, entries: 4 });
  });

  it("no draw before the freeze; a request made while the freeze is still committing waits for it and then draws from it", async () => {
    const competition = await h.setUpCompetition("D4R");
    await enterApproved(competition, "D4R", 4);
    const cid = competition.competitionId;
    await expectRefusal(draw(competition), "FREEZE_REQUIRED"); // while entries are open
    await h.passDeadline(cid);
    const before = await collateralHash(cid);
    await expectRefusal(draw(competition), "FREEZE_REQUIRED"); // after the deadline, before the freeze
    expect(await drawCount(cid)).toEqual(NO_DRAW);
    expect(await collateralHash(cid)).toBe(before);

    const db = new Client({ connectionString: h.dbUrl, statement_timeout: 60000 });
    await db.connect();
    try {
      await db.query("begin");
      await db.query("select * from freeze_lifetime_competition_entries_atomically($1, $2)", [cid, id(competition.organizer)]);
      let settled = false;
      const pending = draw(competition).finally(() => { settled = true; });
      pending.catch(() => {});
      let waiting = 0;
      for (let i = 0; i < 200 && waiting === 0 && !settled; i++) {
        await new Promise((r) => setTimeout(r, 25));
        waiting = (await rawQuery("select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted"))[0].n as number;
      }
      expect([waiting > 0, settled], "the request waits on the competition's lock").toEqual([true, false]);
      await db.query("commit");
      expect((await pending).alreadyDrawn).toBe(false);
    } finally {
      await db.query("rollback").catch(() => {});
      await db.end().catch(() => {});
    }
    expect(await drawCount(cid)).toEqual({ draws: 1, entries: 4 });
  });

  it("the real route: the active organizer gets 200 {draw: null}, then 201, then 200 for the exact replay and 409 for a new request; everyone else gets one uniform 404", async () => {
    const { competition, teams } = await frozenLifetime("D4H");
    const cid = competition.competitionId;
    const organizer = await h.tokenFor(competition.organizer);
    const captain = await h.tokenFor(teams[0].team.captain);
    expect(await route("GET", cid, organizer)).toEqual({ status: 200, cache: "no-store, max-age=0", body: { draw: null } });
    for (const answer of [await route("GET", cid, captain), await route("POST", cid, captain, { intentId: randomUUID() })]) {
      expect(answer).toEqual({ status: 404, cache: "no-store, max-age=0", body: { error: DRAW_NOT_FOUND_MESSAGE } });
    }
    expect((await route("GET", cid, null)).status).toBe(401);
    expect((await route("POST", cid, null, { intentId: randomUUID() })).status).toBe(401);
    expect(await drawCount(cid)).toEqual(NO_DRAW);

    const intent = randomUUID();
    const created = await route("POST", cid, organizer, { intentId: intent });
    expect([created.status, created.body.alreadyDrawn]).toEqual([201, false]);
    expect(created.body.draw.semifinals.map((s: { fixtureRole: string }) => s.fixtureRole)).toEqual(["SEMIFINAL_1", "SEMIFINAL_2"]);
    const replay = await route("POST", cid, organizer, { intentId: intent });
    expect([replay.status, replay.body.alreadyDrawn, replay.body.draw]).toEqual([200, true, created.body.draw]);
    const other = await route("POST", cid, organizer, { intentId: randomUUID() });
    expect([other.status, other.body.code]).toEqual([409, "ALREADY_DRAWN"]);
    expect((await route("GET", cid, organizer)).body.draw).toEqual(created.body.draw);
    expect((await route("GET", cid, captain)).status).toBe(404);
    const answered = JSON.stringify(created.body);
    for (const secret of [intent, id(competition.organizer), ...teams.flatMap((t) => t.team.everyone.map(id))]) expect(answered).not.toContain(secret);
  });
});

// =============================================================================================================================================
describe("[refusals] a refused request leaves the competition exactly as it was", () => {
  it.each([3, 5])("a freeze of %i entries is not four: refused by the operation and the route, and nothing changes", async (count) => {
    const { competition } = await frozenLifetime(`N${count}`, count);
    const cid = competition.competitionId;
    const before = await collateralHash(cid);
    await expectRefusal(draw(competition), "TEAM_COUNT");
    const organizer = await h.tokenFor(competition.organizer);
    const refused = await route("POST", cid, organizer, { intentId: randomUUID() });
    expect([refused.status, refused.body.code]).toEqual([409, "TEAM_COUNT"]);
    expect(await route("GET", cid, organizer)).toMatchObject({ status: 200, body: { draw: null } });
    expect(await drawCount(cid)).toEqual(NO_DRAW);
    expect(await collateralHash(cid)).toBe(before);
  });

  describe("on one frozen competition that is never drawn", () => {
    let competition: LifetimeTestCompetition;
    let teams: Entered[];
    let before: string;
    beforeAll(async () => {
      ({ competition, teams } = await frozenLifetime("D4E"));
      before = await collateralHash(competition.competitionId);
    });

    it("nobody but the active organizer can draw it, and nobody else is told anything", async () => {
      const cid = competition.competitionId;
      const operator = await h.makeOperator("Operator Only");
      const other = await h.setUpCompetition("Other");
      const stranger = await h.newPerson("Stranger");
      const callers: Array<[string, string]> = [
        ["a captain", id(teams[0].team.captain)], ["a sub-captain", id(teams[1].team.subCaptain!)], ["a player", id(teams[2].team.members[0])], ["a stranger", id(stranger)],
        ["an operational authority without ownership", id(operator)], ["another competition's organizer", id(other.organizer)], ["an unknown member", randomUUID()],
      ];
      for (const [label, caller] of callers) {
        await expectRejects(draw(competition, randomUUID(), caller), CompetitionAccessDeniedError, label);
        expect(await h.compRepo.getCompetitionDraw(cid, caller), label).toBeNull();
      }
      const nobody = await h.settle("create_competition_draw_atomically", { p_competition_id: cid, p_organizer_gaming_member_id: null, p_intent_id: randomUUID() });
      expect(nobody).toMatchObject({ ok: false, refusal: "COMPETITION_ACCESS_DENIED" });
      await expectRejects(h.compRepo.createCompetitionDraw(randomUUID(), id(competition.organizer), randomUUID()), CompetitionNotFoundError, "an unknown competition");
      for (const token of [await h.tokenFor(teams[3].team.captain), await h.tokenFor(operator)]) {
        expect((await route("POST", cid, token, { intentId: randomUUID() })).status).toBe(404);
        expect((await route("GET", cid, token)).status).toBe(404);
      }
      expect(await drawCount(cid)).toEqual(NO_DRAW);
      expect(await collateralHash(cid)).toBe(before);
    });

    it("an organizer whose hosting access is revoked is refused (judged in a rolled-back revocation)", async () => {
      const message = await rawTransaction(async (db) => {
        const member = id(competition.organizer);
        const application = (await db.query(
          `insert into competition_host_applications (gaming_member_id, state, venue_name, city_area, playing_fields, venue_description, expected_window, expected_team_count,
             confirm_all_adults, confirm_independent_scorekeepers, confirm_pilot_exclusions, decided_by_gaming_member_id, decided_at)
           values ($1, 'APPROVED', 'Fictional venue', 'Fictional area', 2, 'A fictional venue that exists only inside a rolled-back test transaction.', 'a weekend', 4, true, true, true, $1, now())
           returning host_application_id`, [member])).rows[0].host_application_id;
        await db.query(
          `insert into competition_host_capabilities (host_application_id, gaming_member_id, state, competition_id, granted_by_gaming_member_id, consumed_at, revoked_at, revoked_by_gaming_member_id, revoke_reason)
           values ($1, $2, 'REVOKED', $3, $2, now(), now(), $2, 'Revoked inside a rolled-back test transaction.')`, [application, member, competition.competitionId]);
        try {
          await db.query("select create_competition_draw_atomically($1, $2, $3)", [competition.competitionId, member, randomUUID()]);
          return null;
        } catch (err) {
          return (err as Error).message;
        }
      });
      expect(message).toMatch(/^HOST_ACCESS_REVOKED/);
      expect(await drawCount(competition.competitionId)).toEqual(NO_DRAW);
    });

    it.each([
      ["a freeze recording five entries", "update competition_lifetime_freezes set entry_count = 5 where competition_id = $1", "COMPETITION_DRAW_TEAM_COUNT"],
      ["accepted places that no longer match the freeze", "update competition_lifetime_freezes set claim_count = claim_count + 1 where competition_id = $1", "COMPETITION_DRAW_FREEZE_INCONSISTENT"],
      ["a roster range the plan does not carry", "update competition_lifetime_freezes set roster_minimum = roster_minimum + 1 where competition_id = $1", "COMPETITION_DRAW_FREEZE_INCONSISTENT"],
      ["a deadline the plan does not carry", "update competition_lifetime_freezes set registration_deadline_utc = registration_deadline_utc - interval '1 second' where competition_id = $1", "COMPETITION_DRAW_FREEZE_INCONSISTENT"],
      ["a frozen entry no longer accepted", "update competition_teams set status = 'REJECTED', rejection_reason = 'ENTRY_REMOVED_BY_ORGANIZER' where competition_team_id = (select competition_team_id from competition_teams where competition_id = $1 and entry_flow = 'LIFETIME' order by 1 limit 1)", "COMPETITION_DRAW_FREEZE_INCONSISTENT"],
      ["a cancellation", "update competitions set state = 'CANCELLED_WITHOUT_CHAMPION' where competition_id = $1", "COMPETITION_DRAW_WRONG_STATE"],
      ["a state the freeze never leaves", "update competitions set state = 'READY_TO_PUBLISH' where competition_id = $1", "COMPETITION_DRAW_WRONG_STATE"],
    ])("%s refuses the draw (judged on a rolled-back owner change)", async (_label, tamper, code) => {
      expect(await refusedAfter(tamper, competition)).toMatch(new RegExp(`^${code}:`));
      expect(await drawCount(competition.competitionId)).toEqual(NO_DRAW);
      expect(await collateralHash(competition.competitionId)).toBe(before);
    });

    it("the commit-time verification judges whatever writes a lifetime draw: an honest hand-built one passes, every forgery is refused", async () => {
      const cid = competition.competitionId;
      type Forge = {
        digest?: string; actor?: string; source?: string | null; lifetime?: string | null; swapInputs?: boolean; swapOrder?: boolean; entryFreeze?: string | null; entryTeam?: string | null;
      };
      const attempt = (forge: Forge) => rawTransaction(async (db) => {
        try {
          const base = (await db.query(
            `select array_agg(competition_team_id::text order by competition_team_id::text collate "C") as ids, competition_lifetime_freeze_digest($1) as digest
               from competition_teams where competition_id = $1 and entry_flow = 'LIFETIME' and status = 'ACCEPTED'`, [cid])).rows[0];
          const ids: string[] = base.ids;
          const digest = forge.digest ?? base.digest;
          const seed = "ab".repeat(32);
          const made = (await db.query(
            `select competition_draw_permutation_index($1) as index, competition_draw_order($2::uuid[], competition_draw_permutation_index($1))::text[] as ordered`, [seed, ids])).rows[0];
          const order: string[] = made.ordered;
          if (forge.swapOrder) [order[0], order[1]] = [order[1], order[0]];
          const drawDigest = (await db.query("select competition_draw_digest($1, $2, $3, $4, $5::uuid[], $6::uuid[]) as d", [cid, digest, seed, made.index, ids, order])).rows[0].d;
          const drawId = randomUUID();
          await db.query(
            `insert into competition_draws (competition_draw_id, competition_id, registration_freeze_id, lifetime_freeze_competition_id, freeze_digest, algorithm_version, seed, permutation_index,
               drawn_by_gaming_member_id, intent_id, drawn_at, draw_digest) values ($1, $2, $3, $4, $5, 'URBANO-DRAW-PERMUTATION-V1', $6, $7, $8, gen_random_uuid(), now(), $9)`,
            [drawId, cid, forge.source ?? null, forge.lifetime === undefined ? cid : forge.lifetime, digest, seed, made.index, forge.actor ?? id(competition.organizer), drawDigest]);
          for (let position = 1; position <= 4; position++) {
            const teamId = order[position - 1];
            let input = ids.indexOf(teamId) + 1;
            if (forge.swapInputs && position <= 2) input = ids.indexOf(order[2 - position]) + 1;
            await db.query(
              `insert into competition_draw_entries (competition_draw_id, competition_id, registration_freeze_id, lifetime_team_id, draw_position, input_position, competition_team_id)
               select $1, $2, $3, coalesce($4::uuid, t.lifetime_team_id), $5, $6, t.competition_team_id from competition_teams t where t.competition_team_id = $7`,
              [drawId, cid, forge.entryFreeze ?? null, forge.entryTeam ?? null, position, input, teamId]);
          }
          await db.query("set constraints all immediate");
          return { message: null as string | null, constraint: null as string | null };
        } catch (err) {
          return { message: (err as Error).message, constraint: (err as { constraint?: string }).constraint ?? null };
        }
      });

      expect(await attempt({})).toEqual({ message: null, constraint: null });
      expect((await attempt({ digest: sha("another freeze") })).message).toMatch(/^COMPETITION_DRAW_INVALID: a draw must name its own competition's freeze/);
      expect((await attempt({ actor: id(teams[0].team.captain) })).message).toMatch(/^COMPETITION_DRAW_INVALID: a draw is made by the competition's own organizer/);
      expect((await attempt({ swapInputs: true })).message).toMatch(/^COMPETITION_DRAW_INVALID: every entry names its team's own frozen position/);
      expect((await attempt({ swapOrder: true })).message).toMatch(/^COMPETITION_DRAW_INVALID: the drawn order does not follow/);
      expect((await attempt({ lifetime: null })).constraint).toBe("competition_draws_one_source");
      expect((await attempt({ source: randomUUID() })).constraint).toBe("competition_draws_one_source");
      expect((await attempt({ entryFreeze: randomUUID() })).constraint).toBe("competition_draw_entries_one_source");
      const foreign = (await rawQuery("select lifetime_team_id from competition_teams where competition_id = $1 and competition_team_id = $2", [cid, teams[0].entryId]))[0].lifetime_team_id as string;
      expect((await attempt({ entryTeam: foreign })).constraint).toBe("competition_draw_entries_lifetime_entry_fkey");
      expect(await drawCount(cid)).toEqual(NO_DRAW);
    });

    it("once it is really cancelled, the draw is refused as the wrong state and the route says 409", async () => {
      const cid = competition.competitionId;
      auditedMembers.push(id(competition.organizer));
      await cancelCompetition(h.compRepo, cid, id(competition.organizer), "The pilot draw contract test cancels it.");
      const cancelled = await collateralHash(cid);
      await expectRefusal(draw(competition), "WRONG_STATE");
      const answer = await route("POST", cid, await h.tokenFor(competition.organizer), { intentId: randomUUID() });
      expect([answer.status, answer.body.code]).toEqual([409, "WRONG_STATE"]);
      expect(await drawCount(cid)).toEqual(NO_DRAW);
      expect(await collateralHash(cid)).toBe(cancelled);
    });
  });
});

// =============================================================================================================================================
describe("[revocation] an approved host's invite-only pilot", () => {
  it("draws while active; once revoked can neither replay, draw again nor read, and the stored draw is untouched", async () => {
    const hostRepo = new SupabaseHostRepository(h.supabaseUrl, h.serviceKey);
    const reviewer = await h.newPerson("Pilot Reviewer");
    const host = await h.newPerson("Pilot Host");
    auditedMembers.push(id(reviewer), id(host));
    const asGovernance = async <T,>(fn: () => Promise<T>): Promise<T> => {
      const { error } = await h.service.from("authority_grants").insert({ gaming_member_id: id(reviewer), authority_class: "PRODUCT_GOVERNANCE" });
      if (error) throw error;
      try {
        return await fn();
      } finally {
        await h.service.from("authority_grants").delete().eq("gaming_member_id", id(reviewer)).eq("authority_class", "PRODUCT_GOVERNANCE");
      }
    };
    const submitted = await submitHostApplication(hostRepo, id(host), {
      venueName: `Venue ${h.RUN}`, cityArea: "Fictional Heights", playingFields: 2, venueDescription: "A fictional venue used only by the local contract suite.",
      expectedWindow: "a weekend", expectedTeamCount: 4, contactName: "Contract Person", contactPhone: "+504 9999 0000", contactEmail: "contact.contract@example.com", venueAddress: "Calle de contrato 1, Ciudad Ficticia", confirmAllAdults: true, confirmIndependentScorekeepers: true, confirmPilotExclusions: true,
    });
    await asGovernance(() => decideHostApplication(hostRepo, id(reviewer), submitted.publicCode, "APPROVE", null));
    process.env.BECOME_A_HOST_SCHEMA_READY = "true";
    let competitionId = "";
    try {
      const res = await hostCreateRoute(new Request("http://localhost/api/gaming/host/competition", {
        method: "POST", headers: { authorization: `Bearer ${await h.tokenFor(host)}`, "content-type": "application/json" }, body: JSON.stringify({ name: `Pilot ${h.RUN}` }),
      }));
      expect(res.status).toBe(201);
      competitionId = (await res.json()).competition.competitionId;
    } finally {
      delete process.env.BECOME_A_HOST_SCHEMA_READY;
    }
    h.trackCompetition(competitionId);
    const deadlineMs = Date.now() + 2 * 24 * 3600_000;
    const local = (ms: number) => new Date(ms - 6 * 3600_000).toISOString();
    await h.compRepo.savePlanningRevision(competitionId, id(host), randomUUID(), parsePlanningPlan({
      venue: { name: `Cancha ${h.RUN}`, locationDescription: "Calle 5, San José, behind the central market", timeZone: "America/Costa_Rica", simultaneousMatchCapacity: 1, restrictionNotes: "" },
      pitches: [{ label: "A", usable: true, supportedFormats: ["SOCCER_5V5"], restrictionNotes: "" }],
      dates: [{ date: local(deadlineMs + 3 * 24 * 3600_000).slice(0, 10), windows: [{ start: "09:00", end: "13:00" }] }],
      roster: { minimum: 5, maximum: 8 },
      registrationDeadline: { local: local(deadlineMs).slice(0, 16), timeZone: "America/Costa_Rica" },
      rules: { version: "draft-1", snapshot: "Draft registration rules, version one." },
    }, "SOCCER_5V5"));
    await openTeamRegistration(h.compRepo, competitionId, id(host));
    const competition: LifetimeTestCompetition = { competitionId, organizer: host, deadlineMs };
    await h.enableFlow(competition);
    await enterApproved(competition, "HP", 4);
    await freeze(competition, 4);

    const token = await h.tokenFor(host);
    const intent = randomUUID();
    expect((await route("POST", competitionId, token, { intentId: intent })).status).toBe(201);
    const evidence = await drawRowsHash(competitionId);
    await asGovernance(() => revokeHostCapability(hostRepo, id(reviewer), submitted.publicCode, "Pilot draw contract test."));
    await expectRejects(draw(competition, intent), HostAccessRevokedError, "the replay");
    await expectRejects(draw(competition), HostAccessRevokedError, "a new request");
    expect(await readDraw(competition, host)).toBeNull();
    for (const answer of [await route("GET", competitionId, token), await route("POST", competitionId, token, { intentId: intent })]) {
      expect(answer).toMatchObject({ status: 404, body: { error: DRAW_NOT_FOUND_MESSAGE } });
    }
    expect(await drawRowsHash(competitionId)).toBe(evidence);
  }, 300_000);
});
