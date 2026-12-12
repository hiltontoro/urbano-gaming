import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mocks the ONE module boundary between a route and the outside world (credentials, repository construction, caller identity), exactly as competitions.test.ts and
// competitionDraw.test.ts do; statusForCompetitionsError and the schema-ready guard keep their REAL implementation.
vi.mock("@/lib/gaming/competitions/httpAuth", async () => {
  const actual = await vi.importActual<typeof import("../lib/gaming/competitions/httpAuth")>("../lib/gaming/competitions/httpAuth");
  return {
    getSupabaseCredentials: vi.fn(),
    buildCompetitionsRepo: vi.fn(),
    requireGamingMember: vi.fn(),
    statusForCompetitionsError: actual.statusForCompetitionsError,
    requireCompetitionsSchemaReady: actual.requireCompetitionsSchemaReady,
    isCompetitionsSchemaReady: actual.isCompetitionsSchemaReady,
    normalizeCompetitionsSchemaReady: actual.normalizeCompetitionsSchemaReady,
  };
});

import * as httpAuth from "../lib/gaming/competitions/httpAuth";
import { SupabaseCompetitionsRepository, translateError } from "../lib/gaming/competitions/db/supabaseCompetitionsRepository";
import { getCompetitionView } from "../lib/gaming/competitions/getCompetitionView";
import {
  LIFETIME_MATCHES_NOT_FOUND_MESSAGE, LIFETIME_MATCH_DATABASE_CODES, LifetimeMatchError, LifetimeMatchValidationError, MATCH_VENUE_MAX,
  createLifetimeMatches, lifetimeMatchErrorFromDatabase, lifetimeMatchesFailure, lifetimeMatchesFromDatabase, matchLocalTimestamp,
  parseCaptainMatchReport, parseMatchDetails, parseOpenMatchesRequest, submitLifetimeMatchResult,
} from "../lib/gaming/competitions/lifetimeMatches";
import type { LifetimeMatchCode } from "../lib/gaming/competitions/lifetimeMatches";
import { CompetitionAccessDeniedError, CompetitionCancelledError, CompetitionNotFoundError, HostAccessRevokedError } from "../lib/gaming/competitions/types";

describe("captain match report input", () => {
  const participants = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
  const report = {
    teamAScore: 2, teamBScore: 1, shootoutWinner: null,
    participantIds: participants,
  };

  it("normalizes the selected players without changing the fixture's score orientation", () => {
    expect(parseCaptainMatchReport({ ...report, participantIds: [...participants].reverse() })).toEqual(report);
  });

  it.each([
    { captainId: participants[0] },
    { matchDetails: { playedOn: "2026-12-05", playedAt: "14:30", venue: "Cancha Sur" } },
    { participantIds: participants.slice(0, 3) },
    { participantIds: [...participants.slice(0, 3), participants[0]] },
    { participantIds: [...participants.slice(0, 3), "not-an-id"] },
    { teamAScore: -1 },
    { teamBScore: 1.5 },
    { teamAScore: 1 },
    { shootoutWinner: "A" },
  ])("rejects an invalid report %#", (changes) => {
    expect(() => parseCaptainMatchReport({ ...report, ...changes })).toThrow(LifetimeMatchValidationError);
  });

  it("accepts a tied result with a valid shootout side", () => {
    expect(parseCaptainMatchReport({ ...report, teamAScore: 1, shootoutWinner: "B" }).shootoutWinner).toBe("B");
  });
});

/**
 * UG-CR-GATE-CFM-027 — the matches of an invite-only pilot, application side.
 *
 * Every DECISION (who may open the matches, which teams meet, who the eligible players are, who may submit a result, what a result must contain, who finalizes, the
 * advancement and the champion) is made inside the database's atomic operations and is proved against a real database in competitionLifetimeResultsSupabase.contract.test.ts.
 * This file proves what the application adds on top, and that it adds nothing it should not: the strict request shapes, the typed refusals with their stable codes and
 * bounded wording, the uniform non-enumerating answers of the opening route, the two additive branches of the evidence route (and that the existing V1 call is exactly what
 * it was), the bounded shapes a browser is read, the repository adapter's exact wire shape, and the static facts about the surface.
 */

const REPO_ROOT = path.resolve(__dirname, "..");
const read = (relative: string) => readFileSync(path.join(REPO_ROOT, relative), "utf8");
/** Source with block and line comments removed, so a scan reads code and not prose. */
const code = (relative: string) => read(relative).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const CID = "11111111-1111-4111-8111-111111111111";
const FX = { SEMIFINAL_1: "21111111-1111-4111-8111-111111111111", SEMIFINAL_2: "22222222-1111-4111-8111-111111111111", FINAL: "23333333-1111-4111-8111-111111111111" } as const;
const ORGANIZER = "00000000-0000-4000-8000-0000000000a1";
const CAPTAIN = "00000000-0000-4000-8000-0000000000c1";
const SCOREKEEPER = "00000000-0000-4000-8000-0000000000e1";
const REGISTRANT = "00000000-0000-4000-8000-0000000000f1";
const STRANGER = "00000000-0000-4000-8000-0000000000d9";
const TEAM_A = "31111111-1111-4111-8111-111111111111";
const TEAM_B = "32222222-1111-4111-8111-111111111111";

const DETAILS = { playedOn: "2026-12-05", playedAt: "14:30", venue: "Cancha Sur" };
/** What is recorded for DETAILS once the competition's own plan's zone is known: the venue-local minute, that zone, and the venue. */
const RECORD = { playedLocal: "2026-12-05T14:30", timeZone: "America/Costa_Rica", venue: "Cancha Sur" };
const OPENED = { alreadyCreated: false, fixtures: [
  { competitionFixtureId: FX.SEMIFINAL_1, fixtureRole: "SEMIFINAL_1" }, { competitionFixtureId: FX.SEMIFINAL_2, fixtureRole: "SEMIFINAL_2" }, { competitionFixtureId: FX.FINAL, fixtureRole: "FINAL" },
] };
const RAW_OPENED = { already_created: false, fixtures: { SEMIFINAL_1: FX.SEMIFINAL_1, SEMIFINAL_2: FX.SEMIFINAL_2, FINAL: FX.FINAL } };
const RESULT = { competitionFixtureEvidenceId: "41111111-1111-4111-8111-111111111111", fixtureState: "EVIDENCE_SUBMITTED", alreadySubmitted: false };

function competition(over: Record<string, unknown> = {}) {
  return { competitionId: CID, organizerGamingMemberId: ORGANIZER, state: "TEAM_REGISTRATION_OPEN", hostBound: true, hostAccessRevoked: false, ...over };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------------------------------------------------------------------------

describe("the request to open the matches is empty: nothing a client could use to choose a team, a pairing or an actor is ever accepted", () => {
  it("accepts no body, a null body and an empty object", () => {
    expect(parseOpenMatchesRequest(undefined)).toBeUndefined();
    expect(parseOpenMatchesRequest(null)).toBeUndefined();
    expect(parseOpenMatchesRequest({})).toBeUndefined();
  });

  it("refuses anything that is not an object", () => {
    for (const body of [[], ["x"], "x", 7, true]) {
      expect(() => parseOpenMatchesRequest(body), JSON.stringify(body)).toThrow(LifetimeMatchValidationError);
    }
  });

  it("refuses every field that would choose, steer or name who is acting — as forbidden, not merely unknown", () => {
    for (const field of ["teams", "teamIds", "order", "drawOrder", "pairings", "semifinals", "final", "bracket", "fixtures", "role", "draw", "seed", "format", "roster", "players", "scheduledAt", "schedule",
      "time", "date", "venue", "organizerGamingMemberId", "gamingMemberId", "memberId", "captainId", "actor", "winner", "champion", "state", "competitionId"]) {
      let error: unknown;
      try { parseOpenMatchesRequest({ [field]: "x" }); } catch (e) { error = e; }
      expect(error, field).toBeInstanceOf(LifetimeMatchValidationError);
      expect((error as LifetimeMatchValidationError).violations, field).toEqual([expect.objectContaining({ field, code: "FORBIDDEN_FIELD" })]);
    }
  });

  it("refuses any other field as unknown, including a prototype key, and lists every problem at once", () => {
    let error: unknown;
    try { parseOpenMatchesRequest(JSON.parse('{"__proto__": 1, "teams": [], "whatever": true}')); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(LifetimeMatchValidationError);
    expect((error as LifetimeMatchValidationError).violations.map((v) => `${v.field}:${v.code}`).sort()).toEqual(["__proto__:UNKNOWN_FIELD", "teams:FORBIDDEN_FIELD", "whatever:UNKNOWN_FIELD"]);
  });
});

describe("the match details of a result: exactly a real date, a 24-hour time to the minute and a venue", () => {
  it("accepts exactly the three keys, trims the venue and returns nothing else", () => {
    expect(parseMatchDetails({ playedOn: "2026-12-05", playedAt: "14:30", venue: "  Cancha Sur  " })).toEqual({ playedOn: "2026-12-05", playedAt: "14:30", venue: "Cancha Sur" });
    expect(parseMatchDetails({ playedOn: "2000-01-01", playedAt: "00:00", venue: "x" })).toEqual({ playedOn: "2000-01-01", playedAt: "00:00", venue: "x" });
    expect(parseMatchDetails({ playedOn: "2100-12-31", playedAt: "23:59", venue: "x" })).toEqual({ playedOn: "2100-12-31", playedAt: "23:59", venue: "x" });
  });

  it("accepts a leap day only in a leap year, and a month's last day but not the day after it", () => {
    expect(parseMatchDetails({ ...DETAILS, playedOn: "2028-02-29" }).playedOn).toBe("2028-02-29");
    expect(parseMatchDetails({ ...DETAILS, playedOn: "2026-04-30" }).playedOn).toBe("2026-04-30");
    for (const playedOn of ["2027-02-29", "2026-04-31", "2026-02-30", "2100-02-29"]) {
      expect(() => parseMatchDetails({ ...DETAILS, playedOn }), playedOn).toThrow(LifetimeMatchValidationError);
    }
  });

  it("refuses a date that is not a real calendar date in the accepted years, written exactly YYYY-MM-DD", () => {
    for (const playedOn of ["2026-13-01", "2026-00-10", "2026-01-00", "1999-12-31", "2101-01-01", "2026-1-1", "26-01-01", "2026/01/01", "2026-01-01T00:00", " 2026-01-01", "", null, undefined, 20260101, {}, []]) {
      let error: unknown;
      try { parseMatchDetails({ ...DETAILS, playedOn }); } catch (e) { error = e; }
      expect(error, String(playedOn)).toBeInstanceOf(LifetimeMatchValidationError);
      expect((error as LifetimeMatchValidationError).violations).toEqual([expect.objectContaining({ field: "matchDetails.playedOn", code: "DATE_INVALID" })]);
    }
  });

  it("refuses a time that is not exactly HH:MM on a 24-hour clock", () => {
    for (const playedAt of ["24:00", "9:30", "09:60", "09:30:00", "09-30", "0930", "", " 09:30", "09:30 ", "9:3", null, undefined, 930, {}]) {
      let error: unknown;
      try { parseMatchDetails({ ...DETAILS, playedAt }); } catch (e) { error = e; }
      expect(error, String(playedAt)).toBeInstanceOf(LifetimeMatchValidationError);
      expect((error as LifetimeMatchValidationError).violations).toEqual([expect.objectContaining({ field: "matchDetails.playedAt", code: "TIME_INVALID" })]);
    }
  });

  it("refuses a venue that is empty, only blanks, too long, not text, or carrying a control or separator character — and counts characters, not UTF-16 units", () => {
    for (const venue of ["", "   ", "x".repeat(MATCH_VENUE_MAX + 1), "a\nb", "a\u0000b", "a\u007fb", "a\u0085b", "a\u2028b", "a\u2029b", "\tx\t\u0001", null, undefined, 12, {}, ["x"]]) {
      let error: unknown;
      try { parseMatchDetails({ ...DETAILS, venue }); } catch (e) { error = e; }
      expect(error, JSON.stringify(venue)).toBeInstanceOf(LifetimeMatchValidationError);
      expect((error as LifetimeMatchValidationError).violations).toEqual([expect.objectContaining({ field: "matchDetails.venue", code: "VENUE_INVALID" })]);
    }
    expect(parseMatchDetails({ ...DETAILS, venue: "x".repeat(MATCH_VENUE_MAX) }).venue).toHaveLength(MATCH_VENUE_MAX);
    // 120 astral characters are 240 UTF-16 units: still within the limit, and 121 are not.
    expect(Array.from(parseMatchDetails({ ...DETAILS, venue: "\u26BD".repeat(MATCH_VENUE_MAX) }).venue)).toHaveLength(MATCH_VENUE_MAX);
    expect(() => parseMatchDetails({ ...DETAILS, venue: "\u{1F945}".repeat(MATCH_VENUE_MAX + 1) })).toThrow(LifetimeMatchValidationError);
    expect(Array.from(parseMatchDetails({ ...DETAILS, venue: "\u{1F945}".repeat(MATCH_VENUE_MAX) }).venue)).toHaveLength(MATCH_VENUE_MAX);
  });

  it("refuses an unknown key (a zone, a scheduled time, an actor), a non-object, and lists every problem at once", () => {
    for (const extra of ["timeZone", "zone", "scheduledAt", "playedLocal", "organizerGamingMemberId", "__proto__"]) {
      let error: unknown;
      try { parseMatchDetails(JSON.parse(`{"playedOn":"2026-12-05","playedAt":"14:30","venue":"v","${extra}":"x"}`)); } catch (e) { error = e; }
      expect(error, extra).toBeInstanceOf(LifetimeMatchValidationError);
      expect((error as LifetimeMatchValidationError).violations).toEqual([expect.objectContaining({ field: `matchDetails.${extra}`, code: "UNKNOWN_FIELD" })]);
    }
    for (const value of [null, undefined, [], "x", 7, true]) expect(() => parseMatchDetails(value), String(value)).toThrow(LifetimeMatchValidationError);
    let error: unknown;
    try { parseMatchDetails({ playedOn: "nope", playedAt: "nope", venue: "", extra: 1 }); } catch (e) { error = e; }
    expect((error as LifetimeMatchValidationError).violations.map((v) => v.field).sort()).toEqual(["matchDetails.extra", "matchDetails.playedAt", "matchDetails.playedOn", "matchDetails.venue"]);
  });

  it("sends the database a wall-clock and never a zone", () => {
    expect(matchLocalTimestamp(DETAILS)).toBe("2026-12-05T14:30:00");
    expect(matchLocalTimestamp({ playedOn: "2028-02-29", playedAt: "00:00", venue: "x" })).toBe("2028-02-29T00:00:00");
    expect(matchLocalTimestamp(DETAILS)).not.toMatch(/Z|[+-]\d\d:\d\d$/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The refusals
// ---------------------------------------------------------------------------------------------------------------------------------------------

describe("the database's refusals become typed errors with stable codes, the application's bounded wording and the right status", () => {
  const EXPECTED: Array<[string, LifetimeMatchCode, number]> = [
    ["LIFETIME_MATCHES_DRAW_REQUIRED", "DRAW_REQUIRED", 409], ["LIFETIME_MATCHES_UNAVAILABLE", "UNAVAILABLE", 409], ["LIFETIME_FLOW_NOT_ENABLED", "NOT_ENABLED", 409],
    ["MATCH_DETAILS_REQUIRED", "DETAILS_REQUIRED", 400], ["MATCH_DETAILS_NOT_ACCEPTED", "DETAILS_NOT_ACCEPTED", 400], ["MATCH_DETAILS_INVALID", "DETAILS_INVALID", 400],
    ["MATCH_PLAYED_IN_FUTURE", "PLAYED_IN_FUTURE", 400], ["MATCH_TEAMS_NOT_KNOWN", "TEAMS_NOT_KNOWN", 409],
  ];

  it("translates exactly these eight database codes, by their codes alone", () => {
    expect(LIFETIME_MATCH_DATABASE_CODES.map(([databaseCode, c]) => [databaseCode, c])).toEqual(EXPECTED.map(([databaseCode, c]) => [databaseCode, c]));
    for (const [databaseCode, c, status] of EXPECTED) {
      const error = lifetimeMatchErrorFromDatabase(`${databaseCode}: raw database words that must never reach a browser`);
      expect(error, databaseCode).toBeInstanceOf(LifetimeMatchError);
      expect(error!.code).toBe(c);
      expect(error!.status).toBe(status);
      expect(error!.message, databaseCode).not.toMatch(/raw database words|MATCH_|LIFETIME_/);
      expect(error!.message.length).toBeGreaterThan(20);
    }
  });

  it("does not claim a message that is not one of this gate's, and never throws on a malformed one", () => {
    for (const message of ["COMPETITION_NOT_FOUND: x", "COMPETITION_ACCESS_DENIED: x", "COMPETITION_CANCELLED: x", "ROSTER_MEMBER_NOT_APPROVED: x", "something else", "", "   "]) {
      expect(lifetimeMatchErrorFromDatabase(message), message).toBeNull();
    }
    for (const message of [undefined, null, 7, {}, []]) expect(lifetimeMatchErrorFromDatabase(message as never)).toBeNull();
  });

  it("the shared repository translation owns the details and teams refusals — and not the pilot's own flow code, which the matches' own opening method translates", () => {
    for (const [databaseCode, c, status] of EXPECTED.filter(([databaseCode]) => databaseCode.startsWith("MATCH_"))) {
      const error = translateError({ code: "P0001", message: `${databaseCode}: words` });
      expect(error, databaseCode).toBeInstanceOf(LifetimeMatchError);
      expect((error as LifetimeMatchError).code).toBe(c);
      expect(httpAuth.statusForCompetitionsError(error), databaseCode).toBe(status);
    }
    expect(translateError({ code: "P0001", message: "LIFETIME_FLOW_NOT_ENABLED: words" })).not.toBeInstanceOf(LifetimeMatchError);
    // A code that is not P0001 is never read for a code at all.
    expect(translateError({ code: "23505", message: "MATCH_DETAILS_REQUIRED: words" })).not.toBeInstanceOf(LifetimeMatchError);
  });

  it("the existing refusals keep their words and statuses (nothing shadows them)", () => {
    expect(translateError({ code: "P0001", message: "COMPETITION_CANCELLED: x" })).toBeInstanceOf(CompetitionCancelledError);
    expect(httpAuth.statusForCompetitionsError(new CompetitionCancelledError())).toBe(409);
    expect(httpAuth.statusForCompetitionsError(new CompetitionAccessDeniedError("x"))).toBe(403);
    expect(httpAuth.statusForCompetitionsError(new CompetitionNotFoundError())).toBe(404);
  });
});

describe("how a failed operation to open the matches is answered", () => {
  it("an invalid input is a 400 with every problem", () => {
    const failure = lifetimeMatchesFailure(new LifetimeMatchValidationError([{ field: "teams", code: "FORBIDDEN_FIELD", message: "m" }]));
    expect(failure).toEqual({ status: 400, body: { error: "The request is not valid.", problems: [{ field: "teams", code: "FORBIDDEN_FIELD", message: "m" }] } });
  });

  it("everything that means 'you have no part in this' is the same 404 with the same words, naming nothing", () => {
    const answers = [new CompetitionNotFoundError(), new CompetitionAccessDeniedError("x"), new HostAccessRevokedError(), new LifetimeMatchError("NOT_AVAILABLE")].map((e) => lifetimeMatchesFailure(e));
    for (const answer of answers) expect(answer).toEqual({ status: 404, body: { error: LIFETIME_MATCHES_NOT_FOUND_MESSAGE } });
    expect(LIFETIME_MATCHES_NOT_FOUND_MESSAGE).not.toMatch(/organizer|captain|seed|draw|team|freeze|state|ready|revoked|host|exist/i);
  });

  it("a cancelled competition is a 409 with its own stable code and the application's wording", () => {
    const failure = lifetimeMatchesFailure(new CompetitionCancelledError());
    expect(failure).toEqual({ status: 409, body: { error: new LifetimeMatchError("CANCELLED").message, code: "CANCELLED" } });
    expect(failure!.body.error).not.toBe(new CompetitionCancelledError().message);
  });

  it("every other typed refusal is its own status with its stable code and bounded wording", () => {
    for (const c of ["DRAW_REQUIRED", "UNAVAILABLE", "NOT_ENABLED", "DETAILS_REQUIRED", "DETAILS_NOT_ACCEPTED", "DETAILS_INVALID", "PLAYED_IN_FUTURE", "TEAMS_NOT_KNOWN"] as const) {
      const error = new LifetimeMatchError(c);
      expect(lifetimeMatchesFailure(error), c).toEqual({ status: error.status, body: { error: error.message, code: c } });
    }
  });

  it("anything that is not this gate's is null — the caller decides", () => {
    for (const err of [new Error("boom"), new TypeError("x"), null, undefined, "x", 7, {}]) expect(lifetimeMatchesFailure(err)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// What the database returns
// ---------------------------------------------------------------------------------------------------------------------------------------------

describe("the matches as the application reads them from the database", () => {
  it("reads the three matches in their fixed order, copying by name", () => {
    expect(lifetimeMatchesFromDatabase(RAW_OPENED)).toEqual(OPENED);
    // Whatever order the keys arrive in, the matches come out as the first semifinal, the second semifinal and the final.
    expect(lifetimeMatchesFromDatabase({ fixtures: { FINAL: FX.FINAL, SEMIFINAL_2: FX.SEMIFINAL_2, SEMIFINAL_1: FX.SEMIFINAL_1 }, already_created: true })).toEqual({ ...OPENED, alreadyCreated: true });
    // Nothing the database might add comes through.
    expect(JSON.stringify(lifetimeMatchesFromDatabase({ ...RAW_OPENED, seed: "secret", extra: 1 }))).not.toMatch(/secret|extra/);
  });

  it("refuses everything that is not exactly this shape — it never guesses", () => {
    const bad: unknown[] = [
      null, undefined, "x", 7, [], {}, { already_created: false }, { fixtures: RAW_OPENED.fixtures }, { already_created: "false", fixtures: RAW_OPENED.fixtures }, { already_created: 0, fixtures: RAW_OPENED.fixtures },
      { already_created: false, fixtures: null }, { already_created: false, fixtures: [] }, { already_created: false, fixtures: { SEMIFINAL_1: FX.SEMIFINAL_1 } },
      { already_created: false, fixtures: { SEMIFINAL_1: FX.SEMIFINAL_1, SEMIFINAL_2: FX.SEMIFINAL_2 } },
      { already_created: false, fixtures: { ...RAW_OPENED.fixtures, THIRD_PLACE: FX.FINAL } },
      { already_created: false, fixtures: { SEMIFINAL_1: FX.SEMIFINAL_1, SEMIFINAL_2: FX.SEMIFINAL_2, FINAL_X: FX.FINAL } },
      { already_created: false, fixtures: { ...RAW_OPENED.fixtures, FINAL: "not-a-uuid" } }, { already_created: false, fixtures: { ...RAW_OPENED.fixtures, FINAL: 7 } },
      { already_created: false, fixtures: { ...RAW_OPENED.fixtures, FINAL: null } },
    ];
    for (const raw of bad) expect(() => lifetimeMatchesFromDatabase(raw), JSON.stringify(raw)).toThrow(/could not be read/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------------------------------------------------------------------------

function makeRepo() {
  return {
    getCompetitionById: vi.fn(async (id: string) => (id === CID ? competition() : null)),
    createLifetimeMatches: vi.fn(async () => OPENED),
    submitLifetimeMatchResult: vi.fn(async () => RESULT),
    submitFixtureEvidence: vi.fn(async () => RESULT),
    getFixtureById: vi.fn(),
    getLifetimeMatchRecord: vi.fn(),
  };
}

describe("the command: only the active organizer reaches the database; everyone else is told nothing", () => {
  it("the organizer's request reaches the store with exactly the competition and the verified caller", async () => {
    const repo = makeRepo();
    expect(await createLifetimeMatches(repo as never, CID, ORGANIZER)).toEqual(OPENED);
    expect(repo.createLifetimeMatches).toHaveBeenCalledTimes(1);
    expect(repo.createLifetimeMatches).toHaveBeenCalledWith(CID, ORGANIZER);
  });

  it.each([["a captain", CAPTAIN], ["a scorekeeper", SCOREKEEPER], ["an ordinary registrant", REGISTRANT], ["a stranger", STRANGER]])("%s is told the one uniform not-available, and the database is never asked", async (_label, caller) => {
    const repo = makeRepo();
    await expect(createLifetimeMatches(repo as never, CID, caller)).rejects.toMatchObject({ name: "LifetimeMatchError", code: "NOT_AVAILABLE" });
    expect(repo.createLifetimeMatches).not.toHaveBeenCalled();
  });

  it("a revoked organizer, an unknown competition and a missing caller are told the same, and the database is never asked", async () => {
    const revoked = makeRepo();
    revoked.getCompetitionById.mockResolvedValue(competition({ hostAccessRevoked: true }));
    await expect(createLifetimeMatches(revoked as never, CID, ORGANIZER)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    const unknown = makeRepo();
    await expect(createLifetimeMatches(unknown as never, "99999999-9999-4999-8999-999999999999", ORGANIZER)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    await expect(createLifetimeMatches(unknown as never, CID, "")).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    await expect(createLifetimeMatches(unknown as never, CID, undefined as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    // A competition whose organizer is missing never matches a missing caller (no null-equals-null).
    const orphan = makeRepo();
    orphan.getCompetitionById.mockResolvedValue(competition({ organizerGamingMemberId: null }));
    await expect(createLifetimeMatches(orphan as never, CID, undefined as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    for (const repo of [revoked, unknown, orphan]) expect(repo.createLifetimeMatches).not.toHaveBeenCalled();
  });

  it("whatever the store refuses with is passed on untouched (the decision is the database's)", async () => {
    const repo = makeRepo();
    const refusal = new LifetimeMatchError("DRAW_REQUIRED");
    repo.createLifetimeMatches.mockRejectedValue(refusal);
    await expect(createLifetimeMatches(repo as never, CID, ORGANIZER)).rejects.toBe(refusal);
  });

  it("a result reaches the store with exactly what was given — the scorekeeper is the one it is told, and the details are not reshaped", async () => {
    const repo = makeRepo();
    const goals = [{ scorerGamingMemberId: "m1", competitionTeamId: TEAM_A }];
    const assists = [{ assistingGamingMemberId: "m2", goalEventIndex: 0 }];
    const attestations = [{ gamingMemberId: "m1", actuallyParticipated: true }];
    expect(await submitLifetimeMatchResult(repo as never, FX.SEMIFINAL_1, SCOREKEEPER, 1, 0, goals, assists, attestations, null, DETAILS)).toEqual(RESULT);
    expect(repo.submitLifetimeMatchResult).toHaveBeenCalledWith(FX.SEMIFINAL_1, SCOREKEEPER, 1, 0, goals, assists, attestations, null, DETAILS);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------------------------------------------------------

const OPEN_ROUTE = "../app/api/gaming/competitions/[competitionId]/lifetime-matches/route";
type OpenHandler = (request: Request, context: { params: { competitionId: string } }) => Promise<Response>;
const loadOpenRoute = () => import(/* @vite-ignore */ OPEN_ROUTE) as Promise<Record<string, OpenHandler | undefined>>;

describe("the opening route: 503 first, 401, one uniform not-available, the exact body, 201 / 200 / 409, bounded errors, no caching", () => {
  const ctx = (competitionId: string) => ({ params: { competitionId } });
  const post = (body?: unknown) => new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  const ORIGINAL = process.env.COMPETITIONS_SCHEMA_READY;
  let repo: ReturnType<typeof makeRepo>;

  beforeEach(() => {
    process.env.COMPETITIONS_SCHEMA_READY = "true";
    vi.clearAllMocks();
    repo = makeRepo();
    vi.mocked(httpAuth.getSupabaseCredentials).mockReturnValue({ url: "http://fake", serviceKey: "fake" });
    vi.mocked(httpAuth.buildCompetitionsRepo).mockReturnValue(repo as never);
    vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: ORGANIZER });
    return () => { if (ORIGINAL === undefined) delete process.env.COMPETITIONS_SCHEMA_READY; else process.env.COMPETITIONS_SCHEMA_READY = ORIGINAL; };
  });

  it("exports exactly POST", async () => {
    const mod = await loadOpenRoute();
    expect(["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) => typeof mod[m] === "function")).toEqual(["POST"]);
  });

  it("with the schema not ready it answers 503 first — before authenticating, parsing a body or building a repository — and uncached", async () => {
    const mod = await loadOpenRoute();
    for (const value of [undefined, "", "false", "TRUE", "1"]) {
      if (value === undefined) delete process.env.COMPETITIONS_SCHEMA_READY; else process.env.COMPETITIONS_SCHEMA_READY = value;
      const res = await mod.POST!(post("not json {{{"), ctx(CID));
      expect(res.status, String(value)).toBe(503);
      expect(res.headers.get("cache-control")).toMatch(/no-store/);
    }
    expect(httpAuth.requireGamingMember).not.toHaveBeenCalled();
    expect(httpAuth.buildCompetitionsRepo).not.toHaveBeenCalled();
  });

  it("answers 500 for missing credentials and 401 first from the credential alone, uncached and with no repository built", async () => {
    const mod = await loadOpenRoute();
    vi.mocked(httpAuth.getSupabaseCredentials).mockReturnValue(null as never);
    const misconfigured = await mod.POST!(post(), ctx(CID));
    expect(misconfigured.status).toBe(500);
    expect(misconfigured.headers.get("cache-control")).toMatch(/no-store/);
    vi.mocked(httpAuth.getSupabaseCredentials).mockReturnValue({ url: "http://fake", serviceKey: "fake" });
    vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ errorResponse: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }) } as never);
    const res = await mod.POST!(post(), ctx(CID));
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
    expect(httpAuth.buildCompetitionsRepo).not.toHaveBeenCalled();
    expect(repo.createLifetimeMatches).not.toHaveBeenCalled();
  });

  it("a body naming anything is a 400 listing the problem — and neither the competition nor the store is touched", async () => {
    const mod = await loadOpenRoute();
    for (const field of ["teams", "pairings", "order", "seed", "format", "scheduledAt", "organizerGamingMemberId", "gamingMemberId", "winner", "champion"]) {
      const res = await mod.POST!(post({ [field]: "x" }), ctx(CID));
      expect(res.status, field).toBe(400);
      expect(res.headers.get("cache-control")).toMatch(/no-store/);
      expect((await res.json()).problems).toEqual([expect.objectContaining({ field, code: "FORBIDDEN_FIELD" })]);
    }
    const unknown = await mod.POST!(post({ whatever: 1 }), ctx(CID));
    expect(unknown.status).toBe(400);
    expect((await mod.POST!(post("not json {{{"), ctx(CID))).status).toBe(400);
    expect((await mod.POST!(post([]), ctx(CID))).status).toBe(400);
    expect(repo.getCompetitionById).not.toHaveBeenCalled();
    expect(repo.createLifetimeMatches).not.toHaveBeenCalled();
  });

  it("a malformed competition id is the uniform 404 before the body is even read", async () => {
    const mod = await loadOpenRoute();
    for (const id of ["not-a-uuid", "", "11111111-1111-4111-8111-11111111111", "11111111-1111-4111-8111-1111111111111", "' or 1=1 --"]) {
      const res = await mod.POST!(post("not json {{{"), ctx(id));
      expect(res.status, id).toBe(404);
      expect(res.headers.get("cache-control")).toMatch(/no-store/);
    }
    expect(repo.getCompetitionById).not.toHaveBeenCalled();
  });

  it("opening: 201 for new matches and 200 for a replay, each with exactly the three matches and the flag — with or without an empty body", async () => {
    const mod = await loadOpenRoute();
    for (const body of [undefined, {}, "", "  "]) {
      const created = await mod.POST!(post(body), ctx(CID));
      expect(created.status).toBe(201);
      expect(created.headers.get("cache-control")).toMatch(/no-store/);
      expect(await created.json()).toEqual(OPENED);
    }
    repo.createLifetimeMatches.mockResolvedValue({ ...OPENED, alreadyCreated: true });
    const replay = await mod.POST!(post(), ctx(CID));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ ...OPENED, alreadyCreated: true });
  });

  it("the actor is always the verified caller, never anything in the request", async () => {
    const mod = await loadOpenRoute();
    await mod.POST!(post(), ctx(CID));
    expect(repo.createLifetimeMatches.mock.calls[0]).toEqual([CID, ORGANIZER]);
    await mod.POST!(new Request("http://localhost/x?organizerGamingMemberId=" + STRANGER, { method: "POST", headers: { "x-actor": STRANGER, "content-type": "application/json" }, body: "{}" }), ctx(CID));
    expect(repo.createLifetimeMatches.mock.calls[1]).toEqual([CID, ORGANIZER]);
  });

  it.each([["a captain", CAPTAIN], ["a scorekeeper", SCOREKEEPER], ["an ordinary registrant", REGISTRANT], ["a stranger", STRANGER]])("%s: the one uniform 404, the same words as for an unknown competition, and nothing is attempted", async (_label, caller) => {
    const mod = await loadOpenRoute();
    vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: caller });
    const refused = await mod.POST!(post(), ctx(CID));
    const unknown = await mod.POST!(post(), ctx("99999999-9999-4999-8999-999999999999"));
    expect([refused.status, unknown.status]).toEqual([404, 404]);
    expect(await refused.text()).toBe(await unknown.text());
    expect(refused.headers.get("cache-control")).toMatch(/no-store/);
    expect(repo.createLifetimeMatches).not.toHaveBeenCalled();
  });

  it("a revoked organizer — in the application's view or by a race at the database — is the same 404 and says nothing of revocation", async () => {
    const mod = await loadOpenRoute();
    repo.getCompetitionById.mockResolvedValue(competition({ hostAccessRevoked: true }));
    const viaApplication = await mod.POST!(post(), ctx(CID));
    expect(viaApplication.status).toBe(404);
    expect(await viaApplication.json()).toEqual({ error: LIFETIME_MATCHES_NOT_FOUND_MESSAGE });
    repo.getCompetitionById.mockResolvedValue(competition());
    for (const err of [new HostAccessRevokedError(), new CompetitionAccessDeniedError("x"), new CompetitionNotFoundError()]) {
      repo.createLifetimeMatches.mockRejectedValue(err);
      const res = await mod.POST!(post(), ctx(CID));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: LIFETIME_MATCHES_NOT_FOUND_MESSAGE });
    }
  });

  it("every state refusal is a 409 with its stable code and the application's bounded words — including a cancelled competition", async () => {
    const mod = await loadOpenRoute();
    const cases: Array<[Error, string]> = [
      [lifetimeMatchErrorFromDatabase("LIFETIME_MATCHES_DRAW_REQUIRED: raw database words")!, "DRAW_REQUIRED"],
      [lifetimeMatchErrorFromDatabase("LIFETIME_MATCHES_UNAVAILABLE: raw database words")!, "UNAVAILABLE"],
      [lifetimeMatchErrorFromDatabase("LIFETIME_FLOW_NOT_ENABLED: raw database words")!, "NOT_ENABLED"],
      [new CompetitionCancelledError(), "CANCELLED"],
    ];
    for (const [err, expected] of cases) {
      repo.createLifetimeMatches.mockRejectedValue(err);
      const res = await mod.POST!(post(), ctx(CID));
      expect(res.status, expected).toBe(409);
      expect(res.headers.get("cache-control")).toMatch(/no-store/);
      const body = await res.json();
      expect(body.code).toBe(expected);
      expect(JSON.stringify(body)).not.toMatch(/raw database words|LIFETIME_|COMPETITION_CANCELLED/);
    }
  });

  it("an unexpected failure is a generic 500 that leaks nothing of the error, and logs only a code or a name", async () => {
    const mod = await loadOpenRoute();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    repo.createLifetimeMatches.mockRejectedValue(new Error("secret internals 12345"));
    const res = await mod.POST!(post(), ctx(CID));
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
    expect(JSON.stringify(await res.json())).not.toMatch(/secret|12345/);
    expect(logged).not.toMatch(/secret|12345/);
  });
});

const EVIDENCE_ROUTE = "../app/api/gaming/competitions/fixtures/[fixtureId]/evidence/route";
type EvidenceHandler = (request: Request, context: { params: { fixtureId: string } }) => Promise<Response>;
const loadEvidenceRoute = () => import(/* @vite-ignore */ EVIDENCE_ROUTE) as Promise<{ POST: EvidenceHandler }>;

describe("the evidence route: a scheduled fixture's submission is exactly what it was; a match the teams arranged carries its date, time and venue", () => {
  const ORIGINAL = process.env.COMPETITIONS_SCHEMA_READY;
  let repo: ReturnType<typeof makeRepo>;
  const GOALS = [{ scorerGamingMemberId: "m1", competitionTeamId: TEAM_A }];
  const ASSISTS = [{ assistingGamingMemberId: "m2", goalEventIndex: 0 }];
  const ATTESTATIONS = [{ gamingMemberId: "m1", actuallyParticipated: true }];
  const bundle = (over: Record<string, unknown> = {}) => ({ teamAScore: 1, teamBScore: 0, goalEvents: GOALS, assistEvents: ASSISTS, participationAttestations: ATTESTATIONS, penaltyShootoutWinningTeamId: null, ...over });
  const post = (body: unknown) => new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const params = (fixtureId = FX.SEMIFINAL_1) => ({ params: { fixtureId } });

  beforeEach(() => {
    process.env.COMPETITIONS_SCHEMA_READY = "true";
    vi.clearAllMocks();
    repo = makeRepo();
    vi.mocked(httpAuth.getSupabaseCredentials).mockReturnValue({ url: "http://fake", serviceKey: "fake" });
    vi.mocked(httpAuth.buildCompetitionsRepo).mockReturnValue(repo as never);
    vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: SCOREKEEPER });
    return () => { if (ORIGINAL === undefined) delete process.env.COMPETITIONS_SCHEMA_READY; else process.env.COMPETITIONS_SCHEMA_READY = ORIGINAL; };
  });

  it("without match details — absent or null — the existing evidence submission is called with exactly the arguments it always was, and the arranged-match command is never called", async () => {
    const { POST } = await loadEvidenceRoute();
    for (const extra of [{}, { matchDetails: null }, { matchDetails: undefined }]) {
      repo.submitFixtureEvidence.mockClear();
      const res = await POST(post(bundle(extra)), params());
      expect(res.status).toBe(201);
      expect(repo.submitFixtureEvidence).toHaveBeenCalledTimes(1);
      expect(repo.submitFixtureEvidence).toHaveBeenCalledWith(FX.SEMIFINAL_1, SCOREKEEPER, 1, 0, GOALS, ASSISTS, ATTESTATIONS, null);
    }
    expect(repo.submitLifetimeMatchResult).not.toHaveBeenCalled();
  });

  it("with match details, the arranged-match command is called with the details and the existing submission is not — and the scorekeeper is always the session's", async () => {
    const { POST } = await loadEvidenceRoute();
    const res = await POST(post(bundle({
      matchDetails: { playedOn: "2026-12-05", playedAt: "14:30", venue: "  Cancha Sur " },
      // Everything below is client-supplied and must never reach the repository.
      scorekeeperGamingMemberId: STRANGER, appointedScorekeeperGamingMemberId: STRANGER, competitionId: "other", scheduledAt: "2026-01-01T00:00:00Z", timeZone: "Asia/Tokyo",
    })), params());
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ result: RESULT });
    expect(repo.submitLifetimeMatchResult).toHaveBeenCalledTimes(1);
    expect(repo.submitLifetimeMatchResult).toHaveBeenCalledWith(FX.SEMIFINAL_1, SCOREKEEPER, 1, 0, GOALS, ASSISTS, ATTESTATIONS, null, DETAILS);
    expect(repo.submitFixtureEvidence).not.toHaveBeenCalled();
  });

  it("a tied match carries its shootout winner through unchanged, and a replay is a 200", async () => {
    const { POST } = await loadEvidenceRoute();
    repo.submitLifetimeMatchResult.mockResolvedValue({ ...RESULT, alreadySubmitted: true });
    const res = await POST(post(bundle({ teamAScore: 1, teamBScore: 1, penaltyShootoutWinningTeamId: TEAM_B, matchDetails: DETAILS })), params());
    expect(res.status).toBe(200);
    expect(repo.submitLifetimeMatchResult).toHaveBeenCalledWith(FX.SEMIFINAL_1, SCOREKEEPER, 1, 1, GOALS, ASSISTS, ATTESTATIONS, TEAM_B, DETAILS);
  });

  it("malformed match details are a 400 naming every problem, and nothing reaches the repository", async () => {
    const { POST } = await loadEvidenceRoute();
    for (const matchDetails of [{}, "x", 7, [], { playedOn: "2026-02-30", playedAt: "25:00", venue: "" }, { ...DETAILS, timeZone: "UTC" }, { ...DETAILS, venue: "x".repeat(121) }]) {
      const res = await POST(post(bundle({ matchDetails })), params());
      expect(res.status, JSON.stringify(matchDetails)).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("The request is not valid.");
      expect(body.problems.length).toBeGreaterThan(0);
    }
    const all = await (await POST(post(bundle({ matchDetails: { playedOn: "2026-02-30", playedAt: "25:00", venue: "" } })), params())).json();
    expect(all.problems.map((p: { field: string }) => p.field).sort()).toEqual(["matchDetails.playedAt", "matchDetails.playedOn", "matchDetails.venue"]);
    expect(repo.submitLifetimeMatchResult).not.toHaveBeenCalled();
    expect(repo.submitFixtureEvidence).not.toHaveBeenCalled();
  });

  it("the database's refusals about the details and the teams keep their statuses and the application's bounded words", async () => {
    const { POST } = await loadEvidenceRoute();
    for (const [databaseCode, status] of [["MATCH_DETAILS_REQUIRED", 400], ["MATCH_DETAILS_NOT_ACCEPTED", 400], ["MATCH_DETAILS_INVALID", 400], ["MATCH_PLAYED_IN_FUTURE", 400], ["MATCH_TEAMS_NOT_KNOWN", 409]] as const) {
      repo.submitLifetimeMatchResult.mockRejectedValue(translateError({ code: "P0001", message: `${databaseCode}: raw database words` }));
      const res = await POST(post(bundle({ matchDetails: DETAILS })), params());
      expect(res.status, databaseCode).toBe(status);
      expect(JSON.stringify(await res.json()), databaseCode).not.toMatch(/raw database words|MATCH_/);
    }
    // The same refusal reaches a scheduled fixture's submission too (a result sent without details for an arranged match).
    repo.submitFixtureEvidence.mockRejectedValue(translateError({ code: "P0001", message: "MATCH_DETAILS_REQUIRED: raw database words" }));
    const required = await POST(post(bundle()), params());
    expect(required.status).toBe(400);
    expect((await required.json()).error).toBe(new LifetimeMatchError("DETAILS_REQUIRED").message);
  });

  it("the existing refusals are untouched: a caller who is not the scorekeeper is still a 403, and an invalid bundle is still a 400 before any repository call", async () => {
    const { POST } = await loadEvidenceRoute();
    repo.submitLifetimeMatchResult.mockRejectedValue(new CompetitionAccessDeniedError());
    expect((await POST(post(bundle({ matchDetails: DETAILS })), params())).status).toBe(403);
    expect((await POST(post({ teamAScore: "1" }), params())).status).toBe(400);
    expect((await POST(new Request("http://localhost/x", { method: "POST", body: "{nope" }), params())).status).toBe(400);
    expect(repo.submitFixtureEvidence).not.toHaveBeenCalled();
  });

  it("the route reads the scorekeeper only from the verified caller", () => {
    const source = code("app/api/gaming/competitions/fixtures/[fixtureId]/evidence/route.ts");
    expect(source).toMatch(/submitLifetimeMatchResult\(\s*repo, params\.fixtureId, auth\.gamingMemberId,/);
    expect(source).not.toMatch(/body\.(scorekeeper|actor|gamingMemberId|memberId)|\(body as Record<string, unknown>\)\.(?!matchDetails)/);
  });
});

describe("what the organizer's and scorekeeper's fixture read and the competition view add: the recorded date, time and venue, only for a match the teams arranged", () => {
  const fixture =(over: Record<string, unknown> = {}) => ({
    competitionFixtureId: FX.SEMIFINAL_1, competitionId: CID, fixtureRole: "SEMIFINAL_1", scheduledAt: null, teamACompetitionTeamId: TEAM_A, teamBCompetitionTeamId: TEAM_B,
    teamASourceFixtureId: null, teamBSourceFixtureId: null, state: "FINALIZED", scorekeeperGamingMemberId: SCOREKEEPER, createdAt: "2026-12-01T00:00:00Z", ...over,
  });

  describe("GET fixtures/[fixtureId]/admin-detail", () => {
    const ORIGINAL = process.env.COMPETITIONS_SCHEMA_READY;
    const ROUTE = "../app/api/gaming/competitions/fixtures/[fixtureId]/admin-detail/route";
    const get = () => new Request("http://localhost/x", { method: "GET" });
    function detailRepo(fx: Record<string, unknown>) {
      return {
        getFixtureById: vi.fn(async () => fx), getCompetitionById: vi.fn(async () => competition()),
        getCurrentRoster: vi.fn(async () => null), getCheckIns: vi.fn(async () => []), getCurrentAttestations: vi.fn(async () => []), getCurrentEvidence: vi.fn(async () => null),
        getCurrentGoalEvents: vi.fn(async () => []), getCurrentAssistEvents: vi.fn(async () => []), getCurrentShootout: vi.fn(async () => null), getDisputes: vi.fn(async () => []),
        getCurrentFinalization: vi.fn(async () => null), getCompetitionRegistrations: vi.fn(async () => []), getDisplayNames: vi.fn(async () => ({})),
        getLifetimeMatchRecord: vi.fn(async () => RECORD as typeof RECORD | null),
      };
    }
    beforeEach(() => {
      process.env.COMPETITIONS_SCHEMA_READY = "true";
      vi.clearAllMocks();
      vi.mocked(httpAuth.getSupabaseCredentials).mockReturnValue({ url: "http://fake", serviceKey: "fake" });
      vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: ORGANIZER });
      return () => { if (ORIGINAL === undefined) delete process.env.COMPETITIONS_SCHEMA_READY; else process.env.COMPETITIONS_SCHEMA_READY = ORIGINAL; };
    });

    it("an arranged match carries its record for the organizer and for its scorekeeper", async () => {
      const { GET } = await import(/* @vite-ignore */ ROUTE) as { GET: (r: Request, c: { params: { fixtureId: string } }) => Promise<Response> };
      for (const caller of [ORGANIZER, SCOREKEEPER]) {
        const repo = detailRepo(fixture());
        vi.mocked(httpAuth.buildCompetitionsRepo).mockReturnValue(repo as never);
        vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: caller });
        const res = await GET(get(), { params: { fixtureId: FX.SEMIFINAL_1 } });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.matchRecord).toEqual(RECORD);
        expect(body.fixture.scheduledAt).toBeNull();
        expect(repo.getLifetimeMatchRecord).toHaveBeenCalledWith(FX.SEMIFINAL_1);
      }
    });

    it("an arranged match with no result yet has no record key; a scheduled fixture never asks, and its detail has no such key", async () => {
      const { GET } = await import(/* @vite-ignore */ ROUTE) as { GET: (r: Request, c: { params: { fixtureId: string } }) => Promise<Response> };
      const noRecord = detailRepo(fixture({ state: "ROSTER_DECLARED" }));
      noRecord.getLifetimeMatchRecord.mockResolvedValue(null);
      vi.mocked(httpAuth.buildCompetitionsRepo).mockReturnValue(noRecord as never);
      const before = await (await GET(get(), { params: { fixtureId: FX.SEMIFINAL_1 } })).json();
      expect("matchRecord" in before).toBe(false);
      const scheduled = detailRepo(fixture({ scheduledAt: "2026-12-05T20:30:00.000Z" }));
      vi.mocked(httpAuth.buildCompetitionsRepo).mockReturnValue(scheduled as never);
      const body = await (await GET(get(), { params: { fixtureId: FX.SEMIFINAL_1 } })).json();
      expect("matchRecord" in body).toBe(false);
      expect(scheduled.getLifetimeMatchRecord).not.toHaveBeenCalled();
    });

    it("a caller who is neither the organizer nor the scorekeeper is still refused, and the record is never read for them", async () => {
      const { GET } = await import(/* @vite-ignore */ ROUTE) as { GET: (r: Request, c: { params: { fixtureId: string } }) => Promise<Response> };
      const repo = detailRepo(fixture());
      vi.mocked(httpAuth.buildCompetitionsRepo).mockReturnValue(repo as never);
      vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: STRANGER });
      expect((await GET(get(), { params: { fixtureId: FX.SEMIFINAL_1 } })).status).toBe(403);
      expect(repo.getLifetimeMatchRecord).not.toHaveBeenCalled();
    });
  });

  describe("getCompetitionView", () => {
    const evidence = { competitionFixtureEvidenceId: "ev-1", teamAScore: 2, teamBScore: 1 };
    function viewRepo(fixtures: unknown[], record: typeof RECORD | null = RECORD) {
      return {
        getCompetitionById: vi.fn().mockResolvedValue(competition({ state: "COMPLETE" })), getCompetitionTeams: vi.fn().mockResolvedValue([]), getCompetitionFixtures: vi.fn().mockResolvedValue(fixtures),
        getMyRegistration: vi.fn().mockResolvedValue(null), getMyTeamMembership: vi.fn().mockResolvedValue(null), getMyPendingJoinRequest: vi.fn().mockResolvedValue(null),
        getMemberParticipationRecords: vi.fn().mockResolvedValue([]), getDisplayNames: vi.fn().mockResolvedValue({}), getCurrentRoster: vi.fn().mockResolvedValue(null),
        getRegistrationStatus: vi.fn().mockResolvedValue(null), getRegistrationFreeze: vi.fn().mockResolvedValue(null),
        getCurrentEvidence: vi.fn().mockResolvedValue(evidence), getCurrentGoalEvents: vi.fn().mockResolvedValue([]), getCurrentAssistEvents: vi.fn().mockResolvedValue([]),
        getCurrentFinalization: vi.fn().mockResolvedValue(null), getCurrentAttestations: vi.fn().mockResolvedValue([]), getLifetimeMatchRecord: vi.fn().mockResolvedValue(record),
      };
    }

    it("an arranged match with a visible result carries its record, exactly beside its score", async () => {
      const repo = viewRepo([fixture()]);
      const view = await getCompetitionView(repo as never, CID, STRANGER);
      expect(view.fixtures[0].matchRecord).toEqual(RECORD);
      expect(view.fixtures[0].score).toEqual(evidence);
      expect(repo.getLifetimeMatchRecord).toHaveBeenCalledWith(FX.SEMIFINAL_1);
    });

    it("a scheduled fixture, a fixture whose result is not visible yet, and an arranged match without a record never carry the key — and the first two never ask", async () => {
      const scheduled = viewRepo([fixture({ scheduledAt: "2026-12-05T20:30:00.000Z" })]);
      expect("matchRecord" in (await getCompetitionView(scheduled as never, CID, STRANGER)).fixtures[0]).toBe(false);
      expect(scheduled.getLifetimeMatchRecord).not.toHaveBeenCalled();
      const early = viewRepo([fixture({ state: "CHECKIN_OPEN" })]);
      expect("matchRecord" in (await getCompetitionView(early as never, CID, STRANGER)).fixtures[0]).toBe(false);
      expect(early.getLifetimeMatchRecord).not.toHaveBeenCalled();
      const none = viewRepo([fixture()], null);
      expect("matchRecord" in (await getCompetitionView(none as never, CID, STRANGER)).fixtures[0]).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The repository adapter
// ---------------------------------------------------------------------------------------------------------------------------------------------

describe("the repository adapter sends exactly the facts the operations need and never hands on an answer that is not exactly what was promised", () => {
  const sent: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
  /** Answers every request the Supabase client makes with this JSON (the client calls the global fetch at request time). */
  function answer(body: unknown, status = 200) {
    sent.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: { body?: unknown; method?: string }) => {
      sent.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }));
  }
  const repository = () => new SupabaseCompetitionsRepository("http://127.0.0.1:1", "service-key");
  afterEach(() => { vi.unstubAllGlobals(); });

  it("open: sends exactly the competition and the verified caller to the one operation, and returns the three matches", async () => {
    answer(RAW_OPENED);
    expect(await repository().createLifetimeMatches(CID, ORGANIZER)).toEqual(OPENED);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toMatch(/\/rest\/v1\/rpc\/create_lifetime_matches_atomically$/);
    expect(sent[0].body).toEqual({ p_competition_id: CID, p_organizer_gaming_member_id: ORGANIZER });
  });

  it("open: an exact replay is reported as already created", async () => {
    answer({ ...RAW_OPENED, already_created: true });
    expect((await repository().createLifetimeMatches(CID, ORGANIZER)).alreadyCreated).toBe(true);
  });

  it("open: the database's refusals become the typed errors, by their stable codes — the pilot's own flow code included", async () => {
    for (const [databaseCode, expected] of [["LIFETIME_MATCHES_DRAW_REQUIRED", "DRAW_REQUIRED"], ["LIFETIME_MATCHES_UNAVAILABLE", "UNAVAILABLE"], ["LIFETIME_FLOW_NOT_ENABLED", "NOT_ENABLED"]]) {
      answer({ code: "P0001", details: null, hint: null, message: `${databaseCode}: raw words` }, 400);
      const error = await repository().createLifetimeMatches(CID, ORGANIZER).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(LifetimeMatchError);
      expect((error as LifetimeMatchError).code).toBe(expected);
    }
    for (const [databaseCode, ErrorType] of [["COMPETITION_CANCELLED", CompetitionCancelledError], ["COMPETITION_NOT_FOUND", CompetitionNotFoundError], ["HOST_ACCESS_REVOKED", HostAccessRevokedError], ["COMPETITION_ACCESS_DENIED", CompetitionAccessDeniedError]] as const) {
      answer({ code: "P0001", details: null, hint: null, message: `${databaseCode}: raw words` }, 400);
      const error = await repository().createLifetimeMatches(CID, ORGANIZER).then(() => null, (e: unknown) => e);
      expect(error, databaseCode).toBeInstanceOf(ErrorType);
    }
  });

  it("open: an answer that is not exactly the three matches is a failure, never 'nothing yet'", async () => {
    for (const body of [null, {}, { already_created: false }, { already_created: false, fixtures: null }, { already_created: false, fixtures: {} }, { already_created: false, fixtures: { SEMIFINAL_1: FX.SEMIFINAL_1 } }, "matches", []]) {
      answer(body);
      await expect(repository().createLifetimeMatches(CID, ORGANIZER), JSON.stringify(body)).rejects.toThrow();
    }
  });

  it("result: sends the existing bundle plus the details as a wall-clock and a venue — never a zone, a scheduled time or a team", async () => {
    answer({ competition_fixture_evidence_id: RESULT.competitionFixtureEvidenceId, fixture_state: "EVIDENCE_SUBMITTED", already_submitted: false });
    const goals = [{ scorerGamingMemberId: "m1", competitionTeamId: TEAM_A }];
    const result = await repository().submitLifetimeMatchResult(FX.SEMIFINAL_1, SCOREKEEPER, 1, 1, goals, [], [{ gamingMemberId: "m1", actuallyParticipated: true }], TEAM_B, DETAILS);
    expect(result).toEqual(RESULT);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toMatch(/\/rest\/v1\/rpc\/submit_lifetime_match_result_atomically$/);
    expect(sent[0].body).toEqual({
      p_competition_fixture_id: FX.SEMIFINAL_1, p_scorekeeper_gaming_member_id: SCOREKEEPER, p_team_a_score: 1, p_team_b_score: 1, p_goal_events: goals, p_assist_events: [],
      p_participation_attestations: [{ gamingMemberId: "m1", actuallyParticipated: true }], p_penalty_shootout_winning_team_id: TEAM_B, p_played_local: "2026-12-05T14:30:00", p_venue: "Cancha Sur",
    });
    expect(Object.keys(sent[0].body!)).toHaveLength(10);
  });

  it("result: reads the answer whether the service returns it as one row or as a list of one", async () => {
    answer([{ competition_fixture_evidence_id: RESULT.competitionFixtureEvidenceId, fixture_state: "EVIDENCE_SUBMITTED", already_submitted: true }]);
    expect(await repository().submitLifetimeMatchResult(FX.SEMIFINAL_1, SCOREKEEPER, 2, 0, [], [], [], null, DETAILS)).toEqual({ ...RESULT, alreadySubmitted: true });
  });

  it("result: the database's refusals become the typed errors, and the existing ones keep theirs", async () => {
    for (const [databaseCode, expected] of [["MATCH_DETAILS_REQUIRED", "DETAILS_REQUIRED"], ["MATCH_DETAILS_NOT_ACCEPTED", "DETAILS_NOT_ACCEPTED"], ["MATCH_DETAILS_INVALID", "DETAILS_INVALID"], ["MATCH_PLAYED_IN_FUTURE", "PLAYED_IN_FUTURE"], ["MATCH_TEAMS_NOT_KNOWN", "TEAMS_NOT_KNOWN"]]) {
      answer({ code: "P0001", details: null, hint: null, message: `${databaseCode}: raw words` }, 400);
      const error = await repository().submitLifetimeMatchResult(FX.SEMIFINAL_1, SCOREKEEPER, 1, 0, [], [], [], null, DETAILS).then(() => null, (e: unknown) => e);
      expect(error, databaseCode).toBeInstanceOf(LifetimeMatchError);
      expect((error as LifetimeMatchError).code).toBe(expected);
    }
    answer({ code: "P0001", details: null, hint: null, message: "COMPETITION_ACCESS_DENIED: raw words" }, 400);
    const denied = await repository().submitLifetimeMatchResult(FX.SEMIFINAL_1, STRANGER, 1, 0, [], [], [], null, DETAILS).then(() => null, (e: unknown) => e);
    expect(denied).toBeInstanceOf(CompetitionAccessDeniedError);
  });

  it("record: reads one match's record by its fixture and shows the venue-local minute, whatever way the service writes the timestamp", async () => {
    for (const written of ["2026-12-05T14:30:00", "2026-12-05 14:30:00", "2026-12-05T14:30:00.000"]) {
      answer([{ played_local: written, time_zone: "America/Costa_Rica", venue: "Cancha Sur" }]);
      expect(await repository().getLifetimeMatchRecord(FX.SEMIFINAL_1), written).toEqual(RECORD);
      expect(sent[0].method).toBe("GET");
      expect(sent[0].url).toMatch(/\/rest\/v1\/competition_lifetime_match_records\?/);
      expect(decodeURIComponent(sent[0].url)).toMatch(/select=played_local,time_zone,venue/);
      expect(decodeURIComponent(sent[0].url)).toContain(`competition_fixture_id=eq.${FX.SEMIFINAL_1}`);
    }
  });

  it("record: no record is null, and a failed read is a failure", async () => {
    answer([]);
    expect(await repository().getLifetimeMatchRecord(FX.SEMIFINAL_1)).toBeNull();
    answer({ code: "42501", details: null, hint: null, message: "permission denied" }, 403);
    await expect(repository().getLifetimeMatchRecord(FX.SEMIFINAL_1)).rejects.toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The static facts
// ---------------------------------------------------------------------------------------------------------------------------------------------

describe("static facts about the surface", () => {
  it("the matches module has no clock, no randomness and no outside call: the database alone says what is in the future and which teams meet", () => {
    const source = code("lib/gaming/competitions/lifetimeMatches.ts");
    expect(source).not.toMatch(/Date\.now|new Date\(\s*\)|Math\.random|crypto|randomUUID|fetch\(|process\.env|Intl\./);
    // The only Date it touches is calendar arithmetic on a fixed UTC date.
    expect(source.match(/new Date\(/g)).toEqual(["new Date("]);
    expect(source).toMatch(/new Date\(Date\.UTC\(year, month, 0\)\)/);
  });

  it("the opening route accepts no identity, team, pairing or time from the request, and reads nothing from the query, headers or cookies", () => {
    const source = code("app/api/gaming/competitions/[competitionId]/lifetime-matches/route.ts");
    expect(source).not.toMatch(/searchParams|headers\.get|cookies|body\.|\.url\b/);
    expect(source).toMatch(/createLifetimeMatches\(repo, competitionId, auth\.gamingMemberId\)/);
  });

  it("the repository adapter sends the opening operation exactly two facts and the result operation exactly ten", () => {
    const source = code("lib/gaming/competitions/db/supabaseCompetitionsRepository.ts");
    const open = /rpc\("create_lifetime_matches_atomically", \{([^}]*)\}/.exec(source);
    expect(open && open[1].match(/\bp_[a-z_]+/g)).toEqual(["p_competition_id", "p_organizer_gaming_member_id"]);
    const result = /rpc\("submit_lifetime_match_result_atomically", \{([^}]*)\}/.exec(source);
    expect(result && result[1].match(/\bp_[a-z_]+/g)).toEqual([
      "p_competition_fixture_id", "p_scorekeeper_gaming_member_id", "p_team_a_score", "p_team_b_score", "p_goal_events", "p_assist_events", "p_participation_attestations",
      "p_penalty_shootout_winning_team_id", "p_played_local", "p_venue",
    ]);
  });

  it("the new tests are registered in the explicit lists", () => {
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    for (const file of ["competitionLifetimeMatches.test.ts", "competitionLifetimeMatchesPage.test.ts", "competitionLifetimeMatchesMigration.test.ts"]) {
      expect(scripts.test, file).toContain(`__tests__/${file}`);
      expect(scripts["test:contract"], file).not.toContain(`__tests__/${file}`);
    }
    expect(scripts["test:contract"]).toContain("__tests__/competitionLifetimeResultsSupabase.contract.test.ts");
    expect(scripts.test).not.toContain("competitionLifetimeResultsSupabase.contract.test.ts");
  });
});
