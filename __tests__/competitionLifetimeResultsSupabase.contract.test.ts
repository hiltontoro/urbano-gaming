import { getSoccerFormatRule, SOCCER_FORMAT_KEYS } from "../lib/gaming/competitions/formats";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { loadEnv } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { createHarness, type BuiltTeam, type LifetimeTestCompetition, type Person } from "./helpers/lifetimeContract";
import { LifetimeMatchError, createLifetimeMatches } from "../lib/gaming/competitions/lifetimeMatches";
import { appointScorekeeper } from "../lib/gaming/competitions/appointScorekeeper";
import { cancelCompetition } from "../lib/gaming/competitions/cancelCompetition";
import { correctFixture } from "../lib/gaming/competitions/correctFixture";
import { POST as forfeitRoute } from "../app/api/gaming/competitions/fixtures/[fixtureId]/forfeit/route";
import { POST as voidRoute } from "../app/api/gaming/competitions/fixtures/[fixtureId]/void/route";
import { POST as captainRoute } from "../app/api/gaming/competitions/fixtures/[fixtureId]/captain-result/route";
// The REAL route handlers, called with real user access tokens against the real local database.
import { POST as openMatchesRoute } from "../app/api/gaming/competitions/[competitionId]/lifetime-matches/route";
import { GET as viewRoute } from "../app/api/gaming/competitions/[competitionId]/route";
import { GET as adminDetailRoute } from "../app/api/gaming/competitions/fixtures/[fixtureId]/admin-detail/route";
import { POST as evidenceRoute } from "../app/api/gaming/competitions/fixtures/[fixtureId]/evidence/route";
import { POST as finalizeRoute } from "../app/api/gaming/competitions/fixtures/[fixtureId]/finalize/route";
import { POST as scorekeeperRoute } from "../app/api/gaming/competitions/fixtures/[fixtureId]/scorekeeper/route";

/**
 * UG-CR-GATE-CFM-027 — an invite-only four-team five-a-side pilot played from its permanent lifetime draw to a champion: frozen rosters, date-only captain reports, agreement and dispute resolution, advancement and the final. Everything
 * runs against a real, disposable, LOOPBACK-ONLY Postgres through the same operations and route handlers the product uses; the people, competitions and rows are synthetic.
 * V1's own behavior is pinned by the existing fixture contract suites, which run unchanged against the same schema.
 */

const supabaseUrl = loadEnv("development", process.cwd(), "").SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
// Every pilot is built from real people and teams through the real operations, and each waits for its registration deadline to pass.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 300_000 });

const h = createHarness("lr");
const { rawQuery, rawTransaction } = h;
const id = (p: Person) => p.gamingMemberId;

const ENV_KEYS = ["COMPETITIONS_SCHEMA_READY", "BECOME_A_HOST_SCHEMA_READY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY"] as const;
const originalEnv: Record<string, string | undefined> = {};
/** The competitions this file made: their fixtures, results and audit rows are removed by the database owner before the shared cleanup. */
const mine: string[] = [];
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
  const db = new Client({ connectionString: h.dbUrl, statement_timeout: 60000 });
  await db.connect();
  try {
    await db.query("set session_replication_role = replica");
    const fixtures = "(select competition_fixture_id from competition_fixtures where competition_id = any($1))";
    for (const sql of [
      `delete from competition_captain_match_reports where competition_fixture_id in ${fixtures}`,
      `delete from competition_captain_match_date_events where competition_fixture_id in ${fixtures}`,
      "delete from competition_lifetime_match_records where competition_id = any($1)",
      "delete from competition_member_participation_records where competition_id = any($1)",
      `delete from competition_participation_attestations where competition_fixture_id in ${fixtures}`,
      `delete from soccer_assist_events where competition_fixture_id in ${fixtures}`,
      `delete from soccer_goal_events where competition_fixture_id in ${fixtures}`,
      `delete from soccer_penalty_shootouts where competition_fixture_id in ${fixtures}`,
      `delete from competition_disputes where competition_fixture_id in ${fixtures}`,
      `delete from competition_checkins where competition_fixture_id in ${fixtures}`,
      `delete from competition_fixture_corrections where competition_fixture_id in ${fixtures}`,
      `delete from competition_fixture_finalizations where competition_fixture_id in ${fixtures}`,
      `delete from competition_fixture_evidence where competition_fixture_id in ${fixtures}`,
      `delete from competition_roster_revision_entries where competition_roster_revision_id in (select competition_roster_revision_id from competition_roster_revisions where competition_fixture_id in ${fixtures})`,
      `delete from competition_roster_revisions where competition_fixture_id in ${fixtures}`,
      "delete from competition_fixtures where competition_id = any($1)",
    ]) await db.query(sql, [mine]);
    if (auditedMembers.length > 0) {
      await db.query("delete from competition_host_capabilities where gaming_member_id = any($1)", [auditedMembers]);
      await db.query("delete from competition_host_applications where gaming_member_id = any($1)", [auditedMembers]);
      await db.query("delete from admin_audit_events where actor_id = any($1)", [auditedMembers]);
    }
  } finally {
    await db.end().catch(() => {});
  }
  await h.cleanup();
  const [left] = await rawQuery("select count(*)::int as n from competition_fixtures where competition_id = any($1)", [mine]);
  expect(left.n, "no fixture of this run is left behind").toBe(0);
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
}, 600_000);

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Building a pilot: four teams of six, five of each on the entry's roster (the sixth is a team member who is NOT on the frozen roster), frozen, and optionally drawn
// ---------------------------------------------------------------------------------------------------------------------------------------------

interface Side { team: BuiltTeam; entryId: string; roster: Person[]; extra: Person }
interface Pilot { competition: LifetimeTestCompetition; cid: string; sides: Side[]; scorekeeper: Person; stranger: Person }

async function pilot(label: string, opts: { draw?: boolean; configured?: boolean } = {}): Promise<Pilot> {
  const competition = await h.setUpCompetition(label, opts.configured
    ? { structure: { kind: "KNOCKOUT", teamCount: 4 }, lifetimeFlow: false } : {});
  mine.push(competition.competitionId);
  const sides: Side[] = [];
  for (let i = 0; i < 4; i++) {
    const team = await h.buildTeam(`${label}${i}`, 6);
    const { entryId } = await h.enterTeam(competition, team);
    const roster = team.everyone.slice(0, 5);
    await h.rosterUp(entryId, team.captain, competition, roster);
    await h.approveEntries(competition, entryId);
    sides.push({ team, entryId, roster, extra: team.everyone[5] });
  }
  const scorekeeper = await h.newPerson(`${label} Scorekeeper`);
  await h.register(competition, scorekeeper);
  const stranger = await h.newPerson(`${label} Stranger`);
  await h.passDeadline(competition.competitionId);
  await h.one("freeze_lifetime_competition_entries_atomically", { p_competition_id: competition.competitionId, p_organizer_gaming_member_id: id(competition.organizer) });
  const built: Pilot = { competition, cid: competition.competitionId, sides, scorekeeper, stranger };
  if (opts.draw !== false) await drawIt(built);
  return built;
}

const drawIt = (p: Pilot) => h.compRepo.createCompetitionDraw(p.cid, id(p.competition.organizer), randomUUID());

/** The four sides in the order of the stored draw: positions 1 and 2 play the first semifinal, 3 and 4 the second. */
async function drawOrder(p: Pilot): Promise<Side[]> {
  const rows = await rawQuery("select competition_team_id from competition_draw_entries where competition_id = $1 order by draw_position", [p.cid]);
  return rows.map((r) => p.sides.find((s) => s.entryId === r.competition_team_id)!);
}

type FixtureRow = { competition_fixture_id: string; fixture_role: string; state: string; scheduled_at: string | null; lifetime_competition_draw_id: string | null;
  team_a_competition_team_id: string | null; team_b_competition_team_id: string | null; team_a_source_fixture_id: string | null; team_b_source_fixture_id: string | null;
  scorekeeper_gaming_member_id: string | null };
async function fixtures(cid: string): Promise<Record<"SEMIFINAL_1" | "SEMIFINAL_2" | "FINAL", FixtureRow>> {
  const rows = (await rawQuery("select * from competition_fixtures where competition_id = $1", [cid])) as FixtureRow[];
  return Object.fromEntries(rows.map((r) => [r.fixture_role, r])) as Record<"SEMIFINAL_1" | "SEMIFINAL_2" | "FINAL", FixtureRow>;
}
const stateOf = async (fixtureId: string) => (await rawQuery("select state from competition_fixtures where competition_fixture_id = $1", [fixtureId]))[0].state as string;

it("captain reports close on agreement and a host resolves a disputed semifinal", async () => {
  const p = await pilot("CAPREPORT", { configured: true });
  const order = await drawOrder(p);
  await createLifetimeMatches(h.compRepo, p.cid, id(p.competition.organizer));
  const fx = await fixtures(p.cid);
  const sf1 = fx.SEMIFINAL_1.competition_fixture_id;
  const activeRosterMember = order[0].roster[0];
  const checkinRoute = await import("../app/api/gaming/competitions/fixtures/[fixtureId]/checkin/route");
  const refusedCheckin = await checkinRoute.POST(new Request("http://localhost/checkin", {
    method: "POST",
    headers: { authorization: `Bearer ${await h.tokenFor(activeRosterMember)}` },
  }), { params: { fixtureId: sf1 } });
  expect(refusedCheckin.status).toBe(409);
  expect(await stateOf(sf1)).toBe("ROSTER_DECLARED");
  expect(await rawQuery("select count(*)::int as n from competition_checkins where competition_fixture_id = $1", [sf1]))
    .toEqual([{ n: 0 }]);
  const sf2 = fx.SEMIFINAL_2.competition_fixture_id;
  const final = fx.FINAL.competition_fixture_id;
  const route = await import("../app/api/gaming/competitions/fixtures/[fixtureId]/captain-result/route");
  const routeRequest = async (fixture: string, actor: Person, body?: unknown) => {
    const token = await h.tokenFor(actor);
    const request = new Request(`http://localhost/api/gaming/competitions/fixtures/${fixture}/captain-result`, {
      method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return body === undefined ? route.GET(request, { params: { fixtureId: fixture } })
      : route.POST(request, { params: { fixtureId: fixture } });
  };
  const read = async (fixture: string, actor: Person) => (await rawQuery(
    "select read_competition_captain_match($1,$2) as result", [fixture, id(actor)],
  ))[0].result;
  const write = async (fixture: string, actor: Person, a: number, b: number, players: Person[], shootout: string | null = null) => (await rawQuery(
    "select write_competition_captain_match($1,$2,$3,$4,$5,$6,null,null) as result",
    [fixture, id(actor), a, b, shootout, players.map(id)],
  ))[0].result;
  const resolve = async (actor: Person) => (await rawQuery(
    "select write_competition_captain_match($1,$2,null,null,null,null,'B','Verified with both teams') as result",
    [sf2, id(actor)],
  ))[0].result;
  expect(await read(sf1, p.stranger)).toBeNull();
  expect((await routeRequest(sf1, p.stranger)).status).toBe(404);
  expect(await read(final, order[0].team.captain)).toBeNull();
  const appointment = await import("../app/api/gaming/competitions/fixtures/[fixtureId]/scorekeeper/route");
  const refusedAppointment = await appointment.POST(new Request("http://localhost/scorekeeper", {
    method: "POST",
    headers: { authorization: `Bearer ${await h.tokenFor(p.competition.organizer)}`, "content-type": "application/json" },
    body: JSON.stringify({ scorekeeperGamingMemberId: id(p.scorekeeper) }),
  }), { params: { fixtureId: sf1 } });
  expect(refusedAppointment.status).toBe(409);
  expect(await refusedAppointment.json()).toEqual({ error: "This match uses captain reports. Open Match reports to manage its result." });
  expect((await fixtures(p.cid)).SEMIFINAL_1.scorekeeper_gaming_member_id).toBeNull();
  const host = p.competition.organizer;
  const dateAction = (fixture: string, actor: Person, action: string, date: string | null, reason: string | null = null, requestId: string | null = null) =>
    routeRequest(fixture, actor, { dateAction: action, matchDate: date, reason, requestId });
  const date = "2026-12-01";
  const changed = "2026-12-02";
  expect((await dateAction(final, host, "ASSIGN", date)).status).toBe(409);
  expect((await dateAction(sf1, p.stranger, "ASSIGN", date)).status).toBe(404);
  expect((await dateAction(sf1, host, "ASSIGN", date)).status).toBe(200);
  expect((await dateAction(sf2, host, "ASSIGN", date)).status).toBe(200);
  expect((await dateAction(sf1, p.stranger, "REQUEST", changed, "Clubhouse unavailable")).status).toBe(404);
  expect((await dateAction(sf1, order[0].team.captain, "REQUEST", changed, "Clubhouse unavailable")).status).toBe(200);
  const pending = await read(sf1, order[1].team.captain) as { requestId: string };
  expect(pending).toMatchObject({ matchDate: date, dateStatus: "REQUEST", proposedDate: changed, canReport: false });
  expect((await dateAction(sf1, order[1].team.captain, "APPROVE", changed, null, pending.requestId)).status).toBe(404);
  expect((await dateAction(sf1, host, "REJECT", null, null, pending.requestId)).status).toBe(200);
  expect(await read(sf1, order[1].team.captain)).toMatchObject({ matchDate: date, dateStatus: "REJECT" });
  expect((await dateAction(sf1, order[1].team.captain, "REQUEST", null, "Team unavailable")).status).toBe(200);
  const next = await read(sf1, host) as { requestId: string };
  expect((await dateAction(sf1, host, "APPROVE", changed, null, pending.requestId)).status).toBe(409);
  expect((await dateAction(sf1, host, "APPROVE", changed, null, next.requestId)).status).toBe(200);
  expect(await read(sf1, order[0].team.captain)).toMatchObject({ matchDate: changed, dateStatus: "APPROVE", canReport: true });
  const own = await read(sf1, order[0].team.captain) as { roster: Array<{ id: string }> };
  expect(own.roster.map((member) => member.id).sort()).toEqual(order[0].roster.map(id).sort());
  expect(await write(sf1, p.stranger, 2, 1, order[0].roster)).toBeNull();
  await expect(write(sf1, order[0].team.captain, 2, 1, order[0].roster.slice(0, 3))).rejects.toThrow("CAPTAIN_REPORT_ROSTER_INVALID");
  await expect(write(sf1, order[0].team.captain, 2, 1, [...order[0].roster.slice(0, 4), order[1].roster[0]])).rejects.toThrow("CAPTAIN_REPORT_ROSTER_INVALID");
  const deputy = order[0].team.subCaptain!;
  const body = { teamAScore: 2, teamBScore: 1, shootoutWinner: null, participantIds: order[0].roster.map(id) };
  expect(await read(sf1, deputy)).toMatchObject({ canReport: true });
  expect((await routeRequest(sf1, order[0].roster[3], body)).status).toBe(404);
  const firstReport = await routeRequest(sf1, deputy, {
    teamAScore: 2, teamBScore: 1, shootoutWinner: null, participantIds: order[0].roster.map(id),
  });
  expect(firstReport.status).toBe(200);
  expect(await firstReport.json()).toEqual({ status: "WAITING" });
  await expect(write(sf1, order[0].team.captain, 2, 1, order[0].roster)).rejects.toThrow("CAPTAIN_REPORT_EXISTS");
  expect(await read(sf1, deputy)).toMatchObject({ canReport: false });
  expect(await rawQuery("select captain_id from competition_captain_match_reports where competition_fixture_id = $1", [sf1]))
    .toEqual([{ captain_id: id(deputy) }]);
  expect(await write(sf1, order[1].team.captain, 2, 1, order[1].roster)).toEqual({ status: "CLOSED", winner: order[0].entryId });
  expect(await rawQuery("select assigned_date::text, played_local, played_at_utc from competition_lifetime_match_records where competition_fixture_id = $1", [sf1]))
    .toEqual([{ assigned_date: changed, played_local: null, played_at_utc: null }]);
  expect(await write(sf2, order[2].team.captain, 1, 1, order[2].roster, "A")).toEqual({ status: "WAITING" });
  expect(await write(sf2, order[3].team.captain, 1, 1, order[3].roster, "B")).toEqual({ status: "DISPUTED" });
  expect(await read(sf2, p.competition.organizer)).toMatchObject({ status: "DISPUTED", canResolve: true });
  expect(await resolve(p.stranger)).toBeNull();
  expect((await fixtures(p.cid)).FINAL.team_b_competition_team_id).toBeNull();
  expect(await resolve(p.competition.organizer)).toEqual({ status: "CLOSED", winner: order[3].entryId });
  expect((await dateAction(final, host, "ASSIGN", date)).status).toBe(200);
  expect(await write(final, order[0].team.captain, 3, 2, order[0].roster)).toEqual({ status: "WAITING" });
  expect(await write(final, order[3].team.captain, 2, 3, order[3].roster)).toEqual({ status: "DISPUTED" });
  const admin = p.stranger;
  await rawQuery("insert into authority_grants (gaming_member_id, authority_class, granted_by) values ($1, 'OPERATIONAL', $2)", [id(admin), id(p.competition.organizer)]);
  try {
    const official = { officialScore: { teamAScore: 4, teamBScore: 0, shootoutWinner: null }, reason: "Verified with both teams" };
    expect((await routeRequest(final, order[0].team.captain, official)).status).toBe(404);
    expect((await routeRequest(final, admin, { ...official, reason: " " })).status).toBe(400);
    const resolved = await routeRequest(final, admin, official);
    expect(await rawQuery("select reason from competition_fixture_finalizations where competition_fixture_id = $1", [final]))
      .toEqual([{ reason: "Official score: Verified with both teams" }]);
    expect(await rawQuery("select team_a_score, team_b_score from competition_fixture_evidence where competition_fixture_id = $1", [final]))
      .toEqual([{ team_a_score: 4, team_b_score: 0 }]);
    expect(await rawQuery("select count(*)::int as n from competition_captain_match_reports where competition_fixture_id = $1", [final]))
      .toEqual([{ n: 2 }]);
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toEqual({ status: "CLOSED", winner: order[0].entryId });
  } finally {
    await rawQuery("delete from authority_grants where gaming_member_id = $1", [id(admin)]);
  }
  expect((await rawQuery("select state from competitions where competition_id = $1", [p.cid]))[0].state).toBe("COMPLETE");
  expect((await rawQuery("select count(*)::int as n from soccer_goal_events where competition_fixture_id = $1", [final]))[0].n).toBe(0);
  const finalBefore = await resultRows(final);
  const goal = { goalId: randomUUID(), scorerId: id(order[0].roster[0]) };
  expect((await routeRequest(final, order[0].team.captain, { ...goal, scorerId: id(order[3].roster[0]) })).status).toBe(400);
  expect(await read(final, order[0].team.captain)).toMatchObject({ status: "CLOSED", canAddGoal: true });
  expect((await routeRequest(final, order[0].team.captain, goal)).status).toBe(200);
  expect((await routeRequest(final, order[0].team.captain, goal)).status).toBe(200);
  const credited = await rawQuery("select goals from competition_member_participation_records where competition_fixture_id = $1 and gaming_member_id = $2 and is_current", [final, goal.scorerId]);
  expect(credited).toEqual([{ goals: 1 }]);
  const finalAfter = await resultRows(final);
  expect(finalAfter.evidence).toEqual(finalBefore.evidence);
  expect((await fixtures(p.cid)).FINAL.state).toBe("FINALIZED");
}, 60_000);

/** The people on a team's current roster for one fixture, as sorted ids. */
it("a host recovers a missing report or records a no-show after the match date", async () => {
  const p = await pilot("RECOVERY");
  const order = await drawOrder(p);
  const host = p.competition.organizer;
  await createLifetimeMatches(h.compRepo, p.cid, id(host));
  const fx = await fixtures(p.cid);
  const one = fx.SEMIFINAL_1.competition_fixture_id;
  const two = fx.SEMIFINAL_2.competition_fixture_id;
  const token = await h.tokenFor(host);
  const submit = (fixture: string, body: unknown) => captainRoute(new Request("http://localhost/captain-result", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  }), { params: { fixtureId: fixture } });
  const official = { officialScore: { teamAScore: 3, teamBScore: 1, shootoutWinner: null }, reason: "Verified the match sheet" };
  expect((await submit(one, official)).status).toBe(409);
  await assignDate(one, id(host));
  const today = (await rawQuery("select (now() at time zone 'America/Costa_Rica')::date::text as today"))[0].today;
  expect((await submit(two, { dateAction: "ASSIGN", matchDate: today, reason: null, requestId: null })).status).toBe(200);
  expect((await submit(two, { forfeitingSide: "B", reason: "Premature no-show" })).status).toBe(409);
  await rawQuery("select write_competition_captain_match_date($1,$2,'REQUEST',$3,'Date arranged by teams',null)",
    [two, id(order[2].team.captain), matchDate]);
  const request = (await rawQuery("select read_competition_captain_match($1,$2) as result", [two, id(host)]))[0].result;
  expect((await submit(two, { dateAction: "APPROVE", matchDate, reason: null, requestId: request.requestId })).status).toBe(200);
  expect(await report(one, order[0], 2, 1)).toEqual({ status: "WAITING" });
  expect((await submit(one, { ...official, reason: " " })).status).toBe(400);
  const saved = await submit(one, official);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ status: "CLOSED", winner: order[0].entryId });
  expect(await reportsOf(one)).toEqual([{ score_a: 2, score_b: 1, shootout_side: null }]);
  expect(await resultRows(one)).toMatchObject({ attestations: 5, finalizations: 1 });
  const noShow = await submit(two, { forfeitingSide: "B", reason: "Team did not show" });
  expect(noShow.status).toBe(200);
  expect(await noShow.json()).toEqual({ status: "CLOSED", winner: order[2].entryId });
  expect(await resultRows(two)).toMatchObject({ attestations: 0, finalizations: 1, state: "FORFEIT_FINALIZED" });
  expect((await fixtures(p.cid)).FINAL).toMatchObject({ team_a_competition_team_id: order[0].entryId, team_b_competition_team_id: order[2].entryId });
  const correction = (a: number, b: number) => ({
    correctedScore: { teamAScore: a, teamBScore: b, shootoutWinner: null }, reason: "Corrected from the official sheet",
  });
  const fixed = await submit(one, correction(1, 2));
  expect(fixed.status).toBe(200);
  expect(await fixed.json()).toEqual({ status: "CLOSED", winner: order[1].entryId });
  const final = (await fixtures(p.cid)).FINAL;
  expect(final.team_a_competition_team_id).toBe(order[1].entryId);
  expect(await rosterOf(final.competition_fixture_id, order[1].entryId)).toEqual(sortedIds(order[1].roster));
  expect(await rawQuery("select team_a_score, team_b_score, is_current from competition_fixture_evidence where competition_fixture_id = $1 order by is_current",
    [one])).toEqual([{ team_a_score: 3, team_b_score: 1, is_current: false }, { team_a_score: 1, team_b_score: 2, is_current: true }]);
  expect(await rawQuery("select reason from competition_fixture_corrections where competition_fixture_id = $1", [one]))
    .toEqual([{ reason: "Corrected from the official sheet" }]);
  await assignDate(final.competition_fixture_id, id(host));
  expect(await report(final.competition_fixture_id, order[1], 2, 0)).toEqual({ status: "WAITING" });
  const blocked = await submit(one, correction(5, 1));
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toMatchObject({ error: expect.stringContaining("URBANO must review") });
  expect((await fixtures(p.cid)).FINAL.team_a_competition_team_id).toBe(order[1].entryId);
  expect(await reportsOf(one)).toHaveLength(1);
});

it("the pilot host cannot enter as a team leader or claim a roster spot", async () => {
  const competition = await h.setUpCompetition("HOST-BOUNDARY");
  mine.push(competition.competitionId);
  const host = competition.organizer;
  const team = await h.buildTeam("Independent", 4);
  await h.addMember(team.teamId, team.captain, host);
  const { entryId } = await h.enterTeam(competition, team);
  await h.refused("propose_lifetime_entry_roster_claims_atomically", {
    p_competition_team_id: entryId, p_actor_gaming_member_id: id(team.captain), p_gaming_member_ids: [id(host)],
  }, "LIFETIME_PILOT_HOST_PARTICIPATION");
  expect(await rawQuery("select status from competition_lifetime_roster_claims where competition_team_id = $1 and gaming_member_id = $2",
    [entryId, id(host)])).toEqual([]);
  const second = await h.setUpCompetition("HOST-LEADER");
  mine.push(second.competitionId);
  const led = await h.createTeam(second.organizer);
  const member = await h.newPerson("Host Team Member");
  await h.addMember(led.teamId, second.organizer, member);
  await h.register(second, second.organizer);
  await h.refused("enter_lifetime_team_into_competition_atomically", {
    p_competition_id: second.competitionId, p_lifetime_team_id: led.teamId, p_actor_gaming_member_id: id(second.organizer),
  }, "LIFETIME_PILOT_HOST_PARTICIPATION");
});

async function rosterOf(fixtureId: string, entryId: string): Promise<string[]> {
  return (await rawQuery(
    `select e.gaming_member_id from competition_roster_revisions r join competition_roster_revision_entries e on e.competition_roster_revision_id = r.competition_roster_revision_id
      where r.competition_fixture_id = $1 and r.competition_team_id = $2 and r.is_current order by 1`, [fixtureId, entryId])).map((r) => r.gaming_member_id as string);
}
const sortedIds = (people: Person[]) => people.map(id).sort();
const currentRosterTeams = async (fixtureId: string) => (await rawQuery(
  "select distinct competition_team_id from competition_roster_revisions where competition_fixture_id = $1 and is_current order by 1", [fixtureId])).map((r) => r.competition_team_id as string);

/** Everything a refused result must leave exactly as it was. */
async function resultRows(fixtureId: string) {
  return (await rawQuery(
    `select (select count(*)::int from competition_fixture_evidence where competition_fixture_id = $1) as evidence,
            (select count(*)::int from soccer_goal_events where competition_fixture_id = $1) as goals,
            (select count(*)::int from soccer_assist_events where competition_fixture_id = $1) as assists,
            (select count(*)::int from competition_participation_attestations where competition_fixture_id = $1) as attestations,
            (select count(*)::int from soccer_penalty_shootouts where competition_fixture_id = $1) as shootouts,
            (select count(*)::int from competition_lifetime_match_records where competition_fixture_id = $1) as records,
            (select count(*)::int from competition_fixture_finalizations where competition_fixture_id = $1) as finalizations,
            (select state from competition_fixtures where competition_fixture_id = $1) as state`, [fixtureId]))[0];
}
const NOTHING_YET = { evidence: 0, goals: 0, assists: 0, attestations: 0, shootouts: 0, records: 0, finalizations: 0 };

const matchDate = "2026-12-07";
const reportBody = (side: Side, teamAScore: number, teamBScore: number, shootoutWinner: "A" | "B" | null = null) =>
  ({ teamAScore, teamBScore, shootoutWinner, participantIds: side.roster.map(id) });

const assignDate = (fixture: string, actor: string) => rawQuery(
  "select write_competition_captain_match_date($1,$2,'ASSIGN',$3,null,null) as result", [fixture, actor, matchDate],
);
const report = async (fixture: string, side: Side, a: number, b: number, shootout: "A" | "B" | null = null, players = side.roster) =>
  (await rawQuery("select write_competition_captain_match($1,$2,$3,$4,$5,$6,null,null) as result",
    [fixture, id(side.team.captain), a, b, shootout, players.map(id)]))[0].result;
const reportsOf = (fixture: string) => rawQuery(
  "select score_a, score_b, shootout_side from competition_captain_match_reports where competition_fixture_id = $1 order by competition_team_id", [fixture],
);

async function expectLifetimeRefusal(promise: Promise<unknown>, code: string): Promise<void> {
  const outcome = await promise.then(() => null, (err: unknown) => err);
  expect(outcome, `must be refused with ${code}`).toBeInstanceOf(LifetimeMatchError);
  expect((outcome as LifetimeMatchError).code).toBe(code);
}

/** The message a statement raises in a rolled-back transaction (null: it succeeded). */
async function messageOf(statement: string, params: unknown[] = [], before: string[] = []): Promise<string | null> {
  return rawTransaction(async (db) => {
    for (const sql of before) await db.query(sql);
    try {
      await db.query(statement, params);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  });
}

// =============================================================================================================================================
describe("[schema] one table, two operations, and nothing new for anyone else", () => {
  it("the record table is readable by the service role only; the operations are service-role only; every helper and guard is executable by nobody", async () => {
    const [table] = await rawQuery(
      `select c.relrowsecurity as rls,
              has_table_privilege('service_role', c.oid, 'SELECT') as svc_select, has_table_privilege('service_role', c.oid, 'INSERT') as svc_insert,
              has_table_privilege('service_role', c.oid, 'UPDATE') as svc_update, has_table_privilege('service_role', c.oid, 'DELETE') as svc_delete,
              has_table_privilege('service_role', c.oid, 'TRUNCATE') as svc_truncate,
              has_table_privilege('anon', c.oid, 'SELECT') as anon_select, has_table_privilege('authenticated', c.oid, 'SELECT') as auth_select,
              has_table_privilege('authenticated', c.oid, 'INSERT') as auth_insert
         from pg_class c where c.oid = 'public.competition_lifetime_match_records'::regclass`);
    expect(table).toEqual({ rls: true, svc_select: true, svc_insert: false, svc_update: false, svc_delete: false, svc_truncate: false, anon_select: false, auth_select: false, auth_insert: false });

    const functions = await rawQuery(
      `select p.proname, p.prosecdef, array_to_string(p.proconfig, ',') as config, has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated, has_function_privilege('service_role', p.oid, 'EXECUTE') as service,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1) order by p.proname`,
      [["create_lifetime_matches_atomically", "submit_lifetime_match_result_atomically", "competition_lifetime_match_rosters", "competition_fixtures_lifetime_flow_guard",
        "competition_fixtures_lifetime_match_guard", "competition_roster_revision_entries_lifetime_guard", "soccer_goal_events_lifetime_guard", "soccer_assist_events_lifetime_guard",
        "soccer_penalty_shootouts_lifetime_guard", "competition_fixture_finalizations_lifetime_guard", "competition_fixture_evidence_lifetime_details_guard",
        "competition_fixtures_lifetime_rosters_trigger"]]);
    expect(functions).toHaveLength(12);
    for (const f of functions) {
      const operation = f.proname === "create_lifetime_matches_atomically" || f.proname === "submit_lifetime_match_result_atomically";
      expect([f.anon, f.authenticated, f.public], f.proname).toEqual([false, false, false]);
      expect(f.service, f.proname).toBe(operation);
      if (f.proname !== "competition_lifetime_match_rosters") expect(f.prosecdef, f.proname).toBe(true);
      expect(f.config, f.proname).toContain("search_path=public, pg_temp");
    }
  });

  it("a fixture is scheduled or arranged, by constraint; the guards exist, are enabled, and the two commit-time rules are deferred", async () => {
    const [column] = await rawQuery("select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'competition_fixtures' and column_name = 'scheduled_at'");
    expect(column.is_nullable).toBe("YES");
    const constraints = await rawQuery("select conname, contype from pg_constraint where conname = any($1) order by conname", [["competition_fixtures_scheduled_or_arranged", "competition_fixtures_lifetime_draw_fkey"]]);
    expect(constraints).toEqual([{ conname: "competition_fixtures_lifetime_draw_fkey", contype: "f" }, { conname: "competition_fixtures_scheduled_or_arranged", contype: "c" }]);
    const triggers = await rawQuery(
      `select tgrelid::regclass::text as tbl, tgname, tgenabled, tgdeferrable, tginitdeferred from pg_trigger where not tgisinternal and tgname = any($1) order by tgname`,
      [["competition_fixtures_lifetime_match_guard", "competition_roster_revision_entries_lifetime_guard", "soccer_goal_events_lifetime_guard", "soccer_assist_events_lifetime_guard",
        "soccer_penalty_shootouts_lifetime_guard", "competition_fixture_finalizations_lifetime_guard", "competition_fixture_evidence_lifetime_details", "competition_fixtures_lifetime_rosters",
        "competition_lifetime_match_records_history_rows", "competition_lifetime_match_records_history_truncate"]]);
    expect(triggers.map((t) => `${t.tbl}.${t.tgname}:${t.tgenabled}:${t.tgdeferrable ? (t.tginitdeferred ? "deferred" : "deferrable") : "immediate"}`)).toEqual([
      "competition_fixture_evidence.competition_fixture_evidence_lifetime_details:O:deferred",
      "competition_fixture_finalizations.competition_fixture_finalizations_lifetime_guard:O:immediate",
      "competition_fixtures.competition_fixtures_lifetime_match_guard:O:immediate",
      "competition_fixtures.competition_fixtures_lifetime_rosters:O:deferred",
      "competition_lifetime_match_records.competition_lifetime_match_records_history_rows:O:immediate",
      "competition_lifetime_match_records.competition_lifetime_match_records_history_truncate:O:immediate",
      "competition_roster_revision_entries.competition_roster_revision_entries_lifetime_guard:O:immediate",
      "soccer_assist_events.soccer_assist_events_lifetime_guard:O:immediate",
      "soccer_goal_events.soccer_goal_events_lifetime_guard:O:immediate",
      "soccer_penalty_shootouts.soccer_penalty_shootouts_lifetime_guard:O:immediate",
    ]);
  });
});

// =============================================================================================================================================
describe("[journey] one pilot, from its permanent draw to its champion", () => {
  let P: Pilot;
  let order: Side[];
  let fx: Record<"SEMIFINAL_1" | "SEMIFINAL_2" | "FINAL", FixtureRow>;
  const org = () => id(P.competition.organizer);
  const sf1 = () => fx.SEMIFINAL_1.competition_fixture_id;
  const sf2 = () => fx.SEMIFINAL_2.competition_fixture_id;
  const final = () => fx.FINAL.competition_fixture_id;

  beforeAll(async () => {
    P = await pilot("JA", { draw: false });
  }, 600_000);

  it("no match exists before the draw, for the organizer or anyone else, and nobody but the active organizer is told anything", async () => {
    const cid = P.cid;
    const captain = P.sides[0].team.captain;
    // The organizer is told the matches need the draw; the application answers everyone else with one uniform not-available.
    await expectLifetimeRefusal(createLifetimeMatches(h.compRepo, cid, org()), "DRAW_REQUIRED");
    for (const caller of [captain, P.sides[1].team.subCaptain!, P.sides[2].roster[3], P.scorekeeper, P.stranger]) {
      await expectLifetimeRefusal(createLifetimeMatches(h.compRepo, cid, id(caller)), "NOT_AVAILABLE");
    }
    await expectLifetimeRefusal(createLifetimeMatches(h.compRepo, randomUUID(), org()), "NOT_AVAILABLE");
    // The database decides again, whatever the application checked: the same refusals, and a missing caller is refused, not waved through.
    for (const caller of [captain, P.scorekeeper, P.stranger]) {
      await h.refused("create_lifetime_matches_atomically", { p_competition_id: cid, p_organizer_gaming_member_id: id(caller) }, "COMPETITION_ACCESS_DENIED");
    }
    await h.refused("create_lifetime_matches_atomically", { p_competition_id: cid, p_organizer_gaming_member_id: null }, "COMPETITION_ACCESS_DENIED");
    await h.refused("create_lifetime_matches_atomically", { p_competition_id: randomUUID(), p_organizer_gaming_member_id: org() }, "COMPETITION_NOT_FOUND");
    await h.refused("create_lifetime_matches_atomically", { p_competition_id: cid, p_organizer_gaming_member_id: org() }, "LIFETIME_MATCHES_DRAW_REQUIRED");
    expect((await rawQuery("select count(*)::int as n from competition_fixtures where competition_id = $1", [cid]))[0].n).toBe(0);

    // A competition that never enabled the invite-only flow has no draw to make matches from.
    const plain = await h.setUpCompetition("JV1", { lifetimeFlow: false });
    mine.push(plain.competitionId);
    await expectLifetimeRefusal(createLifetimeMatches(h.compRepo, plain.competitionId, id(plain.organizer)), "NOT_ENABLED");
    await h.refused("create_lifetime_matches_atomically", { p_competition_id: plain.competitionId, p_organizer_gaming_member_id: id(plain.organizer) }, "LIFETIME_FLOW_NOT_ENABLED");
  });

  it("the draw gives exactly the three matches, once, however many ask at once; the pairings are the draw's and nothing else about the competition changes", async () => {
    const cid = P.cid;
    await drawIt(P);
    order = await drawOrder(P);
    expect(order).toHaveLength(4);
    const beforeDraw = await rawQuery("select competition_draw_id, draw_digest, seed from competition_draws where competition_id = $1", [cid]);
    const beforeCompetition = (await rawQuery("select state, published_at, organizer_gaming_member_id from competitions where competition_id = $1", [cid]))[0];

    const attempts = await Promise.all(Array.from({ length: 6 }, () => createLifetimeMatches(h.compRepo, cid, org())));
    expect(attempts.filter((a) => !a.alreadyCreated)).toHaveLength(1);
    const ids = new Set(attempts.map((a) => JSON.stringify(a.fixtures.map((f) => [f.fixtureRole, f.competitionFixtureId]).sort())));
    expect(ids.size, "every caller is told the same three matches").toBe(1);
    fx = await fixtures(cid);
    expect(Object.keys(fx).sort()).toEqual(["FINAL", "SEMIFINAL_1", "SEMIFINAL_2"]);
    expect((await rawQuery("select count(*)::int as n from competition_fixtures where competition_id = $1", [cid]))[0].n).toBe(3);

    const [draw] = beforeDraw;
    for (const row of Object.values(fx)) {
      expect([row.scheduled_at, row.lifetime_competition_draw_id, row.scorekeeper_gaming_member_id], row.fixture_role).toEqual([null, draw.competition_draw_id, null]);
    }
    expect([fx.SEMIFINAL_1.team_a_competition_team_id, fx.SEMIFINAL_1.team_b_competition_team_id]).toEqual([order[0].entryId, order[1].entryId]);
    expect([fx.SEMIFINAL_2.team_a_competition_team_id, fx.SEMIFINAL_2.team_b_competition_team_id]).toEqual([order[2].entryId, order[3].entryId]);
    expect([fx.FINAL.team_a_competition_team_id, fx.FINAL.team_b_competition_team_id]).toEqual([null, null]);
    expect([fx.FINAL.team_a_source_fixture_id, fx.FINAL.team_b_source_fixture_id]).toEqual([sf1(), sf2()]);
    expect([fx.SEMIFINAL_1.state, fx.SEMIFINAL_2.state, fx.FINAL.state]).toEqual(["ROSTER_DECLARED", "ROSTER_DECLARED", "SCHEDULED"]);

    // Nothing else moved: the draw is the same record, and the competition is exactly as it was (still open for team entries, not published).
    expect(await rawQuery("select competition_draw_id, draw_digest, seed from competition_draws where competition_id = $1", [cid])).toEqual(beforeDraw);
    expect((await rawQuery("select state, published_at, organizer_gaming_member_id from competitions where competition_id = $1", [cid]))[0]).toEqual(beforeCompetition);
    expect(beforeCompetition).toMatchObject({ state: "TEAM_REGISTRATION_OPEN", published_at: null });

    // A replay, long after, is the same answer.
    const replay = await createLifetimeMatches(h.compRepo, cid, org());
    expect(replay.alreadyCreated).toBe(true);
    expect(replay.fixtures.find((f) => f.fixtureRole === "FINAL")!.competitionFixtureId).toBe(final());
    // The repository reads the arranged matches back with no scheduled time.
    const read = await h.compRepo.getCompetitionFixtures(cid);
    expect(read.map((f) => f.scheduledAt)).toEqual([null, null, null]);
  });

  it("the rosters of a match are the frozen accepted players of its two teams, written by the database; the final has none until its teams are known", async () => {
    for (const [fixture, sides] of [[sf1(), [order[0], order[1]]], [sf2(), [order[2], order[3]]]] as Array<[string, Side[]]>) {
      for (const side of sides) {
        expect(await rosterOf(fixture, side.entryId), side.team.name).toEqual(sortedIds(side.roster));
        const claims = (await rawQuery("select gaming_member_id from competition_lifetime_roster_claims where competition_team_id = $1 and status = 'ACCEPTED' order by 1", [side.entryId])).map((r) => r.gaming_member_id);
        expect(claims, "the roster is the claims").toEqual(sortedIds(side.roster));
        expect(await rosterOf(fixture, side.entryId)).not.toContain(id(side.extra));
      }
      expect((await currentRosterTeams(fixture)).sort()).toEqual(sides.map((s) => s.entryId).sort());
    }
    expect(await currentRosterTeams(final())).toEqual([]);
  });

  it("rejects legacy scorekeeper appointment even for the organizer and an eligible outsider", async () => {
    await h.refused("appoint_competition_scorekeeper_atomically", {
      p_competition_fixture_id: sf1(), p_organizer_gaming_member_id: id(P.stranger), p_scorekeeper_gaming_member_id: id(P.scorekeeper),
    }, "COMPETITION_ACCESS_DENIED");
    await expect(appointScorekeeper(h.compRepo, sf1(), org(), id(P.scorekeeper))).rejects.toThrow("This match uses captain reports");
    expect((await fixtures(P.cid)).SEMIFINAL_1.scorekeeper_gaming_member_id).toBeNull();
  });

  it("refuses reports before a date and refuses short or foreign rosters without recording anything", async () => {
    const [a, b] = order;
    await expect(report(sf1(), a, 2, 1)).rejects.toThrow("CAPTAIN_DATE_REQUIRED");
    await assignDate(sf1(), org());
    await expect(report(sf1(), a, 2, 1, null, a.roster.slice(0, 3))).rejects.toThrow("CAPTAIN_REPORT_ROSTER_INVALID");
    await expect(report(sf1(), a, 2, 1, null, [...a.roster.slice(0, 3), b.roster[0]])).rejects.toThrow("CAPTAIN_REPORT_ROSTER_INVALID");
    expect(await reportsOf(sf1())).toEqual([]);
    expect(await resultRows(sf1())).toEqual({ ...NOTHING_YET, state: "ROSTER_DECLARED" });
  });

  it("records the first report once and keeps official evidence empty until the other captain reports", async () => {
    const [a] = order;
    expect(await report(sf1(), a, 2, 1)).toEqual({ status: "WAITING" });
    await expect(report(sf1(), a, 3, 1)).rejects.toThrow("CAPTAIN_REPORT_EXISTS");
    expect(await reportsOf(sf1())).toEqual([{ score_a: 2, score_b: 1, shootout_side: null }]);
    expect(await resultRows(sf1())).toEqual({ ...NOTHING_YET, state: "ROSTER_DECLARED" });
  });

  it("agreement closes the semifinal atomically and gives the winner's frozen roster to the final", async () => {
    const [a, b] = order;
    expect(await report(sf1(), b, 2, 1)).toEqual({ status: "CLOSED", winner: a.entryId });
    expect(await resultRows(sf1())).toEqual({ ...NOTHING_YET, evidence: 1, attestations: 10, records: 1, finalizations: 1, state: "FINALIZED" });
    expect(await rosterOf(final(), a.entryId)).toEqual(sortedIds(a.roster));
    expect(await currentRosterTeams(final())).toEqual([a.entryId]);
    expect(await stateOf(final())).toBe("SCHEDULED");
  });

  it("blocks direct official evidence inserts outside the captain close transaction", async () => {
    expect(await messageOf("insert into competition_fixture_evidence (competition_fixture_id, team_a_score, team_b_score, entered_by_gaming_member_id) values ($1,2,1,$2)",
      [sf2(), org()])).toMatch(/^CAPTAIN_MATCH_REQUIRES_REPORTS/);
    expect(await resultRows(sf2())).toEqual({ ...NOTHING_YET, state: "ROSTER_DECLARED" });
  });

  it("closes a tied semifinal only when the captains agree on the shootout winner", async () => {
    const [, , c, d] = order;
    await assignDate(sf2(), org());
    await expect(report(sf2(), c, 1, 1)).rejects.toThrow();
    expect(await reportsOf(sf2())).toEqual([]);
    expect(await report(sf2(), c, 1, 1, "B")).toEqual({ status: "WAITING" });
    expect(await report(sf2(), d, 1, 1, "B")).toEqual({ status: "CLOSED", winner: d.entryId });
    expect((await resultRows(sf2())).shootouts).toBe(1);
    expect(await rosterOf(final(), d.entryId)).toEqual(sortedIds(d.roster));
  });

  it("refuses the legacy correction path and preserves the closed result and bracket", async () => {
    const before = await resultRows(sf1());
    const bracket = await fixtures(P.cid);
    await expect(correctFixture(h.compRepo, sf1(), org(), "Attempted legacy correction", 1, 3, [], [], null)).rejects.toThrow("This match uses captain reports");
    expect(await resultRows(sf1())).toEqual(before);
    expect(await fixtures(P.cid)).toEqual(bracket);
  });

  it("the finalists report with their frozen rosters, close the final and name a champion once", async () => {
    const [a, , , d] = order;
    expect(await stateOf(final())).toBe("ROSTER_DECLARED");
    await assignDate(final(), org());
    expect(await report(final(), a, 3, 1)).toEqual({ status: "WAITING" });
    expect(await report(final(), d, 3, 1)).toEqual({ status: "CLOSED", winner: a.entryId });
    expect(await stateOf(final())).toBe("FINALIZED");
    expect((await rawQuery("select state from competitions where competition_id = $1", [P.cid]))[0].state).toBe("COMPLETE");
    const before = await resultRows(final());
    await expect(report(final(), d, 3, 1)).rejects.toThrow("CAPTAIN_MATCH_NOT_OPEN");
    expect(await resultRows(final())).toEqual(before);
    expect((await createLifetimeMatches(h.compRepo, P.cid, org())).alreadyCreated).toBe(true);
  });

  it("the tables hold the rules whatever writes them: an arranged match is never deleted or changed, its places move only to the semifinal's winner, and its facts stay within its own teams and frozen players", async () => {
    const [a, b] = [order[0], order[1]];
    const refusedWith = async (statement: string, params: unknown[], pattern: RegExp, before: string[] = []) => expect(await messageOf(statement, params, before), statement).toMatch(pattern);
    // The identity of an arranged match: never deleted, never re-pointed, never given a time, never moved to another draw or competition.
    await refusedWith("delete from competition_fixtures where competition_fixture_id = $1", [sf1()], /^LIFETIME_INVARIANT_VIOLATION/);
    await refusedWith("update competition_fixtures set fixture_role = 'SEMIFINAL_2' where competition_fixture_id = $1", [sf1()], /^LIFETIME_INVARIANT_VIOLATION/);
    await refusedWith("update competition_fixtures set team_a_source_fixture_id = $2 where competition_fixture_id = $1", [final(), sf2()], /^LIFETIME_INVARIANT_VIOLATION/);
    await refusedWith("update competition_fixtures set scheduled_at = now(), lifetime_competition_draw_id = null where competition_fixture_id = $1", [sf1()], /competition_fixtures_scheduled_or_arranged|LIFETIME_INVARIANT_VIOLATION/);
    // A semifinal's teams are the draw's and never change; a place in the final is only ever the current winner of the semifinal that feeds it.
    await refusedWith("update competition_fixtures set team_a_competition_team_id = $2 where competition_fixture_id = $1", [sf1(), order[3].entryId], /^LIFETIME_INVARIANT_VIOLATION/);
    await refusedWith("update competition_fixtures set team_a_competition_team_id = $2 where competition_fixture_id = $1", [final(), order[3].entryId], /^LIFETIME_INVARIANT_VIOLATION/);
    await refusedWith("update competition_fixtures set team_b_competition_team_id = $2 where competition_fixture_id = $1", [final(), order[2].entryId], /^LIFETIME_INVARIANT_VIOLATION/);
    // The rosters of an arranged match are never edited, and a goal, an assist or a shootout names only its own teams and frozen players.
    const revision = (await rawQuery("select competition_roster_revision_id from competition_roster_revisions where competition_fixture_id = $1 and competition_team_id = $2 and is_current", [sf1(), a.entryId]))[0].competition_roster_revision_id;
    await refusedWith("insert into competition_roster_revision_entries (competition_roster_revision_id, gaming_member_id) values ($1, $2)", [revision, id(a.extra)], /^ROSTER_MEMBER_NOT_APPROVED/);
    await refusedWith("delete from competition_roster_revision_entries where competition_roster_revision_id = $1", [revision], /^LIFETIME_INVARIANT_VIOLATION/);
    await refusedWith("update competition_roster_revision_entries set gaming_member_id = $2 where competition_roster_revision_id = $1", [revision, id(a.extra)], /^LIFETIME_INVARIANT_VIOLATION/);
    await refusedWith("insert into soccer_goal_events (competition_fixture_id, scorer_gaming_member_id, competition_team_id, entered_by_gaming_member_id) values ($1, $2, $3, $4)",
      [sf1(), id(a.extra), a.entryId, id(P.scorekeeper)], /^ROSTER_MEMBER_NOT_APPROVED/);
    await refusedWith("insert into soccer_goal_events (competition_fixture_id, scorer_gaming_member_id, competition_team_id, entered_by_gaming_member_id) values ($1, $2, $3, $4)",
      [sf1(), id(b.roster[0]), a.entryId, id(P.scorekeeper)], /^ROSTER_MEMBER_NOT_APPROVED/);
    await refusedWith("insert into soccer_goal_events (competition_fixture_id, scorer_gaming_member_id, competition_team_id, entered_by_gaming_member_id) values ($1, $2, $3, $4)",
      [sf1(), id(order[2].roster[0]), order[2].entryId, id(P.scorekeeper)], /^INVALID_GOAL_TEAM/);
    await rawQuery("select add_competition_captain_goal($1,$2,$3,$4)", [sf1(), id(a.team.captain), randomUUID(), id(a.roster[0])]);
    const goalId = (await rawQuery("select soccer_goal_event_id from soccer_goal_events where competition_fixture_id = $1 and is_current limit 1", [sf1()]))[0].soccer_goal_event_id;
    await refusedWith("insert into soccer_assist_events (competition_fixture_id, assisting_gaming_member_id, assisted_goal_event_id, entered_by_gaming_member_id) values ($1, $2, $3, $4)",
      [sf1(), id(a.extra), goalId, id(P.scorekeeper)], /^ROSTER_MEMBER_NOT_APPROVED/);
    await refusedWith("insert into soccer_penalty_shootouts (competition_fixture_id, winning_competition_team_id, entered_by_gaming_member_id) values ($1, $2, $3)",
      [sf1(), order[2].entryId, id(P.scorekeeper)], /^INVALID_SHOOTOUT_WINNER/);
    // No winner is recorded for a match unless it names both teams and is one of them (a void records none).
    await refusedWith("insert into competition_fixture_finalizations (competition_fixture_id, finalized_by_gaming_member_id, outcome_type, winning_competition_team_id) values ($1, $2, 'NORMAL', $3)",
      [sf1(), org(), order[2].entryId], /^LIFETIME_INVARIANT_VIOLATION/, ["select set_config('urbano.captain_result_close', 'on', true)"]);
    // The record of when and where a match was played is never rewritten, deleted or truncated, and nothing but the operation writes it.
    await refusedWith("update competition_lifetime_match_records set venue = 'Elsewhere' where competition_fixture_id = $1", [sf1()], /./);
    await refusedWith("delete from competition_lifetime_match_records where competition_fixture_id = $1", [sf1()], /./);
    await refusedWith("truncate competition_lifetime_match_records", [], /./);
    const insert = await h.service.from("competition_lifetime_match_records").insert({ competition_fixture_id: sf1() });
    expect(insert.error, "the service role may read this table and nothing more").toMatchObject({ code: "42501" });
    const update = await h.service.from("competition_lifetime_match_records").update({ venue: "Elsewhere" }).eq("competition_fixture_id", sf1());
    expect(update.error).toMatchObject({ code: "42501" });
    expect((await h.service.from("competition_lifetime_match_records").select("venue").eq("competition_fixture_id", sf1())).data).toEqual([{ venue: (await rawQuery("select venue_name from competition_planning_revisions where competition_id = $1 order by revision_number desc limit 1", [P.cid]))[0].venue_name }]);
    expect((await h.anon.from("competition_lifetime_match_records").select("venue")).error).toMatchObject({ code: "42501" });
  });
});

// =============================================================================================================================================
describe("[routes] the same journey through the real route handlers", () => {
  let P: Pilot;
  let order: Side[];
  let fx: Record<"SEMIFINAL_1" | "SEMIFINAL_2" | "FINAL", FixtureRow>;
  let tokens: { organizer: string; scorekeeper: string; captain: string; stranger: string };
  const org = () => id(P.competition.organizer);

  const call = async (handler: (request: Request, ctx: any) => Promise<Response>, url: string, ctx: unknown, token: string | null, body?: unknown, method: "GET" | "POST" = "POST") => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await handler(new Request(`http://localhost${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), ctx);
    return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json().catch(() => null) as any };
  };
  const open = (token: string | null, body?: unknown) => call(openMatchesRoute, `/api/gaming/competitions/${P.cid}/lifetime-matches`, { params: { competitionId: P.cid } }, token, body);
  const evidence = (fixtureId: string, token: string | null, body: unknown) => call(evidenceRoute, `/api/gaming/competitions/fixtures/${fixtureId}/evidence`, { params: { fixtureId } }, token, body);
  const finalize = (fixtureId: string, token: string | null) => call(finalizeRoute, `/api/gaming/competitions/fixtures/${fixtureId}/finalize`, { params: { fixtureId } }, token, {});
  const appoint = (fixtureId: string, token: string | null, scorekeeperGamingMemberId: string) =>
    call(scorekeeperRoute, `/api/gaming/competitions/fixtures/${fixtureId}/scorekeeper`, { params: { fixtureId } }, token, { scorekeeperGamingMemberId });
  const detail = (fixtureId: string, token: string | null) => call(adminDetailRoute, `/api/gaming/competitions/fixtures/${fixtureId}/admin-detail`, { params: { fixtureId } }, token, undefined, "GET");
  const view = (token: string | null) => call(viewRoute, `/api/gaming/competitions/${P.cid}`, { params: { competitionId: P.cid } }, token, undefined, "GET");

  beforeAll(async () => {
    P = await pilot("JB");
    order = await drawOrder(P);
    tokens = {
      organizer: await h.tokenFor(P.competition.organizer), scorekeeper: await h.tokenFor(P.scorekeeper),
      captain: await h.tokenFor(order[0].team.captain), stranger: await h.tokenFor(P.stranger),
    };
  }, 600_000);

  it("opening the matches: the active organizer gets 201 then 200; everyone else gets one uniform 404; an unauthenticated caller 401; naming anything is a 400", async () => {
    const uniform = { status: 404, cache: "no-store, max-age=0", body: { error: "Matches were not found for this competition." } };
    expect(await open(tokens.captain)).toEqual(uniform);
    expect(await open(tokens.stranger)).toEqual(uniform);
    expect(await open(tokens.scorekeeper)).toEqual(uniform);
    expect((await open(null)).status).toBe(401);
    for (const body of [{ teams: [randomUUID()] }, { pairing: "1v2" }, { scheduledAt: "2030-01-01T10:00:00Z" }, { winner: order[0].entryId }, { anything: 1 }]) {
      const answer = await open(tokens.organizer, body);
      expect([answer.status, answer.body.problems?.length]).toEqual([400, 1]);
    }
    expect((await rawQuery("select count(*)::int as n from competition_fixtures where competition_id = $1", [P.cid]))[0].n).toBe(0);

    const created = await open(tokens.organizer);
    expect([created.status, created.cache, created.body.alreadyCreated]).toEqual([201, "no-store, max-age=0", false]);
    expect(created.body.fixtures.map((f: { fixtureRole: string }) => f.fixtureRole).sort()).toEqual(["FINAL", "SEMIFINAL_1", "SEMIFINAL_2"]);
    const replay = await open(tokens.organizer);
    expect([replay.status, replay.body.alreadyCreated, replay.body.fixtures]).toEqual([200, true, created.body.fixtures]);
    const answered = JSON.stringify(created.body);
    for (const secret of [id(P.competition.organizer), id(P.scorekeeper), ...order.flatMap((s) => s.roster.map(id)), order[0].entryId]) expect(answered).not.toContain(secret);
    fx = await fixtures(P.cid);
  });

  const captain = (fixture: string, token: string | null, body: unknown) =>
    call(captainRoute, `/api/gaming/competitions/fixtures/${fixture}/captain-result`, { params: { fixtureId: fixture } }, token, body);
  const setDate = (fixture: string) => captain(fixture, tokens.organizer, {
    dateAction: "ASSIGN", matchDate, reason: null, requestId: null,
  });

  it("rejects the legacy appointment and evidence routes without storing a result", async () => {
    const fixture = fx.SEMIFINAL_1.competition_fixture_id;
    expect((await appoint(fixture, tokens.captain, id(P.scorekeeper))).status).toBe(403);
    expect((await appoint(fixture, tokens.organizer, id(P.scorekeeper))).status).toBe(409);
    expect((await evidence(fixture, tokens.scorekeeper, {
      teamAScore: 2, teamBScore: 1, goalEvents: [], assistEvents: [], participationAttestations: [],
      penaltyShootoutWinningTeamId: null, matchDetails: { playedOn: matchDate, playedAt: "12:00", venue: "Unused court" },
    })).status).toBe(403);
    expect(await resultRows(fixture)).toEqual({ ...NOTHING_YET, state: "ROSTER_DECLARED" });
  });

  it("shows the official calendar date without a kickoff time and protects organizer detail", async () => {
    const fixture = fx.SEMIFINAL_1.competition_fixture_id;
    expect((await setDate(fixture)).status).toBe(200);
    expect((await captain(fixture, tokens.captain, reportBody(order[0], 2, 1))).body).toEqual({ status: "WAITING" });
    expect((await captain(fixture, await h.tokenFor(order[1].team.captain), reportBody(order[1], 2, 1))).body)
      .toEqual({ status: "CLOSED", winner: order[0].entryId });
    const organizer = await detail(fixture, tokens.organizer);
    expect(organizer.status).toBe(200);
    expect(organizer.body.matchRecord).toMatchObject({ assignedDate: matchDate, playedLocal: null });
    expect(organizer.body.fixture.scheduledAt).toBeNull();
    for (const token of [tokens.scorekeeper, tokens.captain, tokens.stranger]) expect((await detail(fixture, token)).status).toBe(403);
    for (const token of [tokens.organizer, tokens.captain, tokens.stranger]) {
      const answer = await view(token);
      expect(answer.status).toBe(200);
      const entries = answer.body.view.fixtures;
      expect(entries.map((entry: any) => entry.fixture.scheduledAt)).toEqual([null, null, null]);
      expect(entries.find((entry: any) => entry.fixture.competitionFixtureId === fixture).matchRecord).toEqual(organizer.body.matchRecord);
    }
  });

  it("refuses legacy finalization, forfeit and void before both semifinal winners are known", async () => {
    const fixture = fx.SEMIFINAL_2.competition_fixture_id;
    expect((await finalize(fixture, null)).status).toBe(401);
    expect((await finalize(fixture, tokens.captain)).status).toBe(403);
    expect((await finalize(fixture, tokens.organizer)).status).toBe(409);
    for (const [route, action, body] of [
      [forfeitRoute, "forfeit", { forfeitingCompetitionTeamId: order[2].entryId, reason: "Legacy forfeit" }],
      [voidRoute, "void", { reason: "Legacy void" }],
    ] as const) {
      expect((await call(route, `/api/gaming/competitions/fixtures/${fixture}/${action}`,
        { params: { fixtureId: fixture } }, tokens.organizer, body)).status).toBe(409);
    }
    expect(await resultRows(fixture)).toEqual({ ...NOTHING_YET, state: "ROSTER_DECLARED" });
    expect(await stateOf(fx.FINAL.competition_fixture_id)).toBe("SCHEDULED");
    expect((await rawQuery("select state from competitions where competition_id = $1", [P.cid]))[0].state).toBe("TEAM_REGISTRATION_OPEN");
  });

  it("resolves the second semifinal from a disputed score and publishes the final winner through the captain routes", async () => {
    const sf = fx.SEMIFINAL_2.competition_fixture_id;
    const finalId = fx.FINAL.competition_fixture_id;
    const [a, , c, d] = order;
    const cToken = await h.tokenFor(c.team.captain);
    const dToken = await h.tokenFor(d.team.captain);
    expect((await setDate(sf)).status).toBe(200);
    expect((await captain(sf, cToken, reportBody(c, 2, 1))).body).toEqual({ status: "WAITING" });
    expect((await captain(sf, dToken, reportBody(d, 1, 2))).body).toEqual({ status: "DISPUTED" });
    expect((await captain(sf, tokens.organizer, { selectedReport: "B", reason: "Verified both reports" })).body)
      .toEqual({ status: "CLOSED", winner: d.entryId });
    expect((await setDate(finalId)).status).toBe(200);
    expect((await captain(finalId, tokens.captain, reportBody(a, 0, 0, "A"))).body).toEqual({ status: "WAITING" });
    expect((await captain(finalId, dToken, reportBody(d, 0, 0, "A"))).body).toEqual({ status: "CLOSED", winner: a.entryId });
    const seen = await view(tokens.stranger);
    expect(seen.body.view.competition.state).toBe("COMPLETE");
    const completed = seen.body.view.fixtures.find((entry: any) => entry.fixture.fixtureRole === "FINAL");
    expect(completed.finalization.winningCompetitionTeamId).toBe(a.entryId);
    expect(completed.matchRecord).toMatchObject({ assignedDate: matchDate, playedLocal: null });
  });
});

// =============================================================================================================================================
describe("[refusals] a pilot that is drawn and not opened", () => {
  let P: Pilot;
  let order: Side[];
  beforeAll(async () => {
    P = await pilot("JC");
    order = await drawOrder(P);
  }, 600_000);

  it("no fixture can be written by hand: not without the operation's mark, not with the wrong teams, not for a competition without the flow, not with or without a time (judged in rolled-back transactions)", async () => {
    const draw = (await rawQuery("select competition_draw_id from competition_draws where competition_id = $1", [P.cid]))[0].competition_draw_id as string;
    const insert = "insert into competition_fixtures (competition_id, fixture_role, team_a_competition_team_id, team_b_competition_team_id, state, lifetime_competition_draw_id) values ($1, $2, $3, $4, 'SCHEDULED', $5)";
    const marked = ["select set_config('urbano.lifetime_match_transition', 'create', true)"];
    // The way V1 published fixtures is closed to a lifetime competition (as it always was), and the way this gate opens is only through the operation's mark.
    expect(await messageOf("insert into competition_fixtures (competition_id, fixture_role, scheduled_at, team_a_competition_team_id, team_b_competition_team_id, state) values ($1, 'SEMIFINAL_1', now(), $2, $3, 'SCHEDULED')",
      [P.cid, order[0].entryId, order[1].entryId])).toMatch(/^COMPETITION_NOT_READY_TO_PUBLISH/);
    expect(await messageOf(insert, [P.cid, "SEMIFINAL_1", order[0].entryId, order[1].entryId, draw])).toMatch(/^COMPETITION_NOT_READY_TO_PUBLISH/);
    // Even with the mark, it must be exactly the match the draw gives.
    expect(await messageOf(insert, [P.cid, "SEMIFINAL_1", order[1].entryId, order[0].entryId, draw], marked)).toMatch(/^LIFETIME_INVARIANT_VIOLATION/);
    expect(await messageOf(insert, [P.cid, "SEMIFINAL_1", order[0].entryId, order[2].entryId, draw], marked)).toMatch(/^LIFETIME_INVARIANT_VIOLATION/);
    expect(await messageOf(insert, [P.cid, "SEMIFINAL_2", order[0].entryId, order[1].entryId, draw], marked)).toMatch(/^LIFETIME_INVARIANT_VIOLATION/);
    expect(await messageOf(insert, [P.cid, "FINAL", order[0].entryId, order[1].entryId, draw], marked)).toMatch(/^LIFETIME_INVARIANT_VIOLATION/);
    // A fixture is scheduled or arranged, never both and never neither.
    expect(await messageOf("insert into competition_fixtures (competition_id, fixture_role, scheduled_at, state, lifetime_competition_draw_id) values ($1, 'FINAL', now(), 'SCHEDULED', $2)", [P.cid, draw], marked)).toMatch(/competition_fixtures_scheduled_or_arranged|LIFETIME_INVARIANT_VIOLATION/);
    // Only a lifetime competition has arranged matches.
    const plain = await h.setUpCompetition("JV2", { lifetimeFlow: false });
    mine.push(plain.competitionId);
    expect(await messageOf(insert, [plain.competitionId, "SEMIFINAL_1", null, null, draw])).toMatch(/^LIFETIME_INVARIANT_VIOLATION/);
    expect(await messageOf("insert into competition_fixtures (competition_id, fixture_role, state) values ($1, 'SEMIFINAL_1', 'SCHEDULED')", [plain.competitionId])).toMatch(/competition_fixtures_scheduled_or_arranged/);
    expect((await rawQuery("select count(*)::int as n from competition_fixtures where competition_id = any($1)", [[P.cid, plain.competitionId]]))[0].n).toBe(0);
  });

  it("an organizer whose hosting access is revoked cannot open the matches (judged in a rolled-back revocation)", async () => {
    const message = await rawTransaction(async (db) => {
      const member = id(P.competition.organizer);
      const application = (await db.query(
        `insert into competition_host_applications (gaming_member_id, state, venue_name, city_area, playing_fields, venue_description, expected_window, expected_team_count,
           confirm_all_adults, confirm_independent_scorekeepers, confirm_pilot_exclusions, decided_by_gaming_member_id, decided_at)
         values ($1, 'APPROVED', 'Fictional venue', 'Fictional area', 2, 'A fictional venue that exists only inside a rolled-back test transaction.', 'a weekend', 4, true, true, true, $1, now())
         returning host_application_id`, [member])).rows[0].host_application_id;
      await db.query(
        `insert into competition_host_capabilities (host_application_id, gaming_member_id, state, competition_id, granted_by_gaming_member_id, consumed_at, revoked_at, revoked_by_gaming_member_id, revoke_reason)
         values ($1, $2, 'REVOKED', $3, $2, now(), now(), $2, 'Revoked inside a rolled-back test transaction.')`, [application, member, P.cid]);
      try {
        await db.query("select create_lifetime_matches_atomically($1, $2)", [P.cid, member]);
        return null;
      } catch (err) {
        return (err as Error).message;
      }
    });
    expect(message).toMatch(/^HOST_ACCESS_REVOKED/);
    expect((await rawQuery("select count(*)::int as n from competition_fixtures where competition_id = $1", [P.cid]))[0].n).toBe(0);
  });

  it("a match whose competition is not open for team entries is not made; a cancelled one is refused as cancelled, with the matches never existing (the route says 409)", async () => {
    auditedMembers.push(id(P.competition.organizer));
    // Wrong state, judged on a rolled-back owner change: the matches are made only while the competition is in the state the freeze and the draw leave it in.
    expect(await messageOf("select create_lifetime_matches_atomically($1, $2)", [P.cid, id(P.competition.organizer)],
      ["set local session_replication_role = replica", `update competitions set state = 'READY_TO_PUBLISH' where competition_id = '${P.cid}'`, "set local session_replication_role = origin"])).toMatch(/^LIFETIME_MATCHES_UNAVAILABLE/);
    await cancelCompetition(h.compRepo, P.cid, id(P.competition.organizer), "The matches contract test cancels it.");
    await h.refused("create_lifetime_matches_atomically", { p_competition_id: P.cid, p_organizer_gaming_member_id: id(P.competition.organizer) }, "COMPETITION_CANCELLED");
    const token = await h.tokenFor(P.competition.organizer);
    const answer = await openMatchesRoute(new Request(`http://localhost/api/gaming/competitions/${P.cid}/lifetime-matches`, { method: "POST", headers: { authorization: `Bearer ${token}` } }), { params: { competitionId: P.cid } });
    expect([answer.status, (await answer.json()).code]).toEqual([409, "CANCELLED"]);
    expect((await rawQuery("select count(*)::int as n from competition_fixtures where competition_id = $1", [P.cid]))[0].n).toBe(0);
  });
});

it("runs configured knockouts and leagues through real registration, draw, reports and completion", async () => {
  const api = await import("../app/api/gaming/competitions/[competitionId]/rounds/route");
  const teams: BuiltTeam[] = [];
  const tokens = new Map<string,string>();
  const structures = [
    ...([8,16] as const).map(teamCount => ({kind:"KNOCKOUT",teamCount} as const)),
    ...([5,6,7,8,9,10] as const).map(teamCount => ({kind:"LEAGUE",teamCount} as const)),
  ];
  const scenarios = [
    ...structures.map(structure => ({structure, format:SOCCER_FORMAT_KEYS[0]})),
    ...SOCCER_FORMAT_KEYS.slice(1).flatMap(format => [
      {format, structure:{kind:"KNOCKOUT",teamCount:4} as const},
      {format, structure:{kind:"LEAGUE",teamCount:5} as const},
    ]),
  ];
  for (const {structure,format} of scenarios) {
    const {teamCount} = structure;
    const rules = getSoccerFormatRule(format);
    const c = await h.setUpCompetition("Rounds"+teamCount,{structure,format});
    const cid = c.competitionId;
    const sides = new Map<string,BuiltTeam>();
    while (teams.length < teamCount) teams.push(await h.buildTeam("Rounds"+teams.length,8));
    for (const team of teams.slice(0,teamCount)) {
      const {entryId} = await h.enterTeam(c,team);
      await h.rosterUp(entryId,team.captain,c,team.everyone.slice(0,rules.roster.defaultMinimum));
      await h.approveEntries(c,entryId);
      sides.set(entryId,team);
    }
    if (teamCount === 5) {
      const extra = await h.enterTeam(c,teams[5]);
      await expect(h.approveEntries(c,extra.entryId)).rejects.toThrow(/LIFETIME_SIZE_REQUIRED/);
      await h.one("withdraw_lifetime_competition_entry_atomically",{p_competition_team_id:extra.entryId,p_actor_gaming_member_id:id(teams[5].captain)});
    }
    await h.passDeadline(cid);
    await h.one("freeze_lifetime_competition_entries_atomically",{p_competition_id:cid,p_organizer_gaming_member_id:id(c.organizer)});
    const call = async (actor:Person, match:string, body?:unknown, expected = 200) => {
      if (!tokens.has(id(actor))) tokens.set(id(actor), await h.tokenFor(actor));
      const req = new Request("http://localhost/rounds"+(match ? "?match="+match : ""),{
        method:body ? "POST":"GET",headers:{authorization:"Bearer "+tokens.get(id(actor)),"content-type":"application/json"},
        body:body ? JSON.stringify(body):undefined,
      });
      const response = await (body ? api.POST : api.GET)(req,{params:{competitionId:cid}});
      const result = await response.json();
      expect(response.status,JSON.stringify(result).slice(0,200)).toBe(expected);
      return result;
    };
    const host = c.organizer;
    await call(teams[0].captain,"",{draw:true},409);
    await call(host,"",{draw:true});
    await call(host,"",{draw:true},409);
    let view = await call(host,"");
    const league = structure.kind === "LEAGUE";
    const total = league ? teamCount*(teamCount-1)/2 : teamCount-1;
    expect(view.matches).toHaveLength(total);
    for (let i=0;i<total;i++) {
      const m = view.matches[i];
      const a = sides.get(m.A)!;
      const b = sides.get(m.B)!;
      expect(a && b).toBeTruthy();
      await call(host,m.id,{dateAction:"ASSIGN",matchDate:"2026-12-01",reason:null,requestId:null});
      const report = (t:BuiltTeam) => ({teamAScore:1,teamBScore:league ? 1:0,shootoutWinner:null,participantIds:t.everyone.slice(0,rules.minimumActualParticipantsForNormalResult).map(id)});
      if (!i) {
        await call(a.captain,m.id,report(b),409);
        expect((await call(a.captain,m.id)).roster).toHaveLength(rules.roster.defaultMinimum);
        const insufficient = report(a);
        insufficient.participantIds.pop();
        await call(a.captain,m.id,insufficient,409);
        expect((await call(host,m.id)).roster).toBeUndefined();
      }
      expect((await call(a.captain,m.id,report(a))).status).toBe("WAITING");
      if (!i) {
        await call(a.captain,m.id,report(a),409);
        expect((await call(b.captain,m.id,{...report(b),teamAScore:3})).status).toBe("DISPUTED");
        await call(host,m.id,{selectedReport:"A",reason:"Both teams confirmed"});
      } else expect((await call(b.captain,m.id,report(b))).status).toBe("CLOSED");
      if (!league || i === total-1) view = await call(host,"");
    }
    expect(view.complete).toBe(true);
    expect(sides.has(view.champion)).toBe(true);
    if (league) {
      expect(view.table).toHaveLength(teamCount);
      for (const row of view.table) expect(row).toMatchObject({played:teamCount-1,points:teamCount-1,byLot:true});
    } else expect(view.champion).toBe(view.matches[0].A);
    expect((await h.compRepo.getCompetitionById(cid))?.state).toBe("COMPLETE");
    expect((await call(teams[0].captain,"")).champion).toBe(view.champion);
  }
}, 480000);
