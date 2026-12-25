import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { loadEnv } from "vite";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SupabaseCompetitionsRepository } from "../lib/gaming/competitions/db/supabaseCompetitionsRepository";
import { SupabaseGamingRepository } from "../lib/gaming/db/supabaseGamingRepository";
import { createCompetition } from "../lib/gaming/competitions/createCompetition";
import { addCompetitionTeam } from "../lib/gaming/competitions/addCompetitionTeam";
import { openTeamRegistration } from "../lib/gaming/competitions/openTeamRegistration";
import { proposeCompetitionTeam } from "../lib/gaming/competitions/proposeCompetitionTeam";
import { decideCompetitionTeam } from "../lib/gaming/competitions/decideCompetitionTeam";
import { closeTeamRegistration } from "../lib/gaming/competitions/closeTeamRegistration";
import { publishCompetition } from "../lib/gaming/competitions/publishCompetition";
import { registerForCompetition } from "../lib/gaming/competitions/registerForCompetition";
import { requestJoinTeam } from "../lib/gaming/competitions/requestJoinTeam";
import { decideJoinRequest } from "../lib/gaming/competitions/decideJoinRequest";
import { organizerReviewJoinRequest } from "../lib/gaming/competitions/organizerReviewJoinRequest";
import { declareRoster } from "../lib/gaming/competitions/declareRoster";
import { checkIn } from "../lib/gaming/competitions/checkIn";
import { appointScorekeeper } from "../lib/gaming/competitions/appointScorekeeper";
import { submitFixtureEvidence } from "../lib/gaming/competitions/submitFixtureEvidence";
import { raiseDispute } from "../lib/gaming/competitions/raiseDispute";
import { correctFixture } from "../lib/gaming/competitions/correctFixture";
import { finalizeFixture } from "../lib/gaming/competitions/finalizeFixture";
import { forfeitFixture } from "../lib/gaming/competitions/forfeitFixture";
import { voidFixture } from "../lib/gaming/competitions/voidFixture";
import { resolveCompetitionByPublicCode } from "../lib/gaming/competitions/resolveCompetitionByPublicCode";
import { resolveCompetitionTeamByPublicCode } from "../lib/gaming/competitions/resolveCompetitionTeamByPublicCode";
import { cancelCompetition } from "../lib/gaming/competitions/cancelCompetition";
import {
  ScorekeeperConflictOfInterestError,
  OperationalAuthorityRequiredError,
  RegulationScoreEventMismatchError,
  EvidenceParticipantNotAttestedError,
  MinimumParticipationNotMetError,
  EmptyRosterError,
  DuplicateRosterEntryError,
  RosterMemberNotApprovedError,
  UnsupportedTargetFactTypeError,
  TargetFactNotFoundError,
  TargetFactFixtureMismatchError,
  TargetFactNotCurrentError,
  DisputeNotAuthorizedError,
  CompetitionAccessDeniedError,
  ReasonRequiredError,
  CompetitionNotDraftError,
  CompetitionNotPublishedError,
  CompetitionNotReadyToPublishError,
  CompetitionRegistrationRequiredError,
  TeamRegistrationNotOpenError,
  TeamRegistrationCapacityNotReachedError,
  TeamCapacityReachedError,
  TeamDecisionAlreadyMadeError,
  TeamNotAcceptedError,
  DuplicateTeamNameError,
  AlreadyCaptainOrMemberError,
  AlreadyTeamMemberError,
  CompetitionNotFoundError,
  CompetitionTeamNotFoundError,
  CompetitionNotCancellableError,
  CompetitionCancelledError,
} from "../lib/gaming/competitions/types";
import type { GoalEventInput, AssistEventInput, ParticipationAttestationInput } from "../lib/gaming/competitions/types";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { uniqueName } from "./helpers/uniqueName";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseAnonKey = env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseServiceRoleKey || !supabaseAnonKey) {
  throw new Error("SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required for contract tests.");
}

const repo = new SupabaseCompetitionsRepository(supabaseUrl, supabaseServiceRoleKey);
const gamingRepo = new SupabaseGamingRepository(supabaseUrl, supabaseServiceRoleKey);
const cleanupClient = createClient(supabaseUrl, supabaseServiceRoleKey);
const anonClient = createClient(supabaseUrl, supabaseAnonKey);

const createdAuthUserIds: string[] = [];
const createdGamingMemberIds: string[] = [];
const createdCompetitionIds: string[] = [];

async function createRealGamingMember(displayName: string): Promise<{ authUserId: string; gamingMemberId: string }> {
  const email = `competitions-contract-${randomUUID()}@example.com`;
  const { data, error } = await cleanupClient.auth.admin.createUser({ email, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("Failed to create test auth user.");
  createdAuthUserIds.push(data.user.id);
  const member = await gamingRepo.createGamingMember(data.user.id, uniqueName(displayName));
  createdGamingMemberIds.push(member.gamingMemberId);
  return { authUserId: data.user.id, gamingMemberId: member.gamingMemberId };
}

async function grantOperationalAuthority(gamingMemberId: string): Promise<void> {
  const { error } = await cleanupClient.from("authority_grants").insert({ gaming_member_id: gamingMemberId, authority_class: "OPERATIONAL" });
  if (error) throw error;
}

async function cleanupCompetitions(competitionIds: string[]): Promise<void> {
  if (competitionIds.length === 0) return;
  const { data: fixtures } = await cleanupClient.from("competition_fixtures").select("competition_fixture_id").in("competition_id", competitionIds);
  const fixtureIds = (fixtures ?? []).map((f) => f.competition_fixture_id);

  if (fixtureIds.length > 0) {
    const { data: revisions } = await cleanupClient.from("competition_roster_revisions").select("competition_roster_revision_id").in("competition_fixture_id", fixtureIds);
    const revisionIds = (revisions ?? []).map((r) => r.competition_roster_revision_id);
    if (revisionIds.length > 0) {
      await cleanupClient.from("competition_roster_revision_entries").delete().in("competition_roster_revision_id", revisionIds);
    }
    await cleanupClient.from("competition_roster_revisions").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("soccer_assist_events").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("soccer_goal_events").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("soccer_penalty_shootouts").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("competition_fixture_evidence").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("competition_participation_attestations").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("competition_checkins").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("competition_disputes").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("competition_fixture_corrections").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("competition_member_participation_records").delete().in("competition_fixture_id", fixtureIds);
    await cleanupClient.from("competition_fixture_finalizations").delete().in("competition_fixture_id", fixtureIds);
  }

  await cleanupClient.from("competition_fixtures").delete().in("competition_id", competitionIds);
  await cleanupClient.from("competition_team_memberships").delete().in("competition_id", competitionIds);
  await cleanupClient.from("competition_join_requests").delete().in("competition_id", competitionIds);
  await cleanupClient.from("competition_registrations").delete().in("competition_id", competitionIds);
  await cleanupClient.from("competition_teams").delete().in("competition_id", competitionIds);
  await cleanupClient.from("competitions").delete().in("competition_id", competitionIds);
}

/**
 * UG-CR-GATE-SSS-007. A competition now carries APPEND-ONLY evidence (its Organizer Planning revisions and, once frozen, its freeze): no browser or server
 * role may delete a row of it, by design. The database owner removes it here with row triggers off, one statement at a time (so one that cannot run never
 * stops the rest), before the strict cleanup below deletes the competitions themselves. Only rows of competitions this file created are touched.
 */
async function purgeAppendOnlyEvidence(competitionIds: string[]): Promise<void> {
  if (competitionIds.length === 0) return;
  const db = new Client({ connectionString: supabaseDbUrl, statement_timeout: 60000 });
  try {
    await db.connect();
    await db.query("set session_replication_role = replica");
    const revs = "(select planning_revision_id from competition_planning_revisions where competition_id = any($1))";
    for (const statement of [
      "delete from competition_lifetime_flow_events where competition_id = any($1)",
      "delete from competition_lifetime_flows where competition_id = any($1)",
      "delete from competition_registration_freeze_members where competition_id = any($1)",
      "delete from competition_registration_freeze_teams where competition_id = any($1)",
      "delete from competition_registration_freezes where competition_id = any($1)",
      `delete from competition_planning_windows where planning_revision_id in ${revs}`,
      `delete from competition_planning_dates where planning_revision_id in ${revs}`,
      `delete from competition_planning_pitch_formats where planning_pitch_id in (select planning_pitch_id from competition_planning_pitches where planning_revision_id in ${revs})`,
      `delete from competition_planning_pitches where planning_revision_id in ${revs}`,
      "delete from competition_planning_revisions where competition_id = any($1)",
    ]) await db.query(statement, [competitionIds]).catch(() => undefined);
  } catch {
    /* the strict proof below reports anything that remains */
  } finally {
    await db.end().catch(() => undefined);
  }
}

// UG-CR-GATE-090 — teardown. Two defects, one fix.
//  1. The known "Hook timed out in 10000ms": this hook deletes every synthetic auth user the file created (about 550), one request at a
//     time, and that takes about as long as vitest's 10 s default hook timeout, so it tips over whenever local Auth is a little slow.
//     No assertion was ever affected; the file failed at teardown. The fix is a clearly bounded timeout sized for the work. Deletes
//     stay sequential: no extra concurrency against local Auth.
//  2. Hidden failures the old hook swallowed (supabase-js returns errors instead of throwing). Deleting the authority grants used one
//     `.in()` over every member id, which exceeds the gateway's URL limit ("URI too long"), so no grant was ever deleted and every
//     auth user that held one (the organizers, about 93 of 549) could not be deleted either. Ids are now sent in small bounded chunks.
//     Separately, the cancellation test writes CANCEL_INCOMPLETE_COMPETITION audit events, which pin their actor (a foreign key
//     without cascade); this file now deletes its own synthetic audit rows by actor, as its sibling contract files already do.
// Failures are collected and thrown, never swallowed, and completion is PROVEN: afterwards nothing this file created may remain.
const CLEANUP_HOOK_TIMEOUT_MS = 180_000;
const CLEANUP_ID_CHUNK = 50;

function inChunks<T>(items: T[], size = CLEANUP_ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

afterAll(async () => {
  const problems: string[] = [];
  await purgeAppendOnlyEvidence(createdCompetitionIds);
  await cleanupCompetitions(createdCompetitionIds);
  for (const ids of inChunks(createdGamingMemberIds)) {
    const { error } = await cleanupClient.from("authority_grants").delete().in("gaming_member_id", ids);
    if (error) problems.push(`authority_grants delete failed: ${error.message}`);
  }
  for (const ids of inChunks(createdGamingMemberIds)) {
    const { error } = await cleanupClient.from("admin_audit_events").delete().in("actor_id", ids);
    if (error) problems.push(`admin_audit_events delete failed: ${error.message}`);
  }
  for (const authUserId of createdAuthUserIds) {
    const { error } = await cleanupClient.auth.admin.deleteUser(authUserId);
    if (error) problems.push(`auth user delete failed (${error.code ?? error.status ?? "no code"}): ${error.message || "no message"}`);
  }

  // Proof of completion: nothing this file created remains.
  let remainingCompetitions = 0;
  for (const ids of inChunks(createdCompetitionIds)) {
    const { data, error } = await cleanupClient.from("competitions").select("competition_id").in("competition_id", ids);
    if (error) problems.push(`competition verification failed: ${error.message}`);
    else remainingCompetitions += (data ?? []).length;
  }
  if (remainingCompetitions > 0) problems.push(`${remainingCompetitions} competition(s) created by this file remain`);
  let remainingMembers = 0;
  for (const ids of inChunks(createdGamingMemberIds)) {
    const { data, error } = await cleanupClient.from("gaming_members").select("gaming_member_id").in("gaming_member_id", ids);
    if (error) problems.push(`gaming member verification failed: ${error.message}`);
    else remainingMembers += (data ?? []).length;
  }
  if (remainingMembers > 0) problems.push(`${remainingMembers} gaming member(s) created by this file remain`);
  let remainingGrants = 0;
  for (const ids of inChunks(createdGamingMemberIds)) {
    const { data, error } = await cleanupClient.from("authority_grants").select("gaming_member_id").in("gaming_member_id", ids);
    if (error) problems.push(`authority grant verification failed: ${error.message}`);
    else remainingGrants += (data ?? []).length;
  }
  if (remainingGrants > 0) problems.push(`${remainingGrants} authority grant(s) for members created by this file remain`);
  let remainingAuditEvents = 0;
  for (const ids of inChunks(createdGamingMemberIds)) {
    const { data, error } = await cleanupClient.from("admin_audit_events").select("admin_audit_event_id").in("actor_id", ids);
    if (error) problems.push(`audit event verification failed: ${error.message}`);
    else remainingAuditEvents += (data ?? []).length;
  }
  if (remainingAuditEvents > 0) problems.push(`${remainingAuditEvents} audit event(s) by members created by this file remain`);
  if (createdAuthUserIds.length > 0) {
    const created = new Set(createdAuthUserIds);
    let remaining = 0;
    for (let page = 1; ; page++) {
      const { data, error } = await cleanupClient.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) { problems.push(`auth user verification failed: ${error.message}`); break; }
      remaining += data.users.filter((user) => created.has(user.id)).length;
      if (data.users.length < 1000) break;
    }
    if (remaining > 0) problems.push(`${remaining} auth user(s) created by this file remain`);
  }

  if (problems.length > 0) {
    const distinct = Array.from(new Set(problems));
    throw new Error(`Contract cleanup incomplete (${problems.length} problem(s) for ${createdAuthUserIds.length} auth users): ${distinct.slice(0, 3).join("; ")}`);
  }
}, CLEANUP_HOOK_TIMEOUT_MS);

// ---------------------------------------------------------------------------------------------------------------------------------------------
// UG-CR-GATE-SSS-007 fixtures. Opening team registration now needs a usable plan (a saved Organizer Planning revision whose deadline is still ahead), and the
// freeze (CLOSE_TEAM_REGISTRATION) needs that deadline to have passed and every roster to be within the plan's bounds. These helpers give a competition a REAL
// plan through the real save operation and — only when a test needs "the deadline has passed" — record a LATER revision as the database owner (a service-side
// fixture: the save operation itself needs a DRAFT) whose deadline is the first whole second after the competition's newest registration-related row, so every
// row already written is stamped before it. Nothing here waits for a real deadline.
// ---------------------------------------------------------------------------------------------------------------------------------------------
const FIXTURE_DAY = 24 * 3600_000;
const COSTA_RICA_OFFSET_MS = -6 * 3600_000; // America/Costa_Rica has no daylight saving: always UTC-06:00

async function saveFixturePlan(competitionId: string, organizerId: string, deadlineInMs = 30 * FIXTURE_DAY) {
  const { parsePlanningPlan } = await import("../lib/gaming/competitions/planning");
  const deadlineMs = Date.now() + deadlineInMs;
  const local = (ms: number) => new Date(ms + COSTA_RICA_OFFSET_MS).toISOString();
  const plan = parsePlanningPlan({
    venue: { name: "Cancha Contract", locationDescription: "Calle 5, San Jose, behind the central market", timeZone: "America/Costa_Rica", simultaneousMatchCapacity: 1, restrictionNotes: "" },
    pitches: [{ label: "A", usable: true, supportedFormats: ["SOCCER_5V5"], restrictionNotes: "" }],
    dates: [{ date: local(deadlineMs + 3 * FIXTURE_DAY).slice(0, 10), windows: [{ start: "09:00", end: "13:00" }] }],
    roster: { minimum: 5, maximum: 8 },
    registrationDeadline: { local: local(deadlineMs).slice(0, 16), timeZone: "America/Costa_Rica" },
    rules: { version: "draft-1", snapshot: "Draft registration rules, version one." },
  }, "SOCCER_5V5");
  return repo.savePlanningRevision(competitionId, organizerId, randomUUID(), plan);
}

async function passDeadlineFixture(competitionId: string): Promise<void> {
  const db = new Client({ connectionString: supabaseDbUrl, statement_timeout: 30000 });
  await db.connect();
  try {
    const latest = (await db.query(
      `select greatest(
         coalesce((select max(registered_at) from competition_registrations where competition_id = $1), 'epoch'),
         coalesce((select max(created_at) from competition_teams where competition_id = $1), 'epoch'),
         coalesce((select max(created_at) from competition_join_requests where competition_id = $1), 'epoch'),
         coalesce((select max(approved_at) from competition_team_memberships where competition_id = $1), 'epoch'),
         coalesce((select max(created_at) from competition_planning_revisions where competition_id = $1), 'epoch')) as latest`, [competitionId])).rows[0].latest as Date;
    const deadline = new Date((Math.floor(latest.getTime() / 1000) + 1) * 1000);
    const wait = deadline.getTime() - Date.now() + 60;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    await db.query("begin");
    const cur = (await db.query("select * from competition_planning_revisions where competition_id = $1 order by revision_number desc limit 1", [competitionId])).rows[0];
    const next = (await db.query(
      `insert into competition_planning_revisions (competition_id, format_key, revision_number, supersedes_revision_id, authored_by_gaming_member_id, intent_id, payload_digest,
         venue_name, venue_location_description, venue_time_zone, simultaneous_match_capacity, venue_restriction_notes, roster_minimum, roster_maximum,
         registration_deadline_local, registration_deadline_time_zone, registration_deadline_utc_offset_minutes, registration_deadline_utc, rules_version, rules_snapshot, rules_snapshot_digest)
       values ($1,$2,$3,$4,$5,gen_random_uuid(),$6,$7,$8,$9,$10,$11,$12,$13, ($14::timestamptz at time zone $15), $15, $16, $14::timestamptz, $17,$18,$19) returning planning_revision_id`,
      [competitionId, cur.format_key, cur.revision_number + 1, cur.planning_revision_id, cur.authored_by_gaming_member_id, cur.payload_digest, cur.venue_name, cur.venue_location_description,
        cur.venue_time_zone, cur.simultaneous_match_capacity, cur.venue_restriction_notes, cur.roster_minimum, cur.roster_maximum, deadline.toISOString(), cur.registration_deadline_time_zone,
        cur.registration_deadline_utc_offset_minutes, cur.rules_version, cur.rules_snapshot, cur.rules_snapshot_digest])).rows[0].planning_revision_id;
    await db.query("insert into competition_planning_pitches (planning_revision_id, position, label, is_usable, restriction_notes) select $2::uuid, position, label, is_usable, restriction_notes from competition_planning_pitches where planning_revision_id = $1::uuid", [cur.planning_revision_id, next]);
    await db.query(
      `insert into competition_planning_pitch_formats (planning_pitch_id, format_key)
       select np.planning_pitch_id, f.format_key from competition_planning_pitches op join competition_planning_pitch_formats f on f.planning_pitch_id = op.planning_pitch_id
         join competition_planning_pitches np on np.planning_revision_id = $2::uuid and np.position = op.position where op.planning_revision_id = $1::uuid`, [cur.planning_revision_id, next]);
    await db.query("insert into competition_planning_dates (planning_revision_id, plan_date, position) select $2::uuid, plan_date, position from competition_planning_dates where planning_revision_id = $1::uuid", [cur.planning_revision_id, next]);
    await db.query("insert into competition_planning_windows (planning_revision_id, plan_date, window_index, start_time, end_time) select $2::uuid, plan_date, window_index, start_time, end_time from competition_planning_windows where planning_revision_id = $1::uuid", [cur.planning_revision_id, next]);
    await db.query("commit");
  } finally {
    await db.end().catch(() => undefined);
  }
}

// Shared people: a member belongs to one team per competition, so the same twenty people fill the rosters of every four-team competition this file builds.
const TEAM_ROSTER_SIZE = 5; // the five-a-side roster minimum the fixture plan configures
const ROSTER_POOL: Array<{ authUserId: string; gamingMemberId: string }> = [];
async function ensureRosterPool(): Promise<void> {
  while (ROSTER_POOL.length < 4 * TEAM_ROSTER_SIZE) {
    const base = ROSTER_POOL.length;
    ROSTER_POOL.push(...(await Promise.all(Array.from({ length: 5 }, (_, i) => createRealGamingMember(`Pool Player ${base + i}`)))));
  }
}
/** team id -> the members approved on it BEFORE the freeze, i.e. the roster the freeze recorded (rosters can no longer be built afterwards). */
const frozenRosterByTeam = new Map<string, string[]>();
const nextRosterIndex = new Map<string, number>();

/**
 * UG-CR-GATE-SSS-025: the manual publication serves ONLY competitions outside the schedule journey - the database refuses it for every competition that has a registration freeze, a
 * draw or a schedule proposal (competitionSchedulePublicationSupabase.contract.test.ts pins that). This suite exercises what comes AFTER a manual publication (fixtures, rosters, evidence, finalization, corrections, forfeits, voids, disputes, cancellation).
 * So this set-up reaches READY_TO_PUBLISH the way a competition from before the registration freeze existed did: the rosters are built, the deadline has passed and the state is
 * READY_TO_PUBLISH, with no freeze. A service-side fixture; the schedule journey itself is proved in competitionSchedulePublicationSupabase.contract.test.ts.
 */
async function reachReadyToPublishWithoutFreeze(competitionId: string): Promise<void> {
  const { data, error } = await cleanupClient.from("competitions").update({ state: "READY_TO_PUBLISH" }).eq("competition_id", competitionId).eq("state", "TEAM_REGISTRATION_OPEN").select("competition_id");
  if (error || data?.length !== 1) throw error ?? new Error("The competition could not be put in READY_TO_PUBLISH for the legacy-shaped set-up.");
}


/**
 * A competition with four organizer-created teams whose rosters were built through the real operations (register, ask to join, the captain approves), the
 * deadline passed (fixture) and the registration frozen: READY_TO_PUBLISH. `alsoRegister` registers further members before the deadline.
 */
async function setUpCompetitionWith4Teams(options: { alsoRegister?: string[] } = {}) {
  await ensureRosterPool();
  const organizer = await createRealGamingMember("Organizer");
  await grantOperationalAuthority(organizer.gamingMemberId);
  const competition = await createCompetition(repo, organizer.gamingMemberId, `Contract Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
  createdCompetitionIds.push(competition.competitionId);

  const captains = await Promise.all([
    createRealGamingMember("Captain A"),
    createRealGamingMember("Captain B"),
    createRealGamingMember("Captain C"),
    createRealGamingMember("Captain D"),
  ]);
  const teams = [];
  for (let i = 0; i < 4; i++) {
    const team = await addCompetitionTeam(repo, competition.competitionId, organizer.gamingMemberId, `Team ${String.fromCharCode(65 + i)}`, captains[i].gamingMemberId);
    teams.push({ competitionTeamId: team.competitionTeamId, captainId: captains[i].gamingMemberId });
  }
  // UG-CR-RPT-041/042 §3/§4 (Founder decision 1 — one unified lifecycle): PUBLISH_COMPETITION requires READY_TO_PUBLISH, reached only via
  // OPEN_TEAM_REGISTRATION -> CLOSE_TEAM_REGISTRATION. UG-CR-GATE-SSS-007: opening needs a plan, and closing is the FREEZE — the deadline has passed, exactly
  // four accepted teams, nothing pending and every roster within the plan's bounds (so the rosters are built first, and cannot be built afterwards).
  await saveFixturePlan(competition.competitionId, organizer.gamingMemberId);
  await openTeamRegistration(repo, competition.competitionId, organizer.gamingMemberId);
  await Promise.all(teams.map(async (team, t) => {
    const members: string[] = [];
    for (let k = 0; k < TEAM_ROSTER_SIZE; k++) {
      const person = ROSTER_POOL[t * TEAM_ROSTER_SIZE + k];
      await registerForCompetition(repo, competition.competitionId, person.gamingMemberId, true);
      const request = await requestJoinTeam(repo, competition.competitionId, team.competitionTeamId, person.gamingMemberId);
      await decideJoinRequest(repo, request.competitionJoinRequestId, team.captainId, "APPROVE", false);
      members.push(person.gamingMemberId);
    }
    frozenRosterByTeam.set(team.competitionTeamId, members);
    nextRosterIndex.set(team.competitionTeamId, 0);
  }));
  for (const gamingMemberId of options.alsoRegister ?? []) await registerForCompetition(repo, competition.competitionId, gamingMemberId, true);
  await passDeadlineFixture(competition.competitionId);
  await reachReadyToPublishWithoutFreeze(competition.competitionId); // SSS-025: the manual publication below serves a legacy-shaped competition (see the helper)
  return { organizerId: organizer.gamingMemberId, competitionId: competition.competitionId, teams };
}

function futureIso(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

/** A competition with a saved plan and team registration already open, no teams yet — the entry point for the Branded Team Registration and Invitation Journey's own contract tests (UG-CR-RPT-041/042). */
async function setUpCompetitionForTeamRegistration() {
  const organizer = await createRealGamingMember("Organizer");
  await grantOperationalAuthority(organizer.gamingMemberId);
  const competition = await createCompetition(repo, organizer.gamingMemberId, `Registration Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
  createdCompetitionIds.push(competition.competitionId);
  await saveFixturePlan(competition.competitionId, organizer.gamingMemberId);
  await openTeamRegistration(repo, competition.competitionId, organizer.gamingMemberId);
  return { organizerId: organizer.gamingMemberId, competitionId: competition.competitionId };
}

/** A registered member, ready to propose or request-join a team. */
async function registeredMember(competitionId: string, displayName: string) {
  const member = await createRealGamingMember(displayName);
  await registerForCompetition(repo, competitionId, member.gamingMemberId, true);
  return member;
}

async function publishDefault(competitionId: string, organizerId: string, teams: Array<{ competitionTeamId: string }>) {
  return publishCompetition(
    repo, competitionId, organizerId,
    teams[0].competitionTeamId, teams[1].competitionTeamId, teams[2].competitionTeamId, teams[3].competitionTeamId,
    futureIso(3600_000), futureIso(7200_000), futureIso(10800_000)
  );
}

/**
 * The next member of the given team's FROZEN roster. Joining is a pre-freeze operation (once registration is frozen nobody can register, ask to join or be
 * approved), so a test that needs "a member approved on this team" after the competition is published takes one of the members the freeze recorded.
 */
async function joinTeamAsApprovedMember(_competitionId: string, teamId: string, _captainId: string, _displayName: string): Promise<string> {
  const roster = frozenRosterByTeam.get(teamId);
  const index = nextRosterIndex.get(teamId) ?? 0;
  if (!roster || index >= roster.length) throw new Error("This team's frozen roster has no further member.");
  nextRosterIndex.set(teamId, index + 1);
  return roster[index];
}

/** The five members the freeze recorded for the given team (the same five on every call: a team's roster is fixed once registration is frozen). */
async function buildApprovedRosterOfFive(_competitionId: string, teamId: string, _captainId: string, _label: string): Promise<string[]> {
  const roster = frozenRosterByTeam.get(teamId);
  if (!roster || roster.length < TEAM_ROSTER_SIZE) throw new Error("This team has no frozen roster of five.");
  return roster.slice(0, TEAM_ROSTER_SIZE);
}

describe("SupabaseCompetitionsRepository contract", () => {
  it(
    "full Soccer Slice 001 happy path against real local Postgres: create, publish, register, join, roster, check-in, evidence, finalize, persistent record, FINAL slot population, idempotent retry, RLS denial",
    async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      expect(published.state).toBe("PUBLISHED");

      const sf1TeamAMembers = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "SF1-A");
      const sf1TeamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "SF1-B");

      const rosterA = await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, sf1TeamAMembers);
      expect(rosterA.fixtureState).toBe("SCHEDULED");
      const rosterB = await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, sf1TeamBMembers);
      expect(rosterB.fixtureState).toBe("ROSTER_DECLARED");

      for (const memberId of [...sf1TeamAMembers, ...sf1TeamBMembers]) {
        const result = await checkIn(repo, published.semifinal1FixtureId, memberId);
        expect(result.alreadyCheckedIn).toBe(false);
      }

      const scorekeeper = await createRealGamingMember("Scorekeeper SF1");
      const appointed = await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);
      expect(appointed.scorekeeperGamingMemberId).toBe(scorekeeper.gamingMemberId);

      // A team's own captain cannot be appointed scorekeeper for that fixture — checkpoint 1 of 5.
      await expect(
        appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, teams[0].captainId)
      ).rejects.toBeInstanceOf(ScorekeeperConflictOfInterestError);

      const attestations: ParticipationAttestationInput[] = [...sf1TeamAMembers, ...sf1TeamBMembers].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
      const goalEvents: GoalEventInput[] = [
        { scorerGamingMemberId: sf1TeamAMembers[0], competitionTeamId: teams[0].competitionTeamId },
        { scorerGamingMemberId: sf1TeamAMembers[1], competitionTeamId: teams[0].competitionTeamId },
      ];
      const assistEvents: AssistEventInput[] = [{ assistingGamingMemberId: sf1TeamAMembers[2], goalEventIndex: 0 }];

      const evidence = await submitFixtureEvidence(repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 2, 0, goalEvents, assistEvents, attestations, null);
      expect(evidence.alreadySubmitted).toBe(false);
      expect(evidence.fixtureState).toBe("EVIDENCE_SUBMITTED");

      const finalized = await finalizeFixture(repo, published.semifinal1FixtureId, organizerId);
      expect(finalized.alreadyFinalized).toBe(false);
      expect(finalized.winningCompetitionTeamId).toBe(teams[0].competitionTeamId);

      const records = await repo.getMemberParticipationRecords(competitionId, sf1TeamAMembers[0]);
      expect(records).toHaveLength(1);
      expect(records[0].goals).toBe(1);
      expect(records[0].appeared).toBe(true);
      const assisterRecords = await repo.getMemberParticipationRecords(competitionId, sf1TeamAMembers[2]);
      expect(assisterRecords[0].assists).toBe(1);

      const finalFixture = await repo.getFixtureById(published.finalFixtureId);
      expect(finalFixture!.teamACompetitionTeamId).toBe(teams[0].competitionTeamId);

      // Idempotent finalize retry: same result, no duplicate persistent records.
      const retryFinalize = await finalizeFixture(repo, published.semifinal1FixtureId, organizerId);
      expect(retryFinalize.alreadyFinalized).toBe(true);
      expect(retryFinalize.competitionFixtureFinalizationId).toBe(finalized.competitionFixtureFinalizationId);
      const recordsAfterRetry = await repo.getMemberParticipationRecords(competitionId, sf1TeamAMembers[0]);
      expect(recordsAfterRetry).toHaveLength(1);

      // RLS/grant default-deny: an anonymous client is rejected outright, never merely filtered to zero rows.
      const anonResult = await anonClient.from("competitions").select("*").eq("competition_id", competitionId);
      expect(anonResult.error).not.toBeNull();
      expect(anonResult.error!.code).toBe("42501");
    },
    30000
  );

  it("stores separate knockout and league drafts for the same organizer without leaking an invalid creation", async () => {
    const member = await createRealGamingMember("Tournament Organizer");
    const id = member.gamingMemberId;
    const league = { kind: "LEAGUE", teamCount: 7 } as const;
    await expect(createCompetition(repo, id, "No grant", "SOCCER_5V5", league)).rejects.toBeInstanceOf(OperationalAuthorityRequiredError);
    await grantOperationalAuthority(id);
    const structures = [
      { kind: "KNOCKOUT", teamCount: 4 }, { kind: "KNOCKOUT", teamCount: 8 }, { kind: "KNOCKOUT", teamCount: 16 },
      ...([5, 6, 7, 8, 9, 10] as const).map(teamCount => ({ kind: "LEAGUE", teamCount } as const)),
    ] as const;
    const drafts = await Promise.all(structures.map(async structure => {
      const result = await createCompetition(repo, id, "Season " + structure.teamCount, "SOCCER_5V5", structure);
      createdCompetitionIds.push(result.competitionId);
      return result;
    }));
    for (const [i, draft] of drafts.entries()) {
      expect(await repo.getCompetitionById(draft.competitionId)).toMatchObject({ state: "DRAFT", structure: structures[i] });
    }
    const args = { p_organizer_gaming_member_id: id, p_name: "Invalid count", p_activity_key: "SOCCER_5V5",
      p_public_code: randomUUID().replace(/-/g, "").slice(0, 22), p_tournament_kind: "LEAGUE", p_team_count: 4 };
    expect((await anonClient.rpc("create_structured_competition_atomically", args)).error?.code).toBe("42501");
    expect((await cleanupClient.rpc("create_structured_competition_atomically", args)).error?.code).toBe("23514");
    const rows = await cleanupClient.from("competitions").select("competition_id").eq("organizer_gaming_member_id", id);
    expect(rows.data).toHaveLength(9);
    expect((await cleanupClient.from("competitions").select("managed_structure").eq("competition_id", drafts[1].competitionId).single()).data?.managed_structure).toBe(true);
  }, 30000);

  it("rejects creating a competition without active platform OPERATIONAL authority", async () => {
    const unauthorized = await createRealGamingMember("No Authority");
    await expect(
      createCompetition(repo, unauthorized.gamingMemberId, "Should Not Be Created", "SOCCER_5V5")
    ).rejects.toBeInstanceOf(OperationalAuthorityRequiredError);
  }, 15000);

  it("rejects an evidence submission where a credited goal scorer is not attested as actually participating", async () => {
    const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
    const published = await publishDefault(competitionId, organizerId, teams);
    const teamAMembers = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "EV-A");
    const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "EV-B");
    await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
    await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
    const scorekeeper = await createRealGamingMember("EV Scorekeeper");
    await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);

    await expect(
      submitFixtureEvidence(
        repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0,
        [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }],
        [], [], null
      )
    ).rejects.toBeInstanceOf(EvidenceParticipantNotAttestedError);
  }, 20000);

  it("rejects a regulation score that does not equal the count of attributed goal events per team", async () => {
    const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
    const published = await publishDefault(competitionId, organizerId, teams);
    const teamAMembers = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "MM-A");
    const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "MM-B");
    await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
    await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
    const scorekeeper = await createRealGamingMember("MM Scorekeeper");
    await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);

    await expect(
      submitFixtureEvidence(
        repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 2, 0,
        [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }],
        [], [{ gamingMemberId: teamAMembers[0], actuallyParticipated: true }], null
      )
    ).rejects.toBeInstanceOf(RegulationScoreEventMismatchError);
  }, 20000);

  describe("negative and concurrency cases named by UG-CR-GATE-029", () => {
    it("two concurrent APPROVE decisions on the SAME join request create exactly one team membership", async () => {
      // Approving a join request changes membership, so (UG-CR-GATE-SSS-007) it happens while registration is open — after the freeze it is refused.
      const ctx = await setUpCompetitionForTeamRegistration();
      const captain = await createRealGamingMember("Race Captain");
      const team = await addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, "Race Team", captain.gamingMemberId);
      const competitionId = ctx.competitionId;
      const teams = [{ competitionTeamId: team.competitionTeamId, captainId: captain.gamingMemberId }];
      const member = await registeredMember(competitionId, "Race Applicant");
      const joinRequest = await requestJoinTeam(repo, competitionId, teams[0].competitionTeamId, member.gamingMemberId);

      const [r1, r2] = await Promise.allSettled([
        decideJoinRequest(repo, joinRequest.competitionJoinRequestId, teams[0].captainId, "APPROVE", false),
        decideJoinRequest(repo, joinRequest.competitionJoinRequestId, teams[0].captainId, "APPROVE", false),
      ]);
      const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
      expect(fulfilled).toHaveLength(1);

      const { data: memberships } = await cleanupClient
        .from("competition_team_memberships")
        .select("*")
        .eq("competition_id", competitionId)
        .eq("gaming_member_id", member.gamingMemberId);
      expect(memberships).toHaveLength(1);
    }, 20000);

    it("concurrent roster declarations for the same fixture/team serialize via the advisory lock to exactly one current revision", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const members = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Branch");

      const [r1, r2] = await Promise.all([
        declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, members.slice(0, 3)),
        declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, members.slice(0, 5)),
      ]);
      expect(r1.competitionRosterRevisionId).not.toBe(r2.competitionRosterRevisionId);

      const { data: currentRevisions } = await cleanupClient
        .from("competition_roster_revisions")
        .select("*")
        .eq("competition_fixture_id", published.semifinal1FixtureId)
        .eq("competition_team_id", teams[0].competitionTeamId)
        .eq("is_current", true);
      expect(currentRevisions).toHaveLength(1);
    }, 20000);

    it("a repeated evidence submission is idempotent by construction and never duplicates the evidence row", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamAMembers = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Retry-A");
      const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "Retry-B");
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
      const scorekeeper = await createRealGamingMember("Retry Scorekeeper");
      await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);

      const attestations: ParticipationAttestationInput[] = [...teamAMembers, ...teamBMembers].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
      const goalEvents: GoalEventInput[] = [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }];
      const first = await submitFixtureEvidence(repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0, goalEvents, [], attestations, null);
      // A retry with a DIFFERENT (deliberately wrong) payload still returns the ORIGINAL bundle untouched — evidence is submitted exactly once.
      const retry = await submitFixtureEvidence(repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 9, 9, [], [], [], null);
      expect(retry.alreadySubmitted).toBe(true);
      expect(retry.competitionFixtureEvidenceId).toBe(first.competitionFixtureEvidenceId);

      const { data: evidenceRows } = await cleanupClient
        .from("competition_fixture_evidence")
        .select("*")
        .eq("competition_fixture_id", published.semifinal1FixtureId);
      expect(evidenceRows).toHaveLength(1);
      expect(evidenceRows![0].team_a_score).toBe(1);
    }, 20000);

    it("an open dispute is atomically resolved as FINALIZED_AS_SUBMITTED in the same transaction as finalize", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamAMembers = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Dispute-A");
      const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "Dispute-B");
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
      const scorekeeper = await createRealGamingMember("Dispute Scorekeeper");
      await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);
      const attestations: ParticipationAttestationInput[] = [...teamAMembers, ...teamBMembers].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
      const evidence = await submitFixtureEvidence(repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0, [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }], [], attestations, null);

      // Target is SF1's own CURRENT evidence row (the real SCORE fact) — raise_competition_dispute_atomically
      // (UG-CR-GATE-032) independently derives and enforces that the raiser is the captain of one of the two
      // competing teams; the fixture id itself is never a valid SCORE target.
      const dispute = await raiseDispute(repo, published.semifinal1FixtureId, teams[1].captainId, "SCORE", evidence.competitionFixtureEvidenceId, "We believe the score is wrong.");
      await finalizeFixture(repo, published.semifinal1FixtureId, organizerId);

      const disputes = await repo.getDisputes(published.semifinal1FixtureId);
      const resolved = disputes.find((d) => d.competitionDisputeId === dispute.competitionDisputeId);
      expect(resolved!.resolutionAction).toBe("FINALIZED_AS_SUBMITTED");
      expect(resolved!.resolvedAt).not.toBeNull();
    }, 20000);

    it("finalize retry does not re-derive or duplicate persistent participation records", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamAMembers = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Rederive-A");
      const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "Rederive-B");
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
      const scorekeeper = await createRealGamingMember("Rederive Scorekeeper");
      await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);
      const attestations: ParticipationAttestationInput[] = [...teamAMembers, ...teamBMembers].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
      await submitFixtureEvidence(repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0, [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }], [], attestations, null);
      await finalizeFixture(repo, published.semifinal1FixtureId, organizerId);

      const { data: before } = await cleanupClient.from("competition_member_participation_records").select("*").eq("competition_fixture_id", published.semifinal1FixtureId);
      await Promise.all([
        finalizeFixture(repo, published.semifinal1FixtureId, organizerId),
        finalizeFixture(repo, published.semifinal1FixtureId, organizerId),
      ]);
      const { data: after } = await cleanupClient.from("competition_member_participation_records").select("*").eq("competition_fixture_id", published.semifinal1FixtureId);
      expect(after).toHaveLength(before!.length);
    }, 20000);
  });

  describe("the semifinal-correction cascade (UG-CR-RPT-024 §7)", () => {
    async function setUpTwoFinalizedSemifinals() {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);

      async function playAndFinalize(fixtureId: string, teamAIndex: number, teamBIndex: number, label: string) {
        const teamAMembers = await buildApprovedRosterOfFive(competitionId, teams[teamAIndex].competitionTeamId, teams[teamAIndex].captainId, `${label}-A`);
        const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[teamBIndex].competitionTeamId, teams[teamBIndex].captainId, `${label}-B`);
        await declareRoster(repo, fixtureId, teams[teamAIndex].competitionTeamId, teams[teamAIndex].captainId, false, null, teamAMembers);
        await declareRoster(repo, fixtureId, teams[teamBIndex].competitionTeamId, teams[teamBIndex].captainId, false, null, teamBMembers);
        const scorekeeper = await createRealGamingMember(`${label} Scorekeeper`);
        await appointScorekeeper(repo, fixtureId, organizerId, scorekeeper.gamingMemberId);
        const attestations: ParticipationAttestationInput[] = [...teamAMembers, ...teamBMembers].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
        await submitFixtureEvidence(repo, fixtureId, scorekeeper.gamingMemberId, 1, 0, [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[teamAIndex].competitionTeamId }], [], attestations, null);
        const finalization = await finalizeFixture(repo, fixtureId, organizerId);
        return { teamAMembers, teamBMembers, finalization };
      }

      const sf1 = await playAndFinalize(published.semifinal1FixtureId, 0, 1, "SF1");
      const sf2 = await playAndFinalize(published.semifinal2FixtureId, 2, 3, "SF2");
      return { organizerId, competitionId, teams, published, sf1, sf2 };
    }

    it("a winner-changing correction BEFORE the final's check-in opens atomically swaps the FINAL's finalist and reverts it to SCHEDULED", async () => {
      const { organizerId, teams, published, sf1 } = await setUpTwoFinalizedSemifinals();

      const finalBefore = await repo.getFixtureById(published.finalFixtureId);
      expect(finalBefore!.teamACompetitionTeamId).toBe(teams[0].competitionTeamId);

      // Correct SF1 so team B (index 1) wins instead of team A.
      const corrected = await correctFixture(
        repo, published.semifinal1FixtureId, organizerId, "Scorekeeper mis-recorded the winner.",
        0, 1, [{ scorerGamingMemberId: sf1.teamBMembers[0], competitionTeamId: teams[1].competitionTeamId }], [], null
      );
      expect(corrected.cascadeOutcome).toBe("FINALIST_REPLACED_BEFORE_CHECKIN");
      expect(corrected.newWinningCompetitionTeamId).toBe(teams[1].competitionTeamId);

      const finalAfter = await repo.getFixtureById(published.finalFixtureId);
      expect(finalAfter!.teamACompetitionTeamId).toBe(teams[1].competitionTeamId);
      expect(finalAfter!.state).toBe("SCHEDULED");

      // Both the original and corrected finalization rows survive — nothing is erased.
      const { data: finalizations } = await cleanupClient.from("competition_fixture_finalizations").select("*").eq("competition_fixture_id", published.semifinal1FixtureId);
      expect(finalizations).toHaveLength(2);
    }, 30000);

    it("a winner-changing correction AFTER the final's check-in has opened cancels the whole competition, retaining every prior assertion", async () => {
      const { organizerId, competitionId, teams, published, sf1, sf2 } = await setUpTwoFinalizedSemifinals();

      // Open the final's check-in: declare both finalist rosters and check in one member.
      await declareRoster(repo, published.finalFixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, sf1.teamAMembers);
      await declareRoster(repo, published.finalFixtureId, teams[2].competitionTeamId, teams[2].captainId, false, null, sf2.teamAMembers);
      await checkIn(repo, published.finalFixtureId, sf1.teamAMembers[0]);
      const finalDuringCheckin = await repo.getFixtureById(published.finalFixtureId);
      expect(finalDuringCheckin!.state).toBe("CHECKIN_OPEN");

      const corrected = await correctFixture(
        repo, published.semifinal1FixtureId, organizerId, "Post-checkin winner correction.",
        0, 1, [{ scorerGamingMemberId: sf1.teamBMembers[0], competitionTeamId: teams[1].competitionTeamId }], [], null
      );
      expect(corrected.cascadeOutcome).toBe("COMPETITION_CANCELLED_AFTER_FINAL_CHECKIN");
      expect(corrected.competitionState).toBe("CANCELLED_WITHOUT_CHAMPION");

      const competition = await repo.getCompetitionById(competitionId);
      expect(competition!.state).toBe("CANCELLED_WITHOUT_CHAMPION");
      expect(competition!.cancelledReason).toContain("after final check-in opened");

      const { data: finalizations } = await cleanupClient.from("competition_fixture_finalizations").select("*").eq("competition_fixture_id", published.semifinal1FixtureId);
      expect(finalizations).toHaveLength(2);
    }, 30000);

    it("directly voiding a semifinal immediately cancels the whole competition without a champion", async () => {
      const { organizerId, competitionId, teams, published } = await setUpCompetitionWith4Teams().then(async (setup) => {
        const published = await publishDefault(setup.competitionId, setup.organizerId, setup.teams);
        return { ...setup, published };
      });

      const voided = await voidFixture(repo, published.semifinal2FixtureId, organizerId, "Field unavailable — match could not be played.");
      expect(voided.alreadyFinalized).toBe(false);
      expect(voided.competitionState).toBe("CANCELLED_WITHOUT_CHAMPION");

      const fixture = await repo.getFixtureById(published.semifinal2FixtureId);
      expect(fixture!.state).toBe("VOID");
      const competition = await repo.getCompetitionById(competitionId);
      expect(competition!.state).toBe("CANCELLED_WITHOUT_CHAMPION");

      const retry = await voidFixture(repo, published.semifinal2FixtureId, organizerId, "retry");
      expect(retry.alreadyFinalized).toBe(true);
      void teams;
    }, 20000);

    it("forfeit is idempotent on an already-finalized fixture", async () => {
      const { organizerId, teams, published, sf2 } = await setUpTwoFinalizedSemifinals();
      const retry = await forfeitFixture(repo, published.semifinal2FixtureId, organizerId, teams[3].competitionTeamId, "Should be a no-op — already finalized.");
      expect(retry.alreadyFinalized).toBe(true);
      expect(retry.winningCompetitionTeamId).toBe(teams[2].competitionTeamId);
      void sf2;
    }, 30000);
  });

  describe("minimum-participation invariant (UG-CR-REV-015 decision 4) — UG-CR-RPT-030 correction 1", () => {
    it("a roster below 4 actually-participating members per team cannot support an ordinary evidence submission", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamAMembers = [
        await joinTeamAsApprovedMember(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Under-A1"),
        await joinTeamAsApprovedMember(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Under-A2"),
      ];
      const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "Under-B");
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
      const scorekeeper = await createRealGamingMember("Min Scorekeeper");
      await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);

      const attestations: ParticipationAttestationInput[] = [...teamAMembers, ...teamBMembers].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
      await expect(
        submitFixtureEvidence(
          repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0,
          [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }], [], attestations, null
        )
      ).rejects.toBeInstanceOf(MinimumParticipationNotMetError);
    }, 20000);

    it("exactly 4 actually-participating members per team can proceed to an ordinary result", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamAMembers: string[] = [];
      for (let i = 0; i < 4; i++) teamAMembers.push(await joinTeamAsApprovedMember(competitionId, teams[0].competitionTeamId, teams[0].captainId, `Exact4-A${i}`));
      const teamBMembers: string[] = [];
      for (let i = 0; i < 4; i++) teamBMembers.push(await joinTeamAsApprovedMember(competitionId, teams[1].competitionTeamId, teams[1].captainId, `Exact4-B${i}`));
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
      const scorekeeper = await createRealGamingMember("Exact4 Scorekeeper");
      await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);
      const attestations: ParticipationAttestationInput[] = [...teamAMembers, ...teamBMembers].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
      const evidence = await submitFixtureEvidence(
        repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0,
        [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }], [], attestations, null
      );
      expect(evidence.alreadySubmitted).toBe(false);
      const finalized = await finalizeFixture(repo, published.semifinal1FixtureId, organizerId);
      expect(finalized.outcomeType).toBe("NORMAL");
    }, 20000);

    it("check-in alone does not prove participation — a checked-in member explicitly attested as NOT participating never counts toward the minimum", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamAMembers = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "CheckinOnly-A");
      const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "CheckinOnly-B");
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
      for (const memberId of teamAMembers) await checkIn(repo, published.semifinal1FixtureId, memberId);
      const scorekeeper = await createRealGamingMember("CheckinOnly Scorekeeper");
      await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);
      const attestations: ParticipationAttestationInput[] = [
        ...teamAMembers.slice(0, 3).map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true })),
        ...teamAMembers.slice(3).map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: false })),
        ...teamBMembers.map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true })),
      ];
      await expect(
        submitFixtureEvidence(
          repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0,
          [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }], [], attestations, null
        )
      ).rejects.toBeInstanceOf(MinimumParticipationNotMetError);
    }, 20000);

    it("roster membership alone does not prove participation — an on-roster member simply omitted from the attestation array never counts toward the minimum", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamAMembers = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "RosterOnly-A");
      const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "RosterOnly-B");
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);
      const scorekeeper = await createRealGamingMember("RosterOnly Scorekeeper");
      await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper.gamingMemberId);
      const attestations: ParticipationAttestationInput[] = [
        ...teamAMembers.slice(0, 3).map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true })),
        ...teamBMembers.map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true })),
      ];
      await expect(
        submitFixtureEvidence(
          repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0,
          [{ scorerGamingMemberId: teamAMembers[0], competitionTeamId: teams[0].competitionTeamId }], [], attestations, null
        )
      ).rejects.toBeInstanceOf(MinimumParticipationNotMetError);
    }, 20000);

    it("forfeit and void remain available under the minimum, without inventing any participation record", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamAMembers = [await joinTeamAsApprovedMember(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Forfeit-A1")];
      const teamBMembers = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "Forfeit-B");
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, teamAMembers);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, teamBMembers);

      const forfeited = await forfeitFixture(repo, published.semifinal1FixtureId, organizerId, teams[0].competitionTeamId, "Team A could not field the minimum of 4 players.");
      expect(forfeited.alreadyFinalized).toBe(false);
      expect(forfeited.winningCompetitionTeamId).toBe(teams[1].competitionTeamId);
      const { data: sf1Records } = await cleanupClient.from("competition_member_participation_records").select("*").eq("competition_fixture_id", published.semifinal1FixtureId);
      expect(sf1Records).toHaveLength(0);

      const voided = await voidFixture(repo, published.semifinal2FixtureId, organizerId, "Neither team could field the minimum.");
      expect(voided.competitionState).toBe("CANCELLED_WITHOUT_CHAMPION");
      const { data: sf2Records } = await cleanupClient.from("competition_member_participation_records").select("*").eq("competition_fixture_id", published.semifinal2FixtureId);
      expect(sf2Records).toHaveLength(0);
    }, 20000);

    it("rejects an empty roster", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      await expect(
        declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, [])
      ).rejects.toBeInstanceOf(EmptyRosterError);
    }, 15000);

    it("rejects a roster listing the same gaming member twice", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const member = await joinTeamAsApprovedMember(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Dup");
      await expect(
        declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, [member, member])
      ).rejects.toBeInstanceOf(DuplicateRosterEntryError);
    }, 15000);

    it("rejects a cross-team roster entry (a member approved on a different team)", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      const teamBMember = await joinTeamAsApprovedMember(competitionId, teams[1].competitionTeamId, teams[1].captainId, "CrossTeam");
      await expect(
        declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, [teamBMember])
      ).rejects.toBeInstanceOf(RosterMemberNotApprovedError);
    }, 15000);

    it("rejects a malformed roster entry (a gaming member ID with no membership at all)", async () => {
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
      const published = await publishDefault(competitionId, organizerId, teams);
      await expect(
        declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, [randomUUID()])
      ).rejects.toBeInstanceOf(RosterMemberNotApprovedError);
    }, 15000);
  });

  describe("full 20-member, 4-team tournament to COMPLETE (UG-CR-RPT-030 correction 3)", () => {
    it(
      "runs the complete accepted Soccer Slice 001 journey end to end: create/publish, 20 members register/join/approve, both semifinals (one normal, one tied-with-shootout) finalize and populate the final, a dispute and a non-winner-changing correction supersede a semifinal's persistent records without erasing history, the final finalizes to COMPLETE with a verified champion, and every relevant member's private persistent record is correct",
      async () => {
        const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams();
        const published = await publishDefault(competitionId, organizerId, teams);

        // 20 synthetic members total: 5 per team, register+join+approve — the gate-required minimum local dataset.
        const teamMembers = await Promise.all(
          teams.map((team, i) => buildApprovedRosterOfFive(competitionId, team.competitionTeamId, team.captainId, `T${i}`))
        );
        expect(teamMembers.flat()).toHaveLength(20);

        async function runFixtureToFinalization(
          fixtureId: string, teamAIndex: number, teamBIndex: number,
          teamAScore: number, teamBScore: number, shootoutWinnerIndex: number | null, label: string
        ) {
          await declareRoster(repo, fixtureId, teams[teamAIndex].competitionTeamId, teams[teamAIndex].captainId, false, null, teamMembers[teamAIndex]);
          await declareRoster(repo, fixtureId, teams[teamBIndex].competitionTeamId, teams[teamBIndex].captainId, false, null, teamMembers[teamBIndex]);
          for (const memberId of [...teamMembers[teamAIndex], ...teamMembers[teamBIndex]]) {
            await checkIn(repo, fixtureId, memberId);
          }
          const scorekeeper = await createRealGamingMember(`${label} Scorekeeper`);
          await appointScorekeeper(repo, fixtureId, organizerId, scorekeeper.gamingMemberId);

          const attestations: ParticipationAttestationInput[] = [...teamMembers[teamAIndex], ...teamMembers[teamBIndex]].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
          const goalEvents: GoalEventInput[] = [];
          for (let i = 0; i < teamAScore; i++) goalEvents.push({ scorerGamingMemberId: teamMembers[teamAIndex][i % 5], competitionTeamId: teams[teamAIndex].competitionTeamId });
          for (let i = 0; i < teamBScore; i++) goalEvents.push({ scorerGamingMemberId: teamMembers[teamBIndex][i % 5], competitionTeamId: teams[teamBIndex].competitionTeamId });
          const shootoutWinnerTeamId = shootoutWinnerIndex !== null ? teams[shootoutWinnerIndex].competitionTeamId : null;

          const evidence = await submitFixtureEvidence(repo, fixtureId, scorekeeper.gamingMemberId, teamAScore, teamBScore, goalEvents, [], attestations, shootoutWinnerTeamId);
          const finalized = await finalizeFixture(repo, fixtureId, organizerId);
          return { scorekeeper, finalized, evidence };
        }

        // Semifinal 1 (teams 0 vs 1): a normal, decisive result.
        const sf1 = await runFixtureToFinalization(published.semifinal1FixtureId, 0, 1, 2, 1, null, "SF1");
        expect(sf1.finalized.winningCompetitionTeamId).toBe(teams[0].competitionTeamId);

        // A dispute is raised against SF1's own CURRENT evidence row (the real SCORE fact), still open at this point.
        const dispute = await raiseDispute(repo, published.semifinal1FixtureId, teams[1].captainId, "SCORE", sf1.evidence.competitionFixtureEvidenceId, "We believe a goal was miscredited.");

        // A non-winner-changing correction (score unchanged, one goal re-attributed to a different Team 0 player) supersedes SF1's persistent records without erasing history, and atomically resolves the open dispute.
        const correctedGoalEvents: GoalEventInput[] = [
          { scorerGamingMemberId: teamMembers[0][1], competitionTeamId: teams[0].competitionTeamId },
          { scorerGamingMemberId: teamMembers[0][2], competitionTeamId: teams[0].competitionTeamId },
          { scorerGamingMemberId: teamMembers[1][0], competitionTeamId: teams[1].competitionTeamId },
        ];
        const corrected = await correctFixture(repo, published.semifinal1FixtureId, organizerId, "Re-attributing the second goal to the correct scorer.", 2, 1, correctedGoalEvents, [], null);
        expect(corrected.cascadeOutcome).toBe("NONE");
        expect(corrected.newWinningCompetitionTeamId).toBe(teams[0].competitionTeamId);

        const disputes = await repo.getDisputes(published.semifinal1FixtureId);
        expect(disputes.find((d) => d.competitionDisputeId === dispute.competitionDisputeId)!.resolutionAction).toBe("CORRECTED");

        // The corrected scorer's record now shows the goal; the record is a NEW superseding row, and the original still exists (never erased).
        const correctedScorerRecords = await repo.getMemberParticipationRecords(competitionId, teamMembers[0][2]);
        expect(correctedScorerRecords).toHaveLength(1);
        expect(correctedScorerRecords[0].goals).toBe(1);
        const { data: allSf1RecordsForThatMember } = await cleanupClient
          .from("competition_member_participation_records")
          .select("*")
          .eq("competition_fixture_id", published.semifinal1FixtureId)
          .eq("gaming_member_id", teamMembers[0][2]);
        expect(allSf1RecordsForThatMember).toHaveLength(2); // original (goals: 0, is_current: false) + corrected (goals: 1, is_current: true)
        expect(allSf1RecordsForThatMember!.some((r) => r.is_current === false)).toBe(true);

        // Semifinal 2 (teams 2 vs 3): tied regulation, resolved by shootout.
        const sf2 = await runFixtureToFinalization(published.semifinal2FixtureId, 2, 3, 1, 1, 3, "SF2");
        expect(sf2.finalized.winningCompetitionTeamId).toBe(teams[3].competitionTeamId);

        // Both semifinal winners populate the FINAL's slots.
        const finalBeforePlay = await repo.getFixtureById(published.finalFixtureId);
        expect(finalBeforePlay!.teamACompetitionTeamId).toBe(teams[0].competitionTeamId);
        expect(finalBeforePlay!.teamBCompetitionTeamId).toBe(teams[3].competitionTeamId);

        // The FINAL: team 0 (SF1 winner) vs team 3 (SF2 winner).
        const final = await runFixtureToFinalization(published.finalFixtureId, 0, 3, 3, 1, null, "FINAL");
        expect(final.finalized.winningCompetitionTeamId).toBe(teams[0].competitionTeamId);

        const competition = await repo.getCompetitionById(competitionId);
        expect(competition!.state).toBe("COMPLETE");

        // The champion's own scoring member has a correct, private persistent record for the FINAL.
        const championScorerRecords = await repo.getMemberParticipationRecords(competitionId, teamMembers[0][0]);
        const finalRecordForChampionScorer = championScorerRecords.find((r) => r.competitionFixtureId === published.finalFixtureId);
        expect(finalRecordForChampionScorer).toBeDefined();
        expect(finalRecordForChampionScorer!.appeared).toBe(true);
        expect(finalRecordForChampionScorer!.goals).toBeGreaterThan(0);

        // The losing finalist's non-scoring member has an accurate record too: appeared, zero fabricated goals/assists.
        const runnerUpRecords = await repo.getMemberParticipationRecords(competitionId, teamMembers[3][4]);
        const finalRecordForRunnerUp = runnerUpRecords.find((r) => r.competitionFixtureId === published.finalFixtureId);
        expect(finalRecordForRunnerUp).toBeDefined();
        expect(finalRecordForRunnerUp!.appeared).toBe(true);
        expect(finalRecordForRunnerUp!.goals).toBe(0);
        expect(finalRecordForRunnerUp!.assists).toBe(0);
      },
      60000
    );
  });

  // UG-CR-GATE-032: Code Review returned RPT-031 for exactly one bounded
  // correction — raise_competition_dispute_atomically had no authorization
  // check at all beyond "the fixture exists," so any authenticated member
  // could dispute any fact naming anyone. This block proves the corrected
  // RPC now independently derives, from current database state alone,
  // whether the caller is the directly-affected member or an authorized
  // captain for the SPECIFIC target fact named — never trusting the UI,
  // the HTTP route, or any client-supplied claim.
  describe("dispute authorization at the SQL boundary (UG-CR-GATE-032)", () => {
    type DisputeAuthFixture = {
      competitionId: string;
      organizerId: string;
      teams: Array<{ competitionTeamId: string; captainId: string }>;
      sf1FixtureId: string;
      sf2FixtureId: string;
      sf1EvidenceId: string;
      sf1GoalId: string;
      sf1AssistId: string;
      sf1AttestationTeam0Player0Id: string;
      sf1AttestationTeam1Player0Id: string;
      sf2SupersededEvidenceId: string;
      team0Players: string[];
      team1Players: string[];
      unrelatedRegisteredMemberId: string;
      unregisteredMemberId: string;
      otherCompetitionCaptainId: string;
    };

    let ctx: DisputeAuthFixture;

    async function currentGoalEventId(fixtureId: string, scorerGamingMemberId: string): Promise<string> {
      const { data, error } = await cleanupClient
        .from("soccer_goal_events").select("soccer_goal_event_id")
        .eq("competition_fixture_id", fixtureId).eq("scorer_gaming_member_id", scorerGamingMemberId).eq("is_current", true).single();
      if (error || !data) throw error ?? new Error("goal event not found");
      return data.soccer_goal_event_id;
    }
    async function currentAssistEventId(fixtureId: string, assistingGamingMemberId: string): Promise<string> {
      const { data, error } = await cleanupClient
        .from("soccer_assist_events").select("soccer_assist_event_id")
        .eq("competition_fixture_id", fixtureId).eq("assisting_gaming_member_id", assistingGamingMemberId).eq("is_current", true).single();
      if (error || !data) throw error ?? new Error("assist event not found");
      return data.soccer_assist_event_id;
    }
    async function currentAttestationId(fixtureId: string, gamingMemberId: string): Promise<string> {
      const { data, error } = await cleanupClient
        .from("competition_participation_attestations").select("competition_participation_attestation_id")
        .eq("competition_fixture_id", fixtureId).eq("gaming_member_id", gamingMemberId).eq("is_current", true).single();
      if (error || !data) throw error ?? new Error("attestation not found");
      return data.competition_participation_attestation_id;
    }

    beforeAll(async () => {
      // UG-CR-GATE-SSS-007: a registration after the freeze is refused, so the unrelated registered member registers before it.
      const unrelatedRegistered = await createRealGamingMember("Unrelated Registered Member");
      const { organizerId, competitionId, teams } = await setUpCompetitionWith4Teams({ alsoRegister: [unrelatedRegistered.gamingMemberId] });
      const published = await publishDefault(competitionId, organizerId, teams);

      const team0Players = await buildApprovedRosterOfFive(competitionId, teams[0].competitionTeamId, teams[0].captainId, "Disp-A");
      const team1Players = await buildApprovedRosterOfFive(competitionId, teams[1].competitionTeamId, teams[1].captainId, "Disp-B");
      await declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, team0Players);
      await declareRoster(repo, published.semifinal1FixtureId, teams[1].competitionTeamId, teams[1].captainId, false, null, team1Players);
      const scorekeeper1 = await createRealGamingMember("Dispute-Auth SF1 Scorekeeper");
      await appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, scorekeeper1.gamingMemberId);
      const attestations1: ParticipationAttestationInput[] = [...team0Players, ...team1Players].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
      const goalEvents1: GoalEventInput[] = [{ scorerGamingMemberId: team0Players[0], competitionTeamId: teams[0].competitionTeamId }];
      const assistEvents1: AssistEventInput[] = [{ assistingGamingMemberId: team0Players[1], goalEventIndex: 0 }];
      const sf1Evidence = await submitFixtureEvidence(repo, published.semifinal1FixtureId, scorekeeper1.gamingMemberId, 1, 0, goalEvents1, assistEvents1, attestations1, null);

      // SF2 — an independently-evidenced second fixture, used only to obtain
      // real fact ids that genuinely exist but belong to a DIFFERENT fixture
      // than SF1 (the fabricated-cross-fixture-reference case), and then
      // corrected to obtain a real, once-current, now-SUPERSEDED fact.
      const team2Players = await buildApprovedRosterOfFive(competitionId, teams[2].competitionTeamId, teams[2].captainId, "Disp-C");
      const team3Players = await buildApprovedRosterOfFive(competitionId, teams[3].competitionTeamId, teams[3].captainId, "Disp-D");
      await declareRoster(repo, published.semifinal2FixtureId, teams[2].competitionTeamId, teams[2].captainId, false, null, team2Players);
      await declareRoster(repo, published.semifinal2FixtureId, teams[3].competitionTeamId, teams[3].captainId, false, null, team3Players);
      const scorekeeper2 = await createRealGamingMember("Dispute-Auth SF2 Scorekeeper");
      await appointScorekeeper(repo, published.semifinal2FixtureId, organizerId, scorekeeper2.gamingMemberId);
      const attestations2: ParticipationAttestationInput[] = [...team2Players, ...team3Players].map((gamingMemberId) => ({ gamingMemberId, actuallyParticipated: true }));
      const sf2Evidence = await submitFixtureEvidence(
        repo, published.semifinal2FixtureId, scorekeeper2.gamingMemberId, 1, 0,
        [{ scorerGamingMemberId: team2Players[0], competitionTeamId: teams[2].competitionTeamId }], [], attestations2, null
      );
      const sf2SupersededEvidenceId = sf2Evidence.competitionFixtureEvidenceId;
      // The organizer corrects SF2 (2-0 instead of 1-0) — this marks the
      // ORIGINAL evidence row (captured above) is_current = false, without
      // touching SF1 at all.
      await correctFixture(
        repo, published.semifinal2FixtureId, organizerId, "Correcting for the dispute-authorization fixture.", 2, 0,
        [
          { scorerGamingMemberId: team2Players[0], competitionTeamId: teams[2].competitionTeamId },
          { scorerGamingMemberId: team2Players[1], competitionTeamId: teams[2].competitionTeamId },
        ],
        [], null
      );

      const unregistered = await createRealGamingMember("Never Registered Member");
      const otherCompetition = await setUpCompetitionWith4Teams();

      ctx = {
        competitionId, organizerId, teams,
        sf1FixtureId: published.semifinal1FixtureId,
        sf2FixtureId: published.semifinal2FixtureId,
        sf1EvidenceId: sf1Evidence.competitionFixtureEvidenceId,
        sf1GoalId: await currentGoalEventId(published.semifinal1FixtureId, team0Players[0]),
        sf1AssistId: await currentAssistEventId(published.semifinal1FixtureId, team0Players[1]),
        sf1AttestationTeam0Player0Id: await currentAttestationId(published.semifinal1FixtureId, team0Players[0]),
        sf1AttestationTeam1Player0Id: await currentAttestationId(published.semifinal1FixtureId, team1Players[0]),
        sf2SupersededEvidenceId,
        team0Players, team1Players,
        unrelatedRegisteredMemberId: unrelatedRegistered.gamingMemberId,
        unregisteredMemberId: unregistered.gamingMemberId,
        otherCompetitionCaptainId: otherCompetition.teams[0].captainId,
      };
    }, 60000);

    it("a member can dispute their own participation attestation", async () => {
      const result = await raiseDispute(repo, ctx.sf1FixtureId, ctx.team0Players[0], "PARTICIPATION_ATTESTATION", ctx.sf1AttestationTeam0Player0Id, "I did actually play.");
      expect(result.competitionDisputeId).toBeTruthy();
    });

    it("a member can dispute their own goal attribution", async () => {
      const result = await raiseDispute(repo, ctx.sf1FixtureId, ctx.team0Players[0], "GOAL_EVENT", ctx.sf1GoalId, "That wasn't my goal.");
      expect(result.competitionDisputeId).toBeTruthy();
    });

    it("a member can dispute their own assist attribution", async () => {
      const result = await raiseDispute(repo, ctx.sf1FixtureId, ctx.team0Players[1], "ASSIST_EVENT", ctx.sf1AssistId, "I did not assist that goal.");
      expect(result.competitionDisputeId).toBeTruthy();
    });

    it("the captain of a competing team can dispute that team's score", async () => {
      const result = await raiseDispute(repo, ctx.sf1FixtureId, ctx.teams[1].captainId, "SCORE", ctx.sf1EvidenceId, "We believe the score is wrong.");
      expect(result.competitionDisputeId).toBeTruthy();
    });

    it("the captain can dispute a fact affecting their own rostered player (a goal credited to a teammate, not the captain themselves)", async () => {
      const result = await raiseDispute(repo, ctx.sf1FixtureId, ctx.teams[0].captainId, "GOAL_EVENT", ctx.sf1GoalId, "Wrong player credited for our team's goal.");
      expect(result.competitionDisputeId).toBeTruthy();
    });

    it("an unrelated registered member is rejected", async () => {
      await expect(
        raiseDispute(repo, ctx.sf1FixtureId, ctx.unrelatedRegisteredMemberId, "GOAL_EVENT", ctx.sf1GoalId, "I don't like this result.")
      ).rejects.toBeInstanceOf(DisputeNotAuthorizedError);
    });

    it("an unregistered authenticated member is rejected", async () => {
      await expect(
        raiseDispute(repo, ctx.sf1FixtureId, ctx.unregisteredMemberId, "PARTICIPATION_ATTESTATION", ctx.sf1AttestationTeam0Player0Id, "Objection.")
      ).rejects.toBeInstanceOf(DisputeNotAuthorizedError);
    });

    it("the opposing team's ordinary member is rejected from disputing another player's individual attribution", async () => {
      await expect(
        raiseDispute(repo, ctx.sf1FixtureId, ctx.team1Players[0], "GOAL_EVENT", ctx.sf1GoalId, "I think that goal is fake.")
      ).rejects.toBeInstanceOf(DisputeNotAuthorizedError);
    });

    it("a captain from another competition team (same competition, not competing in this fixture) is rejected", async () => {
      await expect(
        raiseDispute(repo, ctx.sf1FixtureId, ctx.teams[2].captainId, "SCORE", ctx.sf1EvidenceId, "Objection from an uninvolved team's captain.")
      ).rejects.toBeInstanceOf(DisputeNotAuthorizedError);
    });

    it("a captain from a different competition entirely is rejected", async () => {
      await expect(
        raiseDispute(repo, ctx.sf1FixtureId, ctx.otherCompetitionCaptainId, "SCORE", ctx.sf1EvidenceId, "Objection from a captain with no relation to this competition.")
      ).rejects.toBeInstanceOf(DisputeNotAuthorizedError);
    });

    it("a fabricated target ID is rejected", async () => {
      await expect(
        raiseDispute(repo, ctx.sf1FixtureId, ctx.team0Players[0], "GOAL_EVENT", randomUUID(), "This ID does not exist.")
      ).rejects.toBeInstanceOf(TargetFactNotFoundError);
    });

    it("a real target ID belonging to another fixture is rejected", async () => {
      // sf2Evidence's own fixture is SF2, not SF1 — a real, once-valid id, just the wrong fixture.
      const { data: sf2CurrentEvidence } = await cleanupClient
        .from("competition_fixture_evidence").select("competition_fixture_evidence_id")
        .eq("competition_fixture_id", ctx.sf2FixtureId).eq("is_current", true).single();
      await expect(
        raiseDispute(repo, ctx.sf1FixtureId, ctx.team0Players[0], "SCORE", sf2CurrentEvidence!.competition_fixture_evidence_id, "Cross-fixture reference attempt.")
      ).rejects.toBeInstanceOf(TargetFactFixtureMismatchError);
    });

    it("an unsupported target type (SHOOTOUT — never in the accepted design's dispute enum, UG-CR-RPT-020 §3, and removed from the table's own CHECK constraint by UG-CR-GATE-033) is rejected", async () => {
      await expect(
        raiseDispute(repo, ctx.sf1FixtureId, ctx.team0Players[0], "SHOOTOUT", randomUUID(), "Disputing the shootout outcome.")
      ).rejects.toBeInstanceOf(UnsupportedTargetFactTypeError);
    });

    it("a superseded/non-current fact cannot receive a new dispute", async () => {
      await expect(
        raiseDispute(repo, ctx.sf2FixtureId, ctx.teams[2].captainId, "SCORE", ctx.sf2SupersededEvidenceId, "Disputing the old, now-corrected score.")
      ).rejects.toBeInstanceOf(TargetFactNotCurrentError);
    });

    it("concurrent valid disputes on the same fact remain additive and never change the underlying authoritative fact", async () => {
      const [d1, d2] = await Promise.all([
        raiseDispute(repo, ctx.sf1FixtureId, ctx.team0Players[0], "GOAL_EVENT", ctx.sf1GoalId, "Concurrent dispute 1."),
        raiseDispute(repo, ctx.sf1FixtureId, ctx.teams[0].captainId, "GOAL_EVENT", ctx.sf1GoalId, "Concurrent dispute 2."),
      ]);
      expect(d1.competitionDisputeId).not.toBe(d2.competitionDisputeId);

      const { data: goalRow } = await cleanupClient
        .from("soccer_goal_events").select("*").eq("soccer_goal_event_id", ctx.sf1GoalId).single();
      expect(goalRow!.is_current).toBe(true);
      expect(goalRow!.scorer_gaming_member_id).toBe(ctx.team0Players[0]);
      expect(goalRow!.competition_team_id).toBe(ctx.teams[0].competitionTeamId);
    });
  });
});

describe("Branded Team Registration and Invitation Journey — corrected lifecycle contract (UG-CR-RPT-041/042)", () => {
  describe("lifecycle transitions", () => {
    it("registration works while TEAM_REGISTRATION_OPEN; once registration is frozen (READY_TO_PUBLISH) a NEW registration is refused, an existing one is returned unchanged — and an older competition with no plan is CLOSED, not left on the earlier rule (UG-CR-GATE-SSS-007A)", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const memberInOpen = await createRealGamingMember("Member In Open");
      const reg1 = await registerForCompetition(repo, ctx.competitionId, memberInOpen.gamingMemberId, true);
      expect(reg1.alreadyRegistered).toBe(false);

      // Advance to READY_TO_PUBLISH: four teams within the plan's roster bounds, the deadline passed, then the freeze.
      const frozen = await setUpCompetitionWith4Teams({ alsoRegister: [memberInOpen.gamingMemberId] });
      const memberInReady = await createRealGamingMember("Member In Ready");
      await expect(registerForCompetition(repo, frozen.competitionId, memberInReady.gamingMemberId, true)).rejects.toBeInstanceOf(TeamRegistrationNotOpenError);
      const replay = await registerForCompetition(repo, frozen.competitionId, memberInOpen.gamingMemberId, true);
      expect(replay.alreadyRegistered).toBe(true);

      // UG-CR-GATE-SSS-007A: an older competition (no plan: there is no authoritative deadline to date a registration by) is a CLOSED registration, whatever its
      // state. It used to be left on the earlier rule, under which READY_TO_PUBLISH still accepted a registration; that was a way around the freeze.
      const organizer = await createRealGamingMember("Older Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const older = await createCompetition(repo, organizer.gamingMemberId, `Older Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(older.competitionId);
      const { error } = await cleanupClient.from("competitions").update({ state: "READY_TO_PUBLISH" }).eq("competition_id", older.competitionId);
      expect(error).toBeNull();
      await expect(registerForCompetition(repo, older.competitionId, memberInReady.gamingMemberId, true)).rejects.toBeInstanceOf(TeamRegistrationNotOpenError);
      const { count } = await cleanupClient.from("competition_registrations").select("*", { count: "exact", head: true }).eq("competition_id", older.competitionId);
      expect(count).toBe(0);
    }, 90000);

    it("registration still fails from DRAFT (before team registration ever opens)", async () => {
      const organizer = await createRealGamingMember("Draft Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Draft Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);
      const member = await createRealGamingMember("Eager Member");

      await expect(registerForCompetition(repo, competition.competitionId, member.gamingMemberId, true)).rejects.toBeInstanceOf(CompetitionNotPublishedError);
    });

    it("OPEN_TEAM_REGISTRATION is organizer-only and DRAFT-only", async () => {
      const organizer = await createRealGamingMember("Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);
      const impostor = await createRealGamingMember("Impostor");

      await expect(openTeamRegistration(repo, competition.competitionId, impostor.gamingMemberId)).rejects.toBeInstanceOf(CompetitionAccessDeniedError);

      // UG-CR-GATE-SSS-007: opening needs a usable plan; without one it is refused (for the organizer only — the impostor above learned nothing of it).
      await expect(openTeamRegistration(repo, competition.competitionId, organizer.gamingMemberId)).rejects.toMatchObject({ name: "RegistrationOpeningError", code: "PLAN_MISSING" });
      await saveFixturePlan(competition.competitionId, organizer.gamingMemberId);
      await openTeamRegistration(repo, competition.competitionId, organizer.gamingMemberId);
      await expect(openTeamRegistration(repo, competition.competitionId, organizer.gamingMemberId)).rejects.toBeInstanceOf(CompetitionNotDraftError);
    });

    it("PUBLISH_COMPETITION fails from DRAFT and from TEAM_REGISTRATION_OPEN — only READY_TO_PUBLISH is accepted", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const captains = await Promise.all([1, 2, 3, 4].map((i) => createRealGamingMember(`Cap ${i}`)));
      const teams = [];
      for (let i = 0; i < 4; i++) {
        const t = await addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, `Team ${i}`, captains[i].gamingMemberId);
        teams.push(t.competitionTeamId);
      }
      const publishArgs = [
        ctx.competitionId, ctx.organizerId, teams[0], teams[1], teams[2], teams[3],
        futureIso(60000), futureIso(120000), futureIso(180000),
      ] as const;

      // Still TEAM_REGISTRATION_OPEN — not yet frozen.
      await expect(publishCompetition(repo, ...publishArgs)).rejects.toBeInstanceOf(CompetitionNotReadyToPublishError);

      // Frozen (UG-CR-GATE-SSS-007: the rosters are built, the deadline has passed, the registration is frozen): now it publishes.
      const frozen = await setUpCompetitionWith4Teams();
      const published = await publishDefault(frozen.competitionId, frozen.organizerId, frozen.teams);
      expect(published.state).toBe("PUBLISHED");
    }, 90000);

    it("CLOSE_TEAM_REGISTRATION (the freeze) requires exactly four ACCEPTED teams, and is organizer-only", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const impostor = await createRealGamingMember("Impostor");
      await expect(closeTeamRegistration(repo, ctx.competitionId, impostor.gamingMemberId)).rejects.toBeInstanceOf(CompetitionAccessDeniedError);
      await expect(closeTeamRegistration(repo, ctx.competitionId, ctx.organizerId)).rejects.toBeInstanceOf(TeamRegistrationCapacityNotReachedError);

      const captains = await Promise.all([1, 2, 3].map((i) => createRealGamingMember(`Cap ${i}`)));
      for (let i = 0; i < 3; i++) await addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, `Team ${i}`, captains[i].gamingMemberId);
      await expect(closeTeamRegistration(repo, ctx.competitionId, ctx.organizerId)).rejects.toBeInstanceOf(TeamRegistrationCapacityNotReachedError);

      // UG-CR-GATE-SSS-007: with exactly four accepted teams the freeze's own prerequisites are judged next — here the deadline has not been reached.
      const fourth = await createRealGamingMember("Cap 4");
      await addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, "Team 4", fourth.gamingMemberId);
      await expect(closeTeamRegistration(repo, ctx.competitionId, ctx.organizerId)).rejects.toMatchObject({ name: "RegistrationFreezeError", code: "DEADLINE_NOT_REACHED" });
      expect((await repo.getCompetitionById(ctx.competitionId))!.state).toBe("TEAM_REGISTRATION_OPEN");

      // Four accepted teams, each within the plan's roster bounds, and the deadline passed: the freeze records itself and the state is READY_TO_PUBLISH.
      const frozen = await setUpCompetitionWith4Teams();
      expect((await repo.getCompetitionById(frozen.competitionId))!.state).toBe("READY_TO_PUBLISH");
    }, 90000);

    it("ADD_COMPETITION_TEAM (the organizer-created path) is ALSO hard-capped at four — a fifth organizer-created team fails with TeamCapacityReachedError rather than being silently accepted", async () => {
      // Regression coverage for a real defect caught only by live browser
      // validation (UG-CR-RPT-042 §15): the organizer-created path used
      // its own `competitions` row lock, never the shared
      // 'competition_team_scope:<id>' advisory lock that
      // DECIDE_COMPETITION_TEAM's APPROVE branch and
      // CLOSE_TEAM_REGISTRATION already use, and never rechecked the
      // four-accepted-team count at all — so a fifth organizer-created
      // team was accepted outright, producing "5 of 4 teams accepted".
      const ctx = await setUpCompetitionForTeamRegistration();
      const captains = await Promise.all([1, 2, 3, 4, 5].map((i) => createRealGamingMember(`ACT Cap ${i}`)));
      for (let i = 0; i < 4; i++) {
        await addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, `ACT Team ${i}`, captains[i].gamingMemberId);
      }
      await expect(
        addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, "ACT Team 4", captains[4].gamingMemberId)
      ).rejects.toBeInstanceOf(TeamCapacityReachedError);

      const accepted = await repo.getCompetitionTeams(ctx.competitionId);
      expect(accepted.filter((t) => t.status === "ACCEPTED")).toHaveLength(4);
    });

    it("a fifth team accepted via one path is refused via the OTHER path too — ADD_COMPETITION_TEAM and DECIDE_COMPETITION_TEAM share the same capacity count", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const organizerCaptains = await Promise.all([1, 2, 3].map((i) => createRealGamingMember(`Mixed Cap ${i}`)));
      for (let i = 0; i < 3; i++) {
        await addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, `Mixed Team ${i}`, organizerCaptains[i].gamingMemberId);
      }
      const proposer = await registeredMember(ctx.competitionId, "Mixed Proposer");
      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Mixed Proposed Team", proposer.gamingMemberId);
      const decision = await decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "APPROVE", null);
      expect(decision.status).toBe("ACCEPTED"); // 4th accepted team, via the proposal path

      const fifthCaptain = await createRealGamingMember("Mixed Cap 5");
      await expect(
        addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, "Mixed Team 3", fifthCaptain.gamingMemberId)
      ).rejects.toBeInstanceOf(TeamCapacityReachedError);
    });
  });

  describe("team proposal, decision, and atomic captain/membership confirmation", () => {
    it("a registered member may propose a team while registration is open; it starts PENDING_ORGANIZER_APPROVAL and consumes no accepted slot", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const member = await registeredMember(ctx.competitionId, "Proposer");

      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Proposed United", member.gamingMemberId);
      expect(proposal.status).toBe("PENDING_ORGANIZER_APPROVAL");

      const teams = await repo.getCompetitionTeams(ctx.competitionId);
      const row = teams.find((t) => t.competitionTeamId === proposal.competitionTeamId)!;
      expect(row.status).toBe("PENDING_ORGANIZER_APPROVAL");
      expect(row.provenance).toBe("MEMBER_PROPOSED");
      expect(row.captainGamingMemberId).toBe(member.gamingMemberId);

      const membership = await repo.getMyTeamMembership(ctx.competitionId, member.gamingMemberId);
      expect(membership).toBeNull(); // no membership yet — only organizer acceptance confirms it
    });

    it("proposing without registering first fails with CompetitionRegistrationRequiredError", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const unregistered = await createRealGamingMember("Unregistered");
      await expect(proposeCompetitionTeam(repo, ctx.competitionId, "No Registration FC", unregistered.gamingMemberId)).rejects.toBeInstanceOf(CompetitionRegistrationRequiredError);
    });

    it("proposing outside TEAM_REGISTRATION_OPEN fails with TeamRegistrationNotOpenError", async () => {
      const organizer = await createRealGamingMember("Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Draft Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);
      const member = await createRealGamingMember("Eager Member");
      await expect(proposeCompetitionTeam(repo, competition.competitionId, "Too Early FC", member.gamingMemberId)).rejects.toBeInstanceOf(TeamRegistrationNotOpenError);
    });

    it("a duplicate team name (case/whitespace normalized) is rejected — but rejected history does not block a later proposal reusing the same normalized name", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const first = await registeredMember(ctx.competitionId, "First Proposer");
      const second = await registeredMember(ctx.competitionId, "Second Proposer");
      const third = await registeredMember(ctx.competitionId, "Third Proposer");

      await proposeCompetitionTeam(repo, ctx.competitionId, "United FC", first.gamingMemberId);
      await expect(proposeCompetitionTeam(repo, ctx.competitionId, "  united fc  ", second.gamingMemberId)).rejects.toBeInstanceOf(DuplicateTeamNameError);

      // Reject the first, freeing the normalized name for reuse.
      const teams = await repo.getCompetitionTeams(ctx.competitionId);
      const firstTeam = teams.find((t) => t.captainGamingMemberId === first.gamingMemberId)!;
      await decideCompetitionTeam(repo, firstTeam.competitionTeamId, ctx.organizerId, "REJECT", "Duplicate submission.");

      const reproposed = await proposeCompetitionTeam(repo, ctx.competitionId, "United FC", third.gamingMemberId);
      expect(reproposed.status).toBe("PENDING_ORGANIZER_APPROVAL");
    });

    it("a member already holding a confirmed team membership cannot propose a second team", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const captain = await registeredMember(ctx.competitionId, "Captain");
      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Team One", captain.gamingMemberId);
      await decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "APPROVE", null);

      await expect(proposeCompetitionTeam(repo, ctx.competitionId, "Team Two", captain.gamingMemberId)).rejects.toBeInstanceOf(AlreadyTeamMemberError);
    });

    it("a member already holding an active (pending or accepted) captaincy cannot propose a second team", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const captain = await registeredMember(ctx.competitionId, "Captain");
      await proposeCompetitionTeam(repo, ctx.competitionId, "Team One", captain.gamingMemberId);

      await expect(proposeCompetitionTeam(repo, ctx.competitionId, "Team Two", captain.gamingMemberId)).rejects.toBeInstanceOf(AlreadyCaptainOrMemberError);
    });

    it("organizer acceptance atomically confirms the proposer as captain AND creates exactly one team membership — no separate join-request or approval step", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Proposer");
      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Atomic FC", proposer.gamingMemberId);

      const decision = await decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "APPROVE", null);
      expect(decision.status).toBe("ACCEPTED");
      expect(decision.competitionTeamMembershipId).not.toBeNull();

      const team = await repo.getCompetitionTeamById(proposal.competitionTeamId);
      expect(team!.status).toBe("ACCEPTED");
      expect(team!.captainGamingMemberId).toBe(proposer.gamingMemberId);

      const membership = await repo.getMyTeamMembership(ctx.competitionId, proposer.gamingMemberId);
      expect(membership).not.toBeNull();
      expect(membership!.competitionTeamId).toBe(proposal.competitionTeamId);
      expect(membership!.approvedByGamingMemberId).toBe(ctx.organizerId);
    });

    it("the creator never requests entry to their own team, and is never separately approved — request-join against their OWN pending team fails as TEAM_NOT_ACCEPTED, and once accepted their membership already exists so a self-request would fail as ALREADY_TEAM_MEMBER", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Proposer");
      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Self Proof FC", proposer.gamingMemberId);

      // While pending: cannot request-join at all (team not accepted yet).
      await expect(requestJoinTeam(repo, ctx.competitionId, proposal.competitionTeamId, proposer.gamingMemberId)).rejects.toBeInstanceOf(TeamNotAcceptedError);

      await decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "APPROVE", null);

      // Once accepted, the proposer already has a membership from acceptance itself.
      await expect(requestJoinTeam(repo, ctx.competitionId, proposal.competitionTeamId, proposer.gamingMemberId)).rejects.toBeInstanceOf(AlreadyTeamMemberError);
    });

    it("rejecting a team proposal requires a reason, and retains the row (never deleted) with that reason attached", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Proposer");
      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Rejected FC", proposer.gamingMemberId);

      await expect(decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "REJECT", "")).rejects.toBeInstanceOf(ReasonRequiredError);

      const decision = await decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "REJECT", "Roster incomplete.");
      expect(decision.status).toBe("REJECTED");

      const team = await repo.getCompetitionTeamById(proposal.competitionTeamId);
      expect(team).not.toBeNull(); // retained, never deleted
      expect(team!.status).toBe("REJECTED");
      expect(team!.rejectionReason).toBe("Roster incomplete.");
    });

    it("rejection and resubmission — a rejected proposer may propose a brand-new team; the original rejected row is untouched", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Proposer");
      const first = await proposeCompetitionTeam(repo, ctx.competitionId, "First Attempt", proposer.gamingMemberId);
      await decideCompetitionTeam(repo, first.competitionTeamId, ctx.organizerId, "REJECT", "Not ready.");

      const second = await proposeCompetitionTeam(repo, ctx.competitionId, "Second Attempt", proposer.gamingMemberId);
      expect(second.competitionTeamId).not.toBe(first.competitionTeamId);

      const firstStillRejected = await repo.getCompetitionTeamById(first.competitionTeamId);
      expect(firstStillRejected!.status).toBe("REJECTED");
      expect(firstStillRejected!.rejectionReason).toBe("Not ready.");
    });

    it("DECIDE_COMPETITION_TEAM is idempotent for a repeated identical decision, but rejects a conflicting re-decision", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Proposer");
      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Idempotent FC", proposer.gamingMemberId);

      const first = await decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "APPROVE", null);
      const second = await decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "APPROVE", null);
      expect(second.competitionTeamMembershipId).toBe(first.competitionTeamMembershipId);
      expect(second.decidedAt).toBe(first.decidedAt);

      await expect(decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "REJECT", "changed my mind")).rejects.toBeInstanceOf(TeamDecisionAlreadyMadeError);
    });

    it("acceptance is hard-capped at four — a fifth ACCEPT attempt fails with TeamCapacityReachedError, and the rejected fifth team's own row is untouched", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposers = await Promise.all([1, 2, 3, 4, 5].map((i) => registeredMember(ctx.competitionId, `Proposer ${i}`)));
      const proposals = [];
      for (let i = 0; i < 5; i++) {
        proposals.push(await proposeCompetitionTeam(repo, ctx.competitionId, `Team ${i}`, proposers[i].gamingMemberId));
      }
      for (let i = 0; i < 4; i++) {
        const decision = await decideCompetitionTeam(repo, proposals[i].competitionTeamId, ctx.organizerId, "APPROVE", null);
        expect(decision.status).toBe("ACCEPTED");
      }
      await expect(decideCompetitionTeam(repo, proposals[4].competitionTeamId, ctx.organizerId, "APPROVE", null)).rejects.toBeInstanceOf(TeamCapacityReachedError);

      const fifthTeam = await repo.getCompetitionTeamById(proposals[4].competitionTeamId);
      expect(fifthTeam!.status).toBe("PENDING_ORGANIZER_APPROVAL"); // untouched — organizer may still explicitly reject it later
    });
  });

  describe("captaincy and membership exclusivity across proposal and join-request paths", () => {
    it("a member holding an active captaincy (pending or accepted) cannot be approved into another team via join-request", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const captain = await registeredMember(ctx.competitionId, "Captain");
      await proposeCompetitionTeam(repo, ctx.competitionId, "Own Team", captain.gamingMemberId);

      const otherProposer = await registeredMember(ctx.competitionId, "Other Proposer");
      const otherTeam = await proposeCompetitionTeam(repo, ctx.competitionId, "Other Team", otherProposer.gamingMemberId);
      await decideCompetitionTeam(repo, otherTeam.competitionTeamId, ctx.organizerId, "APPROVE", null);

      // The early, friendly rejection at request time (captain already holds an active role).
      await expect(requestJoinTeam(repo, ctx.competitionId, otherTeam.competitionTeamId, captain.gamingMemberId)).rejects.toBeInstanceOf(AlreadyCaptainOrMemberError);
    });

    it("a confirmed team member cannot also propose a team (the reverse exclusivity direction) — reported as AlreadyTeamMemberError, the more precise of the two exclusivity errors for a MEMBER (as opposed to a captain)", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const captain = await registeredMember(ctx.competitionId, "Captain");
      const team = await proposeCompetitionTeam(repo, ctx.competitionId, "Home Team", captain.gamingMemberId);
      await decideCompetitionTeam(repo, team.competitionTeamId, ctx.organizerId, "APPROVE", null);

      const joiner = await registeredMember(ctx.competitionId, "Joiner");
      const joinRequest = await requestJoinTeam(repo, ctx.competitionId, team.competitionTeamId, joiner.gamingMemberId);
      await decideJoinRequest(repo, joinRequest.competitionJoinRequestId, captain.gamingMemberId, "APPROVE", false);

      await expect(proposeCompetitionTeam(repo, ctx.competitionId, "Second Team", joiner.gamingMemberId)).rejects.toBeInstanceOf(AlreadyTeamMemberError);
    });

    it("request-join against a PENDING_ORGANIZER_APPROVAL team fails with TeamNotAcceptedError — an invitation opened before acceptance cannot be used to join", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Proposer");
      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Still Pending FC", proposer.gamingMemberId);
      const wouldBeJoiner = await registeredMember(ctx.competitionId, "Would-be Joiner");

      await expect(requestJoinTeam(repo, ctx.competitionId, proposal.competitionTeamId, wouldBeJoiner.gamingMemberId)).rejects.toBeInstanceOf(TeamNotAcceptedError);
    });

    it("request-join against a REJECTED team also fails with TeamNotAcceptedError", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Proposer");
      const proposal = await proposeCompetitionTeam(repo, ctx.competitionId, "Doomed FC", proposer.gamingMemberId);
      await decideCompetitionTeam(repo, proposal.competitionTeamId, ctx.organizerId, "REJECT", "Not viable.");
      const wouldBeJoiner = await registeredMember(ctx.competitionId, "Would-be Joiner");

      await expect(requestJoinTeam(repo, ctx.competitionId, proposal.competitionTeamId, wouldBeJoiner.gamingMemberId)).rejects.toBeInstanceOf(TeamNotAcceptedError);
    });
  });

  describe("concurrency — real Postgres, not merely an application precheck", () => {
    it("concurrent fifth-team accept attempts cannot produce five accepted teams — the advisory lock plus the recount serializes them correctly", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposers = await Promise.all([1, 2, 3, 4, 5].map((i) => registeredMember(ctx.competitionId, `Racer ${i}`)));
      const proposals = [];
      for (let i = 0; i < 5; i++) {
        proposals.push(await proposeCompetitionTeam(repo, ctx.competitionId, `Racer Team ${i}`, proposers[i].gamingMemberId));
      }
      // Accept the first three sequentially, then race the last two for the final slot.
      for (let i = 0; i < 3; i++) {
        await decideCompetitionTeam(repo, proposals[i].competitionTeamId, ctx.organizerId, "APPROVE", null);
      }
      const results = await Promise.allSettled([
        decideCompetitionTeam(repo, proposals[3].competitionTeamId, ctx.organizerId, "APPROVE", null),
        decideCompetitionTeam(repo, proposals[4].competitionTeamId, ctx.organizerId, "APPROVE", null),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(TeamCapacityReachedError);

      const teams = await repo.getCompetitionTeams(ctx.competitionId);
      expect(teams.filter((t) => t.status === "ACCEPTED")).toHaveLength(4);
    });

    it("concurrent duplicate-normalized-name proposals produce at most one active (non-rejected) proposal", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposerA = await registeredMember(ctx.competitionId, "Proposer A");
      const proposerB = await registeredMember(ctx.competitionId, "Proposer B");

      const results = await Promise.allSettled([
        proposeCompetitionTeam(repo, ctx.competitionId, "Race Condition FC", proposerA.gamingMemberId),
        proposeCompetitionTeam(repo, ctx.competitionId, "race condition fc", proposerB.gamingMemberId),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(DuplicateTeamNameError);

      const teams = await repo.getCompetitionTeams(ctx.competitionId);
      expect(teams.filter((t) => t.status !== "REJECTED")).toHaveLength(1);
    });

    it("a proposal race and a membership-approval race for the SAME member cannot place them across conflicting teams", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const contested = await registeredMember(ctx.competitionId, "Contested Member");
      const otherProposer = await registeredMember(ctx.competitionId, "Other Proposer");
      const otherTeam = await proposeCompetitionTeam(repo, ctx.competitionId, "Other Team", otherProposer.gamingMemberId);
      await decideCompetitionTeam(repo, otherTeam.competitionTeamId, ctx.organizerId, "APPROVE", null);
      const joinRequest = await requestJoinTeam(repo, ctx.competitionId, otherTeam.competitionTeamId, contested.gamingMemberId);

      // Race: the contested member's own team proposal vs. the captain approving their join request into a DIFFERENT team.
      const results = await Promise.allSettled([
        proposeCompetitionTeam(repo, ctx.competitionId, "Contested Team", contested.gamingMemberId),
        decideJoinRequest(repo, joinRequest.competitionJoinRequestId, otherProposer.gamingMemberId, "APPROVE", false),
      ]);
      const fulfilledCount = results.filter((r) => r.status === "fulfilled").length;
      expect(fulfilledCount).toBe(1); // exactly one of the two conflicting outcomes wins

      const membership = await repo.getMyTeamMembership(ctx.competitionId, contested.gamingMemberId);
      const proposedTeams = (await repo.getCompetitionTeams(ctx.competitionId)).filter((t) => t.captainGamingMemberId === contested.gamingMemberId);
      // Never both: a confirmed membership on one team AND an active captaincy proposal on another.
      expect(membership !== null && proposedTeams.some((t) => t.status !== "REJECTED")).toBe(false);
    });
  });

  describe("organizer-created teams migrate/insert truthfully", () => {
    it("an organizer-created team is ACCEPTED/ORGANIZER_CREATED from the moment it is created, and ADD_COMPETITION_TEAM still works from TEAM_REGISTRATION_OPEN (not only DRAFT)", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const captain = await createRealGamingMember("Organizer-Assigned Captain");
      const team = await addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, "Organizer Team", captain.gamingMemberId);

      const row = await repo.getCompetitionTeamById(team.competitionTeamId);
      expect(row!.status).toBe("ACCEPTED");
      expect(row!.provenance).toBe("ORGANIZER_CREATED");
    });

    it("an organizer cannot assign the same captain to two teams in the same competition (the shared one-active-captaincy index applies to organizer-created teams too)", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const sharedCaptain = await createRealGamingMember("Double-Booked Captain");
      await addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, "Team One", sharedCaptain.gamingMemberId);

      await expect(addCompetitionTeam(repo, ctx.competitionId, ctx.organizerId, "Team Two", sharedCaptain.gamingMemberId)).rejects.toBeInstanceOf(AlreadyCaptainOrMemberError);
    });
  });
});

describe("Opaque public_code resolution and incomplete-competition cancellation (UG-CR-GATE-081 Phase 3A/3E)", () => {
  describe("public_code assignment and resolution", () => {
    it("createCompetition, addCompetitionTeam, and proposeCompetitionTeam each persist a real, non-empty, non-uuid-shaped public_code distinct from the row's own primary key", async () => {
      const organizer = await createRealGamingMember("Code Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Code Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);

      const competitionRow = await repo.getCompetitionById(competition.competitionId);
      expect(competitionRow!.publicCode).toBeTruthy();
      expect(competitionRow!.publicCode).not.toBe(competition.competitionId);
      // Never a UUID shape — a cosmetic transform of the real id is exactly
      // what this gate forbids.
      expect(competitionRow!.publicCode).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

      const captain = await createRealGamingMember("Code Captain");
      const addedTeam = await addCompetitionTeam(repo, competition.competitionId, organizer.gamingMemberId, "Code Team", captain.gamingMemberId);
      const teamRow = await repo.getCompetitionTeamById(addedTeam.competitionTeamId);
      expect(teamRow!.publicCode).toBeTruthy();
      expect(teamRow!.publicCode).not.toBe(addedTeam.competitionTeamId);
      expect(teamRow!.publicCode).not.toBe(competitionRow!.publicCode);
    });

    it("two competitions never collide on public_code (the unique index is real, not just a TypeScript-level assumption)", async () => {
      const organizer = await createRealGamingMember("Code Organizer 2");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const a = await createCompetition(repo, organizer.gamingMemberId, `Code Cup A ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      const b = await createCompetition(repo, organizer.gamingMemberId, `Code Cup B ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(a.competitionId, b.competitionId);

      const rowA = await repo.getCompetitionById(a.competitionId);
      const rowB = await repo.getCompetitionById(b.competitionId);
      expect(rowA!.publicCode).not.toBe(rowB!.publicCode);
    });

    it("resolveCompetitionByPublicCode round-trips to the exact real competitionId", async () => {
      const organizer = await createRealGamingMember("Resolve Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Resolve Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);
      const row = await repo.getCompetitionById(competition.competitionId);

      const resolved = await resolveCompetitionByPublicCode(repo, row!.publicCode);

      expect(resolved.competitionId).toBe(competition.competitionId);
    });

    it("an unknown public_code raises CompetitionNotFoundError — never a silent null or an empty success", async () => {
      await expect(resolveCompetitionByPublicCode(repo, "no-such-code-" + randomUUID())).rejects.toBeInstanceOf(CompetitionNotFoundError);
    });

    it("resolveCompetitionTeamByPublicCode round-trips to the exact real (competitionId, competitionTeamId) pair", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const member = await registeredMember(ctx.competitionId, "Resolve Captain");
      const proposed = await proposeCompetitionTeam(repo, ctx.competitionId, "Resolve Team", member.gamingMemberId);
      const competitionRow = await repo.getCompetitionById(ctx.competitionId);
      const teamRow = await repo.getCompetitionTeamById(proposed.competitionTeamId);

      const resolved = await resolveCompetitionTeamByPublicCode(repo, competitionRow!.publicCode, teamRow!.publicCode);

      expect(resolved).toEqual({ competitionId: ctx.competitionId, competitionTeamId: proposed.competitionTeamId });
    });

    it("a team public_code that is real but paired with the WRONG competition's public_code fails as not-found — codes are not independently valid, the pairing is checked", async () => {
      const ctxA = await setUpCompetitionForTeamRegistration();
      const ctxB = await setUpCompetitionForTeamRegistration();
      const memberA = await registeredMember(ctxA.competitionId, "Cross-Pair Captain");
      const proposed = await proposeCompetitionTeam(repo, ctxA.competitionId, "Cross-Pair Team", memberA.gamingMemberId);
      const competitionRowB = await repo.getCompetitionById(ctxB.competitionId);
      const teamRowA = await repo.getCompetitionTeamById(proposed.competitionTeamId);

      await expect(resolveCompetitionTeamByPublicCode(repo, competitionRowB!.publicCode, teamRowA!.publicCode)).rejects.toBeInstanceOf(CompetitionTeamNotFoundError);
    });

    it("an opaque code alone cannot bypass authorization — resolving a code only yields the real id; every subsequent write still independently re-enforces its own organizer/captain/membership checks exactly as if the real id had been used directly", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const competitionRow = await repo.getCompetitionById(ctx.competitionId);
      const resolved = await resolveCompetitionByPublicCode(repo, competitionRow!.publicCode);
      const impostor = await createRealGamingMember("Not The Organizer");

      // Knowing the public_code (and therefore the resolved real id)
      // grants nothing: an organizer-only action still fails for anyone
      // who isn't that competition's real organizer.
      await expect(closeTeamRegistration(repo, resolved.competitionId, impostor.gamingMemberId)).rejects.toBeInstanceOf(CompetitionAccessDeniedError);
    });
  });

  describe("cancel_incomplete_competition_atomically", () => {
    it("the organizer can cancel a DRAFT competition with a reason, and the result is truthful and terminal", async () => {
      const organizer = await createRealGamingMember("Cancel Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Cancel Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);

      const result = await cancelCompetition(repo, competition.competitionId, organizer.gamingMemberId, "Not enough interest from players");

      expect(result.state).toBe("CANCELLED_WITHOUT_CHAMPION");
      expect(result.cancelledReason).toBe("Not enough interest from players");
      expect(result.alreadyCancelled).toBe(false);

      const row = await repo.getCompetitionById(competition.competitionId);
      expect(row!.state).toBe("CANCELLED_WITHOUT_CHAMPION");
      expect(row!.cancelledReason).toBe("Not enough interest from players");
    });

    it("the organizer can cancel a TEAM_REGISTRATION_OPEN competition", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const result = await cancelCompetition(repo, ctx.competitionId, ctx.organizerId, "Venue fell through");
      expect(result.state).toBe("CANCELLED_WITHOUT_CHAMPION");
    });

    it("a non-organizer cannot cancel someone else's competition", async () => {
      const organizer = await createRealGamingMember("Real Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Protected Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);
      const impostor = await createRealGamingMember("Impostor");

      await expect(cancelCompetition(repo, competition.competitionId, impostor.gamingMemberId, "x")).rejects.toBeInstanceOf(CompetitionAccessDeniedError);

      const row = await repo.getCompetitionById(competition.competitionId);
      expect(row!.state).toBe("DRAFT");
    });

    it("an empty reason is rejected with ReasonRequiredError, and nothing changes", async () => {
      const organizer = await createRealGamingMember("Reason Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Reason Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);

      await expect(cancelCompetition(repo, competition.competitionId, organizer.gamingMemberId, "")).rejects.toBeInstanceOf(ReasonRequiredError);

      const row = await repo.getCompetitionById(competition.competitionId);
      expect(row!.state).toBe("DRAFT");
    });

    it("is idempotent: cancelling an already-cancelled competition again returns the same cancellation truthfully rather than erroring", async () => {
      const organizer = await createRealGamingMember("Idempotent Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Idempotent Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);

      const first = await cancelCompetition(repo, competition.competitionId, organizer.gamingMemberId, "First reason");
      const second = await cancelCompetition(repo, competition.competitionId, organizer.gamingMemberId, "A different reason this time");

      expect(first.alreadyCancelled).toBe(false);
      expect(second.alreadyCancelled).toBe(true);
      // The idempotent replay never overwrites the original reason with
      // whatever a later caller happened to pass.
      expect(second.cancelledReason).toBe("First reason");
    });

    it("a PUBLISHED competition cannot be cancelled this way — CompetitionNotCancellableError, and the existing fixture-void cascade remains the only path for a published competition", async () => {
      const ctx = await setUpCompetitionWith4Teams();
      const teams = await repo.getCompetitionTeams(ctx.competitionId);
      const now = new Date();
      await publishCompetition(
        repo, ctx.competitionId, ctx.organizerId,
        teams[0].competitionTeamId, teams[1].competitionTeamId, teams[2].competitionTeamId, teams[3].competitionTeamId,
        new Date(now.getTime() + 3600_000).toISOString(), new Date(now.getTime() + 7200_000).toISOString(), new Date(now.getTime() + 10800_000).toISOString()
      );

      await expect(cancelCompetition(repo, ctx.competitionId, ctx.organizerId, "Too late now")).rejects.toBeInstanceOf(CompetitionNotCancellableError);

      const row = await repo.getCompetitionById(ctx.competitionId);
      expect(row!.state).toBe("PUBLISHED");
    });

    it("once cancelled, the competition's own pre-existing state guards block every later write — team registration cannot be (re)opened on a cancelled competition", async () => {
      const organizer = await createRealGamingMember("Blocked Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Blocked Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);
      await cancelCompetition(repo, competition.competitionId, organizer.gamingMemberId, "Cancelled before registration");

      await expect(openTeamRegistration(repo, competition.competitionId, organizer.gamingMemberId)).rejects.toBeInstanceOf(CompetitionNotDraftError);
    });

    it("a cancelled competition cannot accept a new member registration", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      await cancelCompetition(repo, ctx.competitionId, ctx.organizerId, "Cancelled mid-registration");
      const member = await createRealGamingMember("Late Registrant");

      await expect(registerForCompetition(repo, ctx.competitionId, member.gamingMemberId, true)).rejects.toBeInstanceOf(CompetitionNotPublishedError);
    });

    it("a cancelled competition cannot accept a new team proposal", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const member = await registeredMember(ctx.competitionId, "Late Proposer");
      await cancelCompetition(repo, ctx.competitionId, ctx.organizerId, "Cancelled mid-registration");

      await expect(proposeCompetitionTeam(repo, ctx.competitionId, "Too Late Team", member.gamingMemberId)).rejects.toBeInstanceOf(TeamRegistrationNotOpenError);
    });
  });
});

async function setUpCancelledPublishedCompetition(options: { appointScorekeeperToSemifinal1?: string } = {}) {
  const ctx = await setUpCompetitionWith4Teams();
  const published = await publishDefault(ctx.competitionId, ctx.organizerId, ctx.teams);
  // UG-CR-GATE-089: appointment is refused once the competition is cancelled, so a
  // test that needs an AUTHORIZED scorekeeper must appoint before the void below.
  if (options.appointScorekeeperToSemifinal1) {
    await appointScorekeeper(repo, published.semifinal1FixtureId, ctx.organizerId, options.appointScorekeeperToSemifinal1);
  }
  // Voiding ANY of the three required knockout fixtures cascades the
  // WHOLE competition to CANCELLED_WITHOUT_CHAMPION (the pre-existing
  // void_competition_fixture_atomically behavior) — semifinal1 itself is
  // deliberately left untouched (still SCHEDULED) so every guard test
  // below targets a fixture that has nothing wrong with it except that
  // its competition has, in the meantime, been cancelled via a SIBLING
  // fixture's void.
  await voidFixture(repo, published.semifinal2FixtureId, ctx.organizerId, "Voiding semifinal 2 to reach CANCELLED_WITHOUT_CHAMPION for guard testing");
  return { ...ctx, published };
}

describe("UG-CR-GATE-082 corrections (UG-CR-REV-053)", () => {
  describe("#1/#2 — one canonical public_code shape, produced by both the old and the new RPC signatures", () => {
    it("the OLD (pre-GATE-081) create_competition_atomically signature still succeeds against the migrated schema and produces a code matching the exact client-validated shape", async () => {
      const organizer = await createRealGamingMember("Legacy Shape Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const { data, error } = await cleanupClient.rpc("create_competition_atomically", {
        p_organizer_gaming_member_id: organizer.gamingMemberId,
        p_name: `Legacy Cup ${randomUUID().slice(0, 8)}`,
        p_activity_key: "SOCCER_5V5",
      });
      expect(error).toBeNull();
      const competitionId = data![0].competition_id as string;
      createdCompetitionIds.push(competitionId);

      const row = await repo.getCompetitionById(competitionId);
      // The exact PUBLIC_CODE_PATTERN public/competitionsIntent.js
      // enforces client-side — a row the OLD signature inserted (relying
      // entirely on the column DEFAULT, exactly like a pre-existing,
      // never-migrated row would) must be indistinguishable in shape
      // from one the NEW signature inserted explicitly.
      expect(row!.publicCode).toMatch(/^[A-Za-z0-9_-]{22}$/);
    });

    it("the OLD (pre-GATE-081) add_competition_team_atomically signature still succeeds and produces a code matching the exact client-validated shape", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const captain = await createRealGamingMember("Legacy Captain");
      const { data, error } = await cleanupClient.rpc("add_competition_team_atomically", {
        p_competition_id: ctx.competitionId,
        p_organizer_gaming_member_id: ctx.organizerId,
        p_name: `Legacy Team ${randomUUID().slice(0, 6)}`,
        p_captain_gaming_member_id: captain.gamingMemberId,
      });
      expect(error).toBeNull();
      const teamId = data![0].competition_team_id as string;

      const teamRow = await repo.getCompetitionTeamById(teamId);
      expect(teamRow!.publicCode).toMatch(/^[A-Za-z0-9_-]{22}$/);
    });

    it("the OLD (pre-GATE-081) propose_competition_team_atomically signature still succeeds and produces a code matching the exact client-validated shape", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const member = await registeredMember(ctx.competitionId, "Legacy Proposer");
      const { data, error } = await cleanupClient.rpc("propose_competition_team_atomically", {
        p_competition_id: ctx.competitionId,
        p_name: `Legacy Proposed ${randomUUID().slice(0, 6)}`,
        p_proposing_gaming_member_id: member.gamingMemberId,
      });
      expect(error).toBeNull();
      const teamId = data![0].competition_team_id as string;

      const teamRow = await repo.getCompetitionTeamById(teamId);
      expect(teamRow!.publicCode).toMatch(/^[A-Za-z0-9_-]{22}$/);
    });

    it("a code produced by the OLD signature resolves through resolveCompetitionByPublicCode exactly like a new-signature code — proving a pre-existing row's link works through the real browser validation rule, end to end", async () => {
      const organizer = await createRealGamingMember("Legacy Resolve Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const { data, error } = await cleanupClient.rpc("create_competition_atomically", {
        p_organizer_gaming_member_id: organizer.gamingMemberId,
        p_name: `Legacy Resolve Cup ${randomUUID().slice(0, 8)}`,
        p_activity_key: "SOCCER_5V5",
      });
      expect(error).toBeNull();
      const competitionId = data![0].competition_id as string;
      createdCompetitionIds.push(competitionId);
      const row = await repo.getCompetitionById(competitionId);

      const resolved = await resolveCompetitionByPublicCode(repo, row!.publicCode);
      expect(resolved.competitionId).toBe(competitionId);
    });
  });

  describe("#3 — cancellation is genuinely audited", () => {
    it("cancelling records the actor and a timestamp on the competition row, and inserts exactly one immutable admin_audit_events row; idempotent replay creates no duplicate event", async () => {
      const organizer = await createRealGamingMember("Audit Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Audit Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);

      await cancelCompetition(repo, competition.competitionId, organizer.gamingMemberId, "Audit trail check");

      const { data: compRow, error: compErr } = await cleanupClient
        .from("competitions")
        .select("cancelled_by_gaming_member_id, cancelled_at")
        .eq("competition_id", competition.competitionId)
        .single();
      expect(compErr).toBeNull();
      expect(compRow!.cancelled_by_gaming_member_id).toBe(organizer.gamingMemberId);
      expect(compRow!.cancelled_at).toBeTruthy();

      const { data: events, error: eventsErr } = await cleanupClient
        .from("admin_audit_events")
        .select("*")
        .eq("target_type", "competitions")
        .eq("target_id", competition.competitionId);
      expect(eventsErr).toBeNull();
      expect(events).toHaveLength(1);
      expect(events![0].action_type).toBe("CANCEL_INCOMPLETE_COMPETITION");
      expect(events![0].actor_kind).toBe("GAMING_MEMBER");
      expect(events![0].actor_id).toBe(organizer.gamingMemberId);
      expect(events![0].outcome).toBe("SUCCESS");
      expect(events![0].reason).toBe("Audit trail check");
      expect(events![0].occurred_at).toBeTruthy();

      // Idempotent replay — a second cancel call on the same competition
      // must not insert a second audit event, and must not touch the
      // first event's own recorded reason.
      await cancelCompetition(repo, competition.competitionId, organizer.gamingMemberId, "A different reason on replay");
      const { data: eventsAfterReplay } = await cleanupClient
        .from("admin_audit_events")
        .select("*")
        .eq("target_type", "competitions")
        .eq("target_id", competition.competitionId);
      expect(eventsAfterReplay).toHaveLength(1);
      expect(eventsAfterReplay![0].reason).toBe("Audit trail check");
    });
  });

  describe("#3 — comprehensive post-cancellation write denial", () => {
    it("a pending team proposal can no longer be approved or rejected once its competition is cancelled", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Guard Proposer");
      const proposed = await proposeCompetitionTeam(repo, ctx.competitionId, "Guard Pending Team", proposer.gamingMemberId);
      await cancelCompetition(repo, ctx.competitionId, ctx.organizerId, "Cancelled with a pending team decision outstanding");

      await expect(decideCompetitionTeam(repo, proposed.competitionTeamId, ctx.organizerId, "APPROVE", null)).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("a new join request can no longer be created once its competition is cancelled, even against an already-accepted team", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Guard Team Captain");
      const proposed = await proposeCompetitionTeam(repo, ctx.competitionId, "Guard Accepted Team", proposer.gamingMemberId);
      await decideCompetitionTeam(repo, proposed.competitionTeamId, ctx.organizerId, "APPROVE", null);
      const wouldBeJoiner = await registeredMember(ctx.competitionId, "Guard Would-Be Joiner");
      await cancelCompetition(repo, ctx.competitionId, ctx.organizerId, "Cancelled before any join request");

      await expect(requestJoinTeam(repo, ctx.competitionId, proposed.competitionTeamId, wouldBeJoiner.gamingMemberId)).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("an existing REQUESTED join request can no longer be decided once its competition is cancelled", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Guard Captain 2");
      const proposed = await proposeCompetitionTeam(repo, ctx.competitionId, "Guard Team 2", proposer.gamingMemberId);
      await decideCompetitionTeam(repo, proposed.competitionTeamId, ctx.organizerId, "APPROVE", null);
      const joiner = await registeredMember(ctx.competitionId, "Guard Joiner 2");
      const joinRequest = await requestJoinTeam(repo, ctx.competitionId, proposed.competitionTeamId, joiner.gamingMemberId);
      await cancelCompetition(repo, ctx.competitionId, ctx.organizerId, "Cancelled with a pending join decision outstanding");

      await expect(decideJoinRequest(repo, joinRequest.competitionJoinRequestId, proposer.gamingMemberId, "APPROVE", false)).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("an organizer can no longer override an already-rejected join request once the competition is cancelled", async () => {
      const ctx = await setUpCompetitionForTeamRegistration();
      const proposer = await registeredMember(ctx.competitionId, "Guard Captain 3");
      const proposed = await proposeCompetitionTeam(repo, ctx.competitionId, "Guard Team 3", proposer.gamingMemberId);
      await decideCompetitionTeam(repo, proposed.competitionTeamId, ctx.organizerId, "APPROVE", null);
      const joiner = await registeredMember(ctx.competitionId, "Guard Joiner 3");
      const joinRequest = await requestJoinTeam(repo, ctx.competitionId, proposed.competitionTeamId, joiner.gamingMemberId);
      await decideJoinRequest(repo, joinRequest.competitionJoinRequestId, proposer.gamingMemberId, "REJECT", false);
      await cancelCompetition(repo, ctx.competitionId, ctx.organizerId, "Cancelled with a rejected join request outstanding");

      await expect(organizerReviewJoinRequest(repo, joinRequest.competitionJoinRequestId, ctx.organizerId, "APPROVE", "Override after cancellation")).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("declareRoster is denied once the competition is cancelled via a sibling fixture's void, even though the targeted fixture itself is untouched", async () => {
      const { teams, published } = await setUpCancelledPublishedCompetition();
      await expect(
        declareRoster(repo, published.semifinal1FixtureId, teams[0].competitionTeamId, teams[0].captainId, false, null, [teams[0].captainId])
      ).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("checkIn is denied once the competition is cancelled", async () => {
      const { teams, published } = await setUpCancelledPublishedCompetition();
      await expect(checkIn(repo, published.semifinal1FixtureId, teams[0].captainId)).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("appointScorekeeper is denied once the competition is cancelled", async () => {
      const { organizerId, published } = await setUpCancelledPublishedCompetition();
      const candidate = await createRealGamingMember("Guard Scorekeeper Candidate");
      await expect(appointScorekeeper(repo, published.semifinal1FixtureId, organizerId, candidate.gamingMemberId)).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("submitFixtureEvidence is denied once the competition is cancelled", async () => {
      // UG-CR-GATE-089: this used to call with a member who was NEVER appointed, and reached the cancellation
      // guard only because the scorekeeper check failed open on a NULL comparison. The scorekeeper is now really
      // appointed (before the cancellation), so the cancellation guard is exercised for an AUTHORIZED caller.
      const scorekeeper = await createRealGamingMember("Guard Evidence Scorekeeper");
      const { published } = await setUpCancelledPublishedCompetition({ appointScorekeeperToSemifinal1: scorekeeper.gamingMemberId });
      await expect(
        submitFixtureEvidence(repo, published.semifinal1FixtureId, scorekeeper.gamingMemberId, 1, 0, [], [], [], null)
      ).rejects.toBeInstanceOf(CompetitionCancelledError);
      // A caller who was never appointed is stopped at the authorization boundary, not by the lifecycle check.
      const stranger = await createRealGamingMember("Guard Evidence Stranger");
      await expect(
        submitFixtureEvidence(repo, published.semifinal1FixtureId, stranger.gamingMemberId, 1, 0, [], [], [], null)
      ).rejects.toBeInstanceOf(CompetitionAccessDeniedError);
    });

    it("raiseDispute is denied once the competition is cancelled", async () => {
      const { published } = await setUpCancelledPublishedCompetition();
      const member = await createRealGamingMember("Guard Disputer");
      await expect(
        raiseDispute(repo, published.semifinal1FixtureId, member.gamingMemberId, "SCORE", randomUUID(), "Trying to dispute after cancellation")
      ).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("correctFixture is denied once the competition is cancelled", async () => {
      const { organizerId, published } = await setUpCancelledPublishedCompetition();
      await expect(
        correctFixture(repo, published.semifinal1FixtureId, organizerId, "Trying to correct after cancellation", 1, 0, [], [], null)
      ).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("finalizeFixture is denied once the competition is cancelled", async () => {
      const { organizerId, published } = await setUpCancelledPublishedCompetition();
      await expect(finalizeFixture(repo, published.semifinal1FixtureId, organizerId)).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("forfeitFixture is denied once the competition is cancelled", async () => {
      const { organizerId, teams, published } = await setUpCancelledPublishedCompetition();
      await expect(
        forfeitFixture(repo, published.semifinal1FixtureId, organizerId, teams[0].competitionTeamId, "Trying to forfeit after cancellation")
      ).rejects.toBeInstanceOf(CompetitionCancelledError);
    });

    it("voidFixture on a DIFFERENT fixture of the same competition is denied once the competition is already cancelled", async () => {
      const { organizerId, published } = await setUpCancelledPublishedCompetition();
      await expect(
        voidFixture(repo, published.semifinal1FixtureId, organizerId, "Trying to void a second fixture after cancellation")
      ).rejects.toBeInstanceOf(CompetitionCancelledError);
    });
  });
});

// UG-CR-GATE-083 Correction A (per UG-CR-REV-054 finding 1). Raw pg clients
// are used because supabase-js .rpc() auto-commits each call in its own
// transaction, which cannot hold a lock across two calls. The database URL
// is supplied explicitly through COMPETITIONS_LOCAL_DB_URL, is never read
// from .env.local, and must be a loopback Postgres URL.
const supabaseDbUrl = process.env.COMPETITIONS_LOCAL_DB_URL ?? "";
if (!/^postgresql:\/\/[^@]+@(127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(supabaseDbUrl)) {
  throw new Error("COMPETITIONS_LOCAL_DB_URL must be set to a loopback Postgres URL for serialization tests.");
}

async function connectRawDb(): Promise<Client> {
  const client = new Client({ connectionString: supabaseDbUrl, statement_timeout: 20000 });
  await client.connect();
  return client;
}

async function waitUntilBlockedOnLock(observer: Client, backendPid: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { rows } = await observer.query("select wait_event_type from pg_stat_activity where pid = $1", [backendPid]);
    if (rows[0]?.wait_event_type === "Lock") return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`backend ${backendPid} was never observed waiting on a lock`);
}

async function setUpDraftCompetitionForSerialization() {
  const organizer = await createRealGamingMember("Organizer");
  await grantOperationalAuthority(organizer.gamingMemberId);
  const competition = await createCompetition(repo, organizer.gamingMemberId, `Serialization Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
  createdCompetitionIds.push(competition.competitionId);
  // UG-CR-GATE-SSS-007: opening needs a plan, and these tests race the opening, so the draft carries one (the plan is saved before any lock is taken).
  await saveFixturePlan(competition.competitionId, organizer.gamingMemberId);
  return { organizerId: organizer.gamingMemberId, competitionId: competition.competitionId };
}

describe("UG-CR-GATE-083 corrections (UG-CR-REV-054 finding 1) — competition-scoped serialization", () => {
  describe("locking invariant — deterministic, no timing assumptions", () => {
    const serializationMigrations = readdirSync(path.join(process.cwd(), "supabase/migrations"))
      .filter((name) => /^20261005090\d{3}_add_serialization_lock_to_.*\.sql$/.test(name))
      .sort();

    it("exactly the twenty-two serialization migrations are present (twenty GATE-083 plus two GATE-084 legacy overloads)", () => {
      expect(serializationMigrations).toHaveLength(22);
    });

    for (const migrationName of serializationMigrations) {
      it(`${migrationName}: takes competition_scope before any row lock or write of the function body`, () => {
        const sql = readFileSync(path.join(process.cwd(), "supabase/migrations", migrationName), "utf8");
        const body = sql.slice(sql.indexOf("as $$"));
        const lockAt = body.indexOf("hashtext('competition_scope:'");
        expect(lockAt).toBeGreaterThan(-1);
        for (const marker of ["for update", "insert into", "\n  update "]) {
          const at = body.indexOf(marker);
          if (at !== -1) expect(lockAt).toBeLessThan(at);
        }
      });
    }

    it("a competition_scope lock held by another session blocks each competition-level mutation (live pg_advisory lock)", async () => {
      const { organizerId, competitionId } = await setUpDraftCompetitionForSerialization();
      const holder = await connectRawDb();
      const probe = await connectRawDb();
      try {
        await holder.query("begin");
        await holder.query("select pg_advisory_xact_lock(hashtext($1))", [`competition_scope:${competitionId}`]);

        const mutations: Array<[string, unknown[]]> = [
          ["select * from cancel_incomplete_competition_atomically($1, $2, $3)", [competitionId, organizerId, "probe"]],
          ["select * from open_team_registration_atomically($1, $2)", [competitionId, organizerId]],
          ["select * from close_team_registration_atomically($1, $2)", [competitionId, organizerId]],
          ["select * from add_competition_team_atomically($1, $2, $3, $4)", [competitionId, organizerId, "Probe Team", randomUUID()]],
          ["select * from propose_competition_team_atomically($1, $2, $3)", [competitionId, "Probe Proposal", randomUUID()]],
        ];
        for (const [sql, params] of mutations) {
          await probe.query("begin");
          await probe.query("set local lock_timeout = '150ms'");
          await expect(probe.query(sql, params)).rejects.toMatchObject({ code: "55P03" });
          await probe.query("rollback");
        }

        // Control: once the holder releases, the same call is no longer blocked by the lock.
        await holder.query("rollback");
        await probe.query("begin");
        await probe.query("set local lock_timeout = '2s'");
        await expect(probe.query(mutations[0][0], mutations[0][1])).resolves.toBeDefined();
        await probe.query("rollback");
      } finally {
        await holder.end().catch(() => undefined);
        await probe.end().catch(() => undefined);
      }
    });
  });

  describe("controlled concurrent cancellation-versus-mutation", () => {
    it("cancellation holds the lock first; a racing open blocks, then is rejected and never writes after cancellation", async () => {
      const { organizerId, competitionId } = await setUpDraftCompetitionForSerialization();
      const canceller = await connectRawDb();
      const opener = await connectRawDb();
      const observer = await connectRawDb();
      try {
        await canceller.query("begin");
        await canceller.query("select * from cancel_incomplete_competition_atomically($1, $2, $3)", [competitionId, organizerId, "Serialization test cancel"]);

        const openerPid = (await opener.query("select pg_backend_pid() as pid")).rows[0].pid as number;
        await opener.query("begin");
        const racingOpen = opener
          .query("select * from open_team_registration_atomically($1, $2)", [competitionId, organizerId])
          .then(() => ({ rejected: false as const, message: "" }), (err: Error) => ({ rejected: true as const, message: err.message }));

        await waitUntilBlockedOnLock(observer, openerPid);
        await canceller.query("commit");

        const outcome = await racingOpen;
        await opener.query("rollback");

        // open's own DRAFT check is the authoritative rejection here, matching the
        // accepted GATE-082 expectation for opening a cancelled competition.
        expect(outcome.rejected).toBe(true);
        expect(outcome.message).toContain("COMPETITION_NOT_DRAFT");
        const { rows } = await observer.query("select state, cancelled_reason from competitions where competition_id = $1", [competitionId]);
        expect(rows[0].state).toBe("CANCELLED_WITHOUT_CHAMPION");
        expect(rows[0].cancelled_reason).toBe("Serialization test cancel");
      } finally {
        await canceller.end().catch(() => undefined);
        await opener.end().catch(() => undefined);
        await observer.end().catch(() => undefined);
      }
    });

    it("a plain-read guard racing cancellation cannot commit a join request after cancellation (the REV-054 shape)", async () => {
      const organizer = await createRealGamingMember("Organizer");
      await grantOperationalAuthority(organizer.gamingMemberId);
      const competition = await createCompetition(repo, organizer.gamingMemberId, `Join Race Cup ${randomUUID().slice(0, 8)}`, "SOCCER_5V5");
      createdCompetitionIds.push(competition.competitionId);
      const captain = await createRealGamingMember("Race Captain");
      const team = await addCompetitionTeam(repo, competition.competitionId, organizer.gamingMemberId, "Race Team", captain.gamingMemberId);
      await saveFixturePlan(competition.competitionId, organizer.gamingMemberId);
      await openTeamRegistration(repo, competition.competitionId, organizer.gamingMemberId);
      const requester = await registeredMember(competition.competitionId, "Racing Requester");

      const canceller = await connectRawDb();
      const requesting = await connectRawDb();
      const observer = await connectRawDb();
      try {
        await canceller.query("begin");
        await canceller.query("select * from cancel_incomplete_competition_atomically($1, $2, $3)", [competition.competitionId, organizer.gamingMemberId, "Join race cancel"]);

        const requestingPid = (await requesting.query("select pg_backend_pid() as pid")).rows[0].pid as number;
        await requesting.query("begin");
        const racingJoin = requesting
          .query("select * from request_join_competition_team_atomically($1, $2, $3)", [competition.competitionId, team.competitionTeamId, requester.gamingMemberId])
          .then(() => ({ rejected: false as const, message: "" }), (err: Error) => ({ rejected: true as const, message: err.message }));

        await waitUntilBlockedOnLock(observer, requestingPid);
        await canceller.query("commit");

        const outcome = await racingJoin;
        await requesting.query(outcome.rejected ? "rollback" : "commit");

        expect(outcome.rejected).toBe(true);
        expect(outcome.message).toContain("COMPETITION_CANCELLED");
        const { rows } = await observer.query(
          "select count(*)::int as n from competition_join_requests where competition_id = $1 and requesting_gaming_member_id = $2",
          [competition.competitionId, requester.gamingMemberId]
        );
        expect(rows[0].n).toBe(0);
        const state = await observer.query("select state from competitions where competition_id = $1", [competition.competitionId]);
        expect(state.rows[0].state).toBe("CANCELLED_WITHOUT_CHAMPION");
      } finally {
        await canceller.end().catch(() => undefined);
        await requesting.end().catch(() => undefined);
        await observer.end().catch(() => undefined);
      }
    });

    it("legacy four-argument add_competition_team_atomically racing cancellation waits, is rejected, and writes no team", async () => {
      const { organizerId, competitionId } = await setUpDraftCompetitionForSerialization();
      const captain = await createRealGamingMember("Legacy Captain");
      const canceller = await connectRawDb();
      const legacyAdder = await connectRawDb();
      const observer = await connectRawDb();
      try {
        await canceller.query("begin");
        await canceller.query("select * from cancel_incomplete_competition_atomically($1, $2, $3)", [competitionId, organizerId, "Legacy add race cancel"]);

        const adderPid = (await legacyAdder.query("select pg_backend_pid() as pid")).rows[0].pid as number;
        await legacyAdder.query("begin");
        const racingAdd = legacyAdder
          .query("select * from add_competition_team_atomically($1, $2, $3, $4)", [competitionId, organizerId, "Legacy Race Team", captain.gamingMemberId])
          .then(() => ({ rejected: false as const, message: "" }), (err: Error) => ({ rejected: true as const, message: err.message }));

        await waitUntilBlockedOnLock(observer, adderPid);
        await canceller.query("commit");

        const outcome = await racingAdd;
        await legacyAdder.query(outcome.rejected ? "rollback" : "commit");

        expect(outcome.rejected).toBe(true);
        expect(outcome.message).toContain("COMPETITION_NOT_DRAFT");
        const teams = await observer.query("select count(*)::int as n from competition_teams where competition_id = $1 and name = $2", [competitionId, "Legacy Race Team"]);
        expect(teams.rows[0].n).toBe(0);
        const state = await observer.query("select state from competitions where competition_id = $1", [competitionId]);
        expect(state.rows[0].state).toBe("CANCELLED_WITHOUT_CHAMPION");
      } finally {
        await canceller.end().catch(() => undefined);
        await legacyAdder.end().catch(() => undefined);
        await observer.end().catch(() => undefined);
      }
    });

    it("legacy three-argument propose_competition_team_atomically racing cancellation waits, is rejected, and writes no proposal", async () => {
      const { organizerId, competitionId } = await setUpCompetitionForTeamRegistration();
      const requester = await registeredMember(competitionId, "Legacy Proposer");
      const canceller = await connectRawDb();
      const legacyProposer = await connectRawDb();
      const observer = await connectRawDb();
      try {
        await canceller.query("begin");
        await canceller.query("select * from cancel_incomplete_competition_atomically($1, $2, $3)", [competitionId, organizerId, "Legacy propose race cancel"]);

        const proposerPid = (await legacyProposer.query("select pg_backend_pid() as pid")).rows[0].pid as number;
        await legacyProposer.query("begin");
        const racingPropose = legacyProposer
          .query("select * from propose_competition_team_atomically($1, $2, $3)", [competitionId, "Legacy Race Proposal", requester.gamingMemberId])
          .then(() => ({ rejected: false as const, message: "" }), (err: Error) => ({ rejected: true as const, message: err.message }));

        await waitUntilBlockedOnLock(observer, proposerPid);
        await canceller.query("commit");

        const outcome = await racingPropose;
        await legacyProposer.query(outcome.rejected ? "rollback" : "commit");

        expect(outcome.rejected).toBe(true);
        expect(outcome.message).toContain("TEAM_REGISTRATION_NOT_OPEN");
        const proposals = await observer.query("select count(*)::int as n from competition_teams where competition_id = $1 and captain_gaming_member_id = $2", [competitionId, requester.gamingMemberId]);
        expect(proposals.rows[0].n).toBe(0);
        const state = await observer.query("select state from competitions where competition_id = $1", [competitionId]);
        expect(state.rows[0].state).toBe("CANCELLED_WITHOUT_CHAMPION");
      } finally {
        await canceller.end().catch(() => undefined);
        await legacyProposer.end().catch(() => undefined);
        await observer.end().catch(() => undefined);
      }
    });

    it("a mutation that takes the lock first makes cancellation wait, then cancels the resulting state", async () => {
      const { organizerId, competitionId } = await setUpDraftCompetitionForSerialization();
      const opener = await connectRawDb();
      const canceller = await connectRawDb();
      const observer = await connectRawDb();
      try {
        await opener.query("begin");
        await opener.query("select * from open_team_registration_atomically($1, $2)", [competitionId, organizerId]);

        const cancellerPid = (await canceller.query("select pg_backend_pid() as pid")).rows[0].pid as number;
        await canceller.query("begin");
        const waitingCancel = canceller
          .query("select * from cancel_incomplete_competition_atomically($1, $2, $3)", [competitionId, organizerId, "Reverse-order cancel"])
          .then(() => ({ rejected: false as const, message: "" }), (err: Error) => ({ rejected: true as const, message: err.message }));

        await waitUntilBlockedOnLock(observer, cancellerPid);
        await opener.query("commit");

        const outcome = await waitingCancel;
        await canceller.query("commit");

        expect(outcome.rejected).toBe(false);
        const { rows } = await observer.query("select state from competitions where competition_id = $1", [competitionId]);
        expect(rows[0].state).toBe("CANCELLED_WITHOUT_CHAMPION");
      } finally {
        await opener.end().catch(() => undefined);
        await canceller.end().catch(() => undefined);
        await observer.end().catch(() => undefined);
      }
    });
  });
});
