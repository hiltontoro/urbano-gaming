import type { CompetitionLifetimeMatchStore, CompetitionsRepository } from "./db/competitionsRepository";
import type {
  AssistEventInput, CreateLifetimeMatchesResult, FixtureRole, GoalEventInput, MatchDetailsInput, ParticipationAttestationInput, SubmitFixtureEvidenceResult,
} from "./types";
import { CompetitionAccessDeniedError, CompetitionCancelledError, CompetitionNotFoundError, HostAccessRevokedError } from "./types";
import { isActiveOrganizer } from "./organizerAccess";
import type { PlanningViolation } from "./planning";

/**
 * UG-CR-GATE-CFM-027 — the matches of an invite-only pilot, from its permanent draw to its champion (application side).
 *
 * The decisions are the database's, made inside its atomic operations: who may open the matches (the competition's own ACTIVE organizer, exactly and null-safely, with
 * the host-revocation guard), which teams meet (the stored draw's: positions 1 and 2 play the first semifinal, 3 and 4 the second, and the final takes the winner of each),
 * who the eligible players are (the frozen accepted roster of each team, written by the database), who may submit a result (the scorekeeper appointed to that match, exactly
 * as for any fixture), what a result must contain, and who finalizes (the organizer, through the existing finalization). This module holds only what the application adds:
 * the strict request shapes, the typed refusals with their stable codes and the application's own wording, and the commands behind the routes.
 *
 * A pilot's teams arrange their matches outside the application. A match therefore has no scheduled time: the date, time and venue it was actually played at are submitted
 * with its result and recorded with it. The venue's own clock is the competition's plan's; the browser sends a calendar date and a wall-clock time and never a zone.
 *
 * What a client can NEVER send: a team, a pairing, a draw, a roster, a role, a scheduled time, a winner, a champion, an organizer or member identifier. Opening the
 * matches takes no input at all; a result's match details are exactly `{ playedOn, playedAt, venue }` and the scorekeeper is always the verified caller.
 *
 * Errors are defined here, not in types.ts: the database's words never reach a browser, the application's do.
 */

export type LifetimeMatchCode =
  | "NOT_AVAILABLE"
  | "DRAW_REQUIRED"
  | "UNAVAILABLE"
  | "NOT_ENABLED"
  | "CANCELLED"
  | "DETAILS_REQUIRED"
  | "DETAILS_NOT_ACCEPTED"
  | "DETAILS_INVALID"
  | "PLAYED_IN_FUTURE"
  | "TEAMS_NOT_KNOWN";

const MESSAGES: Record<LifetimeMatchCode, string> = {
  NOT_AVAILABLE: "There are no matches here that you can act on.",
  DRAW_REQUIRED: "The matches are made from the draw, and no draw has been made yet.",
  UNAVAILABLE: "The matches cannot be opened in this state of the competition.",
  NOT_ENABLED: "This competition does not have team entries, so it has no draw to make matches from.",
  CANCELLED: "This competition has been cancelled, so its matches are not opened.",
  DETAILS_REQUIRED: "A result of this match must be submitted by its scorekeeper with the date, time and venue it was played.",
  DETAILS_NOT_ACCEPTED: "The date, time and venue are recorded only for matches the teams arrange themselves.",
  DETAILS_INVALID: "Give the date, time and venue the match was played at: a real date, a time on the venue's clock that exists exactly once, and a venue of 1 to 120 characters.",
  PLAYED_IN_FUTURE: "A result is recorded after the match has been played, so the date and time cannot be in the future.",
  TEAMS_NOT_KNOWN: "Both teams of this match must be known before a winner can be recorded. The final waits for both semifinal winners.",
};

const STATUS: Record<LifetimeMatchCode, number> = {
  NOT_AVAILABLE: 404,
  DRAW_REQUIRED: 409,
  UNAVAILABLE: 409,
  NOT_ENABLED: 409,
  CANCELLED: 409,
  DETAILS_REQUIRED: 400,
  DETAILS_NOT_ACCEPTED: 400,
  DETAILS_INVALID: 400,
  PLAYED_IN_FUTURE: 400,
  TEAMS_NOT_KNOWN: 409,
};

/** A refusal of a match operation. The code is stable and bounded; the wording is the application's, never the database's. */
export class LifetimeMatchError extends Error {
  readonly code: LifetimeMatchCode;
  readonly status: number;
  constructor(code: LifetimeMatchCode) {
    super(MESSAGES[code]);
    this.name = "LifetimeMatchError";
    this.code = code;
    this.status = STATUS[code];
  }
}

/** Every reason a request is not acceptable. Always a 400 at the boundary. */
export class LifetimeMatchValidationError extends Error {
  readonly violations: readonly PlanningViolation[];
  constructor(violations: readonly PlanningViolation[]) {
    super("The request is not valid.");
    this.name = "LifetimeMatchValidationError";
    this.violations = violations;
  }
}

/**
 * The database's coded refusals (each is the start of a P0001 message, `CODE: ...`). LIFETIME_FLOW_NOT_ENABLED is the pilot flow's own existing code and is
 * therefore translated here and not by the shared repository table, which must never match a code the pilot's own table already owns.
 */
export const LIFETIME_MATCH_DATABASE_CODES: ReadonlyArray<readonly [string, LifetimeMatchCode]> = [
  ["LIFETIME_MATCHES_DRAW_REQUIRED", "DRAW_REQUIRED"],
  ["LIFETIME_MATCHES_UNAVAILABLE", "UNAVAILABLE"],
  ["LIFETIME_FLOW_NOT_ENABLED", "NOT_ENABLED"],
  ["MATCH_DETAILS_REQUIRED", "DETAILS_REQUIRED"],
  ["MATCH_DETAILS_NOT_ACCEPTED", "DETAILS_NOT_ACCEPTED"],
  ["MATCH_DETAILS_INVALID", "DETAILS_INVALID"],
  ["MATCH_PLAYED_IN_FUTURE", "PLAYED_IN_FUTURE"],
  ["MATCH_TEAMS_NOT_KNOWN", "TEAMS_NOT_KNOWN"],
];

/** The typed error for a refusal raised inside the database, or null when the message is not one of this gate's. Only the codes — never the words — are used. */
export function lifetimeMatchErrorFromDatabase(message: string): LifetimeMatchError | null {
  if (typeof message !== "string" || message === "") return null;
  for (const [databaseCode, code] of LIFETIME_MATCH_DATABASE_CODES) {
    if (message.includes(databaseCode)) return new LifetimeMatchError(code);
  }
  return null;
}

/** The one sentence the opening route says when the caller has no part in a competition's matches. It names nothing: not the competition, the state or the roles. */
export const LIFETIME_MATCHES_NOT_FOUND_MESSAGE = "Matches were not found for this competition.";

/**
 * How a failed operation to open the matches is answered. Everything that means "you have no part in this" — the uniform not-available, and the database's own
 * ownership, revocation and not-found refusals (which a race can still produce after the application's check) — is the same 404 with the same words. An invalid input is
 * a 400 with every problem; every other typed refusal is its own status with its stable code and the application's bounded wording. Anything else is not this gate's: null.
 */
export function lifetimeMatchesFailure(err: unknown): { status: number; body: { error: string; code?: LifetimeMatchCode; problems?: readonly PlanningViolation[] } } | null {
  if (err instanceof LifetimeMatchValidationError) return { status: 400, body: { error: err.message, problems: err.violations } };
  if (err instanceof CompetitionNotFoundError || err instanceof CompetitionAccessDeniedError || err instanceof HostAccessRevokedError
      || (err instanceof LifetimeMatchError && err.code === "NOT_AVAILABLE")) {
    return { status: 404, body: { error: LIFETIME_MATCHES_NOT_FOUND_MESSAGE } };
  }
  // The existing refusal of a cancelled competition (the shared repository table owns its code): answered with this gate's own bounded wording and a stable code.
  if (err instanceof CompetitionCancelledError) {
    const cancelled = new LifetimeMatchError("CANCELLED");
    return { status: cancelled.status, body: { error: cancelled.message, code: cancelled.code } };
  }
  if (err instanceof LifetimeMatchError) return { status: err.status, body: { error: err.message, code: err.code } };
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Everything a client might send to choose, steer or name who is acting when the matches are opened. Naming one is refused as such (not merely as "unknown"). */
const FORBIDDEN_FIELDS: ReadonlySet<string> = new Set([
  "teams", "team", "teamIds", "order", "drawOrder", "pairing", "pairings", "semifinals", "semifinal", "final", "bracket", "fixtures", "fixture", "role", "fixtureRole", "roles",
  "draw", "drawId", "seed", "format", "formatKey", "activityKey", "roster", "rosters", "players", "scheduledAt", "schedule", "time", "date", "venue",
  "organizer", "organizerId", "organizerGamingMemberId", "gamingMemberId", "memberId", "member", "captain", "captainId", "actor", "actorId", "winner", "champion", "state", "competitionId",
]);

/** The body of a request to open the matches: nothing at all (an empty object, or no body). The matches are the draw's; nothing is chosen. */
export function parseOpenMatchesRequest(body: unknown): void {
  if (body === undefined || body === null) return;
  if (!isPlainObject(body)) throw new LifetimeMatchValidationError([{ field: "request", code: "REQUEST_NOT_OBJECT", message: "The request must be an object." }]);
  const violations: PlanningViolation[] = [];
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_FIELDS.has(key)) violations.push({ field: key, code: "FORBIDDEN_FIELD", message: "The matches are made by the server alone, from the draw; this cannot be supplied." });
    else violations.push({ field: key, code: "UNKNOWN_FIELD", message: "This field is not part of the request." });
  }
  if (violations.length > 0) throw new LifetimeMatchValidationError(violations);
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
// C0 and C1 controls, plus line and paragraph separators: nothing a place name needs, and each is a way to make one name look like another.
const CONTROL_PATTERN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
export const MATCH_VENUE_MAX = 120;

/** True for a real Gregorian calendar date written `YYYY-MM-DD` (no 30 February, no month 13). */
function isRealDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/**
 * The match details of a result, judged strictly: exactly the three keys, a real date, a real 24-hour time to the minute, and a venue. The database judges them again
 * (and also that the time exists exactly once on the venue's clock and is not in the future); this only gives the scorekeeper every problem at once.
 */
export function parseMatchDetails(value: unknown): MatchDetailsInput {
  if (!isPlainObject(value)) throw new LifetimeMatchValidationError([{ field: "matchDetails", code: "REQUEST_NOT_OBJECT", message: "The match details must be an object." }]);
  const violations: PlanningViolation[] = [];
  for (const key of Object.keys(value)) {
    if (key !== "playedOn" && key !== "playedAt" && key !== "venue") violations.push({ field: `matchDetails.${key}`, code: "UNKNOWN_FIELD", message: "This field is not part of the match details." });
  }
  const playedOn = value.playedOn;
  const playedAt = value.playedAt;
  const venue = value.venue;
  if (typeof playedOn !== "string" || !isRealDate(playedOn)) violations.push({ field: "matchDetails.playedOn", code: "DATE_INVALID", message: "Give the date the match was played, as a real calendar date." });
  if (typeof playedAt !== "string" || !TIME_PATTERN.test(playedAt)) violations.push({ field: "matchDetails.playedAt", code: "TIME_INVALID", message: "Give the time the match was played, as hours and minutes on a 24-hour clock." });
  let trimmed = "";
  if (typeof venue !== "string") {
    violations.push({ field: "matchDetails.venue", code: "VENUE_INVALID", message: `Give the venue the match was played at (1 to ${MATCH_VENUE_MAX} characters).` });
  } else {
    trimmed = venue.trim();
    if (trimmed === "" || Array.from(trimmed).length > MATCH_VENUE_MAX || CONTROL_PATTERN.test(trimmed)) {
      violations.push({ field: "matchDetails.venue", code: "VENUE_INVALID", message: `Give the venue the match was played at (1 to ${MATCH_VENUE_MAX} characters, no control characters).` });
    }
  }
  if (violations.length > 0) throw new LifetimeMatchValidationError(violations);
  return { playedOn: playedOn as string, playedAt: playedAt as string, venue: trimmed };
}

/** The local wall-clock the database receives: `YYYY-MM-DDTHH:MM:00`, no zone. The zone is the competition's own plan's and is never sent. */
export function matchLocalTimestamp(details: MatchDetailsInput): string {
  return `${details.playedOn}T${details.playedAt}:00`;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// What the database returns
// ---------------------------------------------------------------------------------------------------------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CaptainMatchReport {
  teamAScore: number;
  teamBScore: number;
  shootoutWinner: "A" | "B" | null;
  participantIds: string[];
}

export function parseCaptainMatchScore(input: Record<string, unknown>): Omit<CaptainMatchReport, "participantIds"> {
  const invalid = (field: string, message: string): never => {
    throw new LifetimeMatchValidationError([{ field, code: "INVALID_VALUE", message }]);
  };
  const score = (value: unknown, field: string): number => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 2147483647) {
      return invalid(field, "Give a whole, nonnegative score.");
    }
    return value;
  };
  const teamAScore = score(input.teamAScore, "teamAScore");
  const teamBScore = score(input.teamBScore, "teamBScore");
  const shootoutWinner = input.shootoutWinner;
  if (shootoutWinner !== null && shootoutWinner !== "A" && shootoutWinner !== "B") {
    return invalid("shootoutWinner", "Choose one of the two teams for the shootout.");
  }
  if ((teamAScore === teamBScore) !== (shootoutWinner !== null)) {
    return invalid("shootoutWinner", "A shootout winner is required only for a tied score.");
  }
  return { teamAScore, teamBScore, shootoutWinner };
}

/** The fixture defines team A and B. The session and the database alone establish the captain's side. */
export function parseCaptainMatchReport(input: unknown): CaptainMatchReport {
  const invalid = (field: string, message: string): never => {
    throw new LifetimeMatchValidationError([{ field, code: "INVALID_VALUE", message }]);
  };
  if (!isPlainObject(input)) return invalid("report", "Give the match report.");
  const keys = ["teamAScore", "teamBScore", "shootoutWinner", "participantIds"];
  if (Object.keys(input).length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(input, key))) {
    return invalid("report", "Give only the score, shootout winner and participants.");
  }
  const { teamAScore, teamBScore, shootoutWinner } = parseCaptainMatchScore(input);
  if (!Array.isArray(input.participantIds) || input.participantIds.length < 4) {
    return invalid("participantIds", "Select at least four players who took part for your team.");
  }
  const participantIds: string[] = [];
  for (const id of input.participantIds) {
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) return invalid("participantIds", "Select players from your roster.");
    participantIds.push(id.toLowerCase());
  }
  if (new Set(participantIds).size !== participantIds.length) {
    return invalid("participantIds", "Select each player only once.");
  }
  return { teamAScore, teamBScore, shootoutWinner, participantIds: participantIds.sort() };
}

const ROLES: readonly FixtureRole[] = ["SEMIFINAL_1", "SEMIFINAL_2", "FINAL"];

/** The matches the database made, in the application's shape. Every field is copied by name and judged strictly; anything that is not exactly this shape is a failure. */
export function lifetimeMatchesFromDatabase(raw: unknown): CreateLifetimeMatchesResult {
  const bad = () => new Error("The recorded matches could not be read.");
  if (!isPlainObject(raw) || typeof raw.already_created !== "boolean" || !isPlainObject(raw.fixtures)) throw bad();
  const fixtures = raw.fixtures;
  const keys = Object.keys(fixtures).sort();
  if (keys.length !== ROLES.length || keys.join(",") !== [...ROLES].sort().join(",")) throw bad();
  return {
    alreadyCreated: raw.already_created,
    fixtures: ROLES.map((fixtureRole) => {
      const id = fixtures[fixtureRole];
      if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw bad();
      return { competitionFixtureId: id, fixtureRole };
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------------------------------------------------------

export type LifetimeMatchesRepository = Pick<CompetitionsRepository, "getCompetitionById"> & CompetitionLifetimeMatchStore;

/**
 * OPEN_LIFETIME_MATCHES. The same decisions are made again, atomically and under a lock, inside the database; this check decides first so that a caller who is not the
 * active organizer never learns anything about the competition (the database is not even asked). The organizer is always the verified caller, and nothing is chosen.
 */
export async function createLifetimeMatches(repo: LifetimeMatchesRepository, competitionId: string, callerGamingMemberId: string): Promise<CreateLifetimeMatchesResult> {
  const competition = await repo.getCompetitionById(competitionId);
  if (!competition || !isActiveOrganizer(competition, callerGamingMemberId)) throw new LifetimeMatchError("NOT_AVAILABLE");
  return repo.createLifetimeMatches(competitionId, callerGamingMemberId);
}

/**
 * SUBMIT_LIFETIME_MATCH_RESULT: the existing evidence submission — the same scorekeeper, the same checks, the same refusals — with the date, time and venue the match was
 * played at, recorded once in the same transaction. The scorekeeper is always the verified caller.
 */
export function submitLifetimeMatchResult(
  repo: Pick<CompetitionLifetimeMatchStore, "submitLifetimeMatchResult">,
  competitionFixtureId: string,
  scorekeeperGamingMemberId: string,
  teamAScore: number,
  teamBScore: number,
  goalEvents: GoalEventInput[],
  assistEvents: AssistEventInput[],
  participationAttestations: ParticipationAttestationInput[],
  penaltyShootoutWinningTeamId: string | null,
  matchDetails: MatchDetailsInput
): Promise<SubmitFixtureEvidenceResult> {
  return repo.submitLifetimeMatchResult(
    competitionFixtureId, scorekeeperGamingMemberId, teamAScore, teamBScore, goalEvents, assistEvents, participationAttestations, penaltyShootoutWinningTeamId, matchDetails
  );
}
