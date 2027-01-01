import { EarlyStartNotApprovedError, StartTimeError } from "../../organizers/start";
import { BeforeCompetitionStartError } from "../beforeStart";
import { isTournamentStructure } from "../tournamentStructure";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { CompetitionsRepository, CompetitionAdministrationReads, CompetitionPlanningStore, CompetitionPlanAmendmentStore, CompetitionDrawStore, CompetitionScheduleProposalStore, CompetitionSchedulePublicationStore, CompetitionLifetimeMatchStore } from "./competitionsRepository";
import type {
  CompetitionRecord, CompetitionTeamRecord, CompetitionRegistrationRecord, CompetitionJoinRequestRecord,
  CompetitionTeamMembershipRecord, CompetitionFixtureRecord, CompetitionRosterRevisionRecord,
  CompetitionCheckInRecord, CompetitionParticipationAttestationRecord, CompetitionFixtureEvidenceRecord,
  SoccerGoalEventRecord, SoccerAssistEventRecord, SoccerPenaltyShootoutRecord, CompetitionDisputeRecord,
  CompetitionFixtureFinalizationRecord, CompetitionMemberParticipationRecord, GoalEventInput, AssistEventInput,
  ParticipationAttestationInput, CompetitionPlanningPlan, CompetitionPlanningRevisionRecord, SavePlanningRevisionResult,
  RegistrationStatusRead, RegistrationFreezeRecord, PlanAmendmentFacts, PlanAmendmentDecision, PlanAmendmentStatusRecord, ProposePlanAmendmentResult,
  DecidePlanAmendmentResult, WithdrawPlanAmendmentResult, CompetitionDrawRead, CreateCompetitionDrawResult, ScheduleRequestPlacement, CreateScheduleProposalResult, ScheduleProposalRead, PublishScheduledCompetitionResult,
  MatchDetailsInput, LifetimeMatchRecord, CreateLifetimeMatchesResult,
} from "../types";
import { PlanningIntentMismatchError, PlanningValidationError, formatUtcOffset, planToRpcPayload, planningValidationFromDatabase } from "../planning";
import { PlanAmendmentValidationError, planAmendmentErrorFromDatabase, planAmendmentRpcPayload, planAmendmentStatusFromDatabase } from "../planAmendment";
import { registrationFreezeErrorFromDatabase, registrationOpeningErrorFromDatabase } from "../registrationFreeze";
import { assertDrawVerifies, drawErrorFromDatabase, drawRecordFromDatabase } from "../draw";
import { lifetimeMatchErrorFromDatabase, lifetimeMatchesFromDatabase, matchLocalTimestamp } from "../lifetimeMatches";
import { assertScheduleProposalVerifies, scheduleProposalErrorFromDatabase, scheduleProposalRecordFromDatabase, scheduleReadFromDatabase, scheduleRpcPlacements } from "../scheduleProposal";
import { assertSchedulePublicationVerifies, schedulePublicationErrorFromDatabase, schedulePublicationRecordFromDatabase } from "../schedulePublication";
import {
  CompetitionNotFoundError, CompetitionAccessDeniedError, OperationalAuthorityRequiredError, CompetitionNotDraftError,
  CompetitionTeamCountInvalidError, CompetitionPairingInvalidError, CompetitionNotPublishedError, CompetitionTeamNotFoundError,
  CompetitionRegistrationRequiredError, AlreadyTeamMemberError, DuplicatePendingJoinRequestError, JoinRequestNotFoundError,
  JoinRequestNotPendingError, NotTeamCaptainError, JoinRequestNotRejectedError, JoinRequestAlreadyReviewedError,
  ReasonRequiredError, InvalidDecisionError, FixtureNotFoundError, FixtureNotOpenForRosterError, RosterMemberNotApprovedError, EmptyRosterError, DuplicateRosterEntryError,
  ScorekeeperConflictOfInterestError, FixtureNotReadyForCheckinError, NotOnRosterError, FixtureNotInEvidencePhaseError,
  InvalidScoreError, ShootoutRequiredError, InvalidShootoutWinnerError, InvalidGoalTeamError, EvidenceParticipantNotAttestedError,
  CaptainReportsRequiredError,
  InvalidAssistError, RegulationScoreEventMismatchError, FixtureNotReadyToFinalizeError, EvidenceMissingError,
  InvalidForfeitingTeamError, UnsupportedActivityKeyError, MinimumParticipationNotMetError,
  UnsupportedTargetFactTypeError, TargetFactNotFoundError, TargetFactFixtureMismatchError,
  TargetFactNotCurrentError, DisputeNotAuthorizedError,
  CompetitionNotReadyToPublishError, TeamRegistrationNotOpenError, TeamRegistrationCapacityNotReachedError,
  TeamCapacityReachedError, TeamDecisionAlreadyMadeError, DuplicateTeamNameError, AlreadyCaptainOrMemberError,
  TeamNotAcceptedError, CompetitionNotCancellableError, CompetitionCancelledError, HostAccessRevokedError, FixtureTeamScopeError,
} from "../types";

/**
 * The threshold a MINIMUM_PARTICIPATION_NOT_MET refusal states ("at least N actually-participating"): each format has its own (UG-CR-GATE-SSS-001).
 * Only a whole number from 1 to 8 is believed; anything else yields null, so the error states no number rather than inventing one.
 */
function minimumParticipationFrom(message: string): number | null {
  const match = /at least (\d{1,2}) actually-participating/.exec(message);
  const minimum = match ? Number(match[1]) : NaN;
  return Number.isInteger(minimum) && minimum >= 1 && minimum <= 8 ? minimum : null;
}

/** Translates a P0001-coded RPC error into its typed domain error. Exported so contract tests can translate the one raw-RPC signature the repository itself does not call. */
export function translateError(error: { code?: string; message?: string }): Error {
  const msg = typeof error.message === "string" ? error.message : "";
  const table: Array<[string, () => Error]> = [
    // UG-CR-GATE-CFM-027: the refusals about the date, time and venue of a match the teams arranged, and about a match whose teams are not both known yet, have their own typed
    // error (the shared status table asks it for its status). They come first, as the entries below did: a code is matched by containment, in this order. Opening the matches
    // is translated by its own method, so the pilot's own code (LIFETIME_FLOW_NOT_ENABLED) is never matched here.
    ["MATCH_DETAILS_REQUIRED", () => lifetimeMatchErrorFromDatabase(msg)!],
    ["MATCH_DETAILS_NOT_ACCEPTED", () => lifetimeMatchErrorFromDatabase(msg)!],
    ["MATCH_DETAILS_INVALID", () => lifetimeMatchErrorFromDatabase(msg)!],
    ["MATCH_PLAYED_IN_FUTURE", () => lifetimeMatchErrorFromDatabase(msg)!],
    ["MATCH_TEAMS_NOT_KNOWN", () => lifetimeMatchErrorFromDatabase(msg)!],
    // UG-CR-GATE-SSS-025: the schedule publication's refusals — and the manual publication's retirement for a competition that belongs to the schedule journey — have their own
    // typed errors (the shared status table does not know them; the publish route answers for them). They come first, as the proposal, draw, amendment and freeze entries did:
    // a code is matched by containment, in this order. The not-publishable code carries the stable code of the rule it breaks.
    ["SCHEDULE_PROPOSAL_PUBLICATION_REQUIRED", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_NOT_PUBLISHABLE", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_INVALID", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_WRONG_STATE", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_FREEZE_REQUIRED", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_FREEZE_INCONSISTENT", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_DRAW_REQUIRED", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_PLAN_REQUIRED", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_AMENDMENT_PENDING", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_DRAW_NOT_VERIFIABLE", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_PROPOSAL_NOT_FOUND", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_PROPOSAL_SUPERSEDED", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_PROPOSAL_STALE", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_PROPOSAL_NOT_VERIFIABLE", () => schedulePublicationErrorFromDatabase(msg)!],
    ["SCHEDULE_PUBLICATION_CONFLICT", () => schedulePublicationErrorFromDatabase(msg)!],
    // UG-CR-GATE-SSS-022: the schedule proposal's refusals have their own typed errors (the shared status table does not know them; the proposal route answers for them). They
    // come first, as the draw, amendment and freeze entries did: a code is matched by containment, in this order. The validation code carries the stable code of the rule.
    ["SCHEDULE_PROPOSAL_INVALID", () => scheduleProposalErrorFromDatabase(msg)!],
    ["SCHEDULE_PROPOSAL_WRONG_STATE", () => scheduleProposalErrorFromDatabase(msg)!],
    ["SCHEDULE_PROPOSAL_FREEZE_REQUIRED", () => scheduleProposalErrorFromDatabase(msg)!],
    ["SCHEDULE_PROPOSAL_FREEZE_INCONSISTENT", () => scheduleProposalErrorFromDatabase(msg)!],
    ["SCHEDULE_PROPOSAL_DRAW_REQUIRED", () => scheduleProposalErrorFromDatabase(msg)!],
    ["SCHEDULE_PROPOSAL_PLAN_REQUIRED", () => scheduleProposalErrorFromDatabase(msg)!],
    ["SCHEDULE_PROPOSAL_AMENDMENT_PENDING", () => scheduleProposalErrorFromDatabase(msg)!],
    ["SCHEDULE_PROPOSAL_INTENT_MISMATCH", () => scheduleProposalErrorFromDatabase(msg)!],
    // UG-CR-GATE-SSS-019: the draw's refusals have their own typed errors (the shared status table does not know them; the draw route answers for them). They come
    // first, as the amendment and freeze entries did: a code is matched by containment, in this order.
    ["COMPETITION_DRAW_WRONG_STATE", () => drawErrorFromDatabase(msg)!],
    ["COMPETITION_DRAW_FREEZE_REQUIRED", () => drawErrorFromDatabase(msg)!],
    ["COMPETITION_DRAW_FREEZE_INCONSISTENT", () => drawErrorFromDatabase(msg)!],
    ["COMPETITION_DRAW_TEAM_COUNT", () => drawErrorFromDatabase(msg)!],
    ["COMPETITION_DRAW_AMENDMENT_PENDING", () => drawErrorFromDatabase(msg)!],
    ["COMPETITION_DRAW_ALREADY_DRAWN", () => drawErrorFromDatabase(msg)!],
    // UG-CR-GATE-SSS-011: the plan-amendment refusals have their own typed errors (the shared status table does not know them; the three amendment routes
    // answer for them). They come first, as the freeze entries did: a code is matched by containment, in this order.
    ["PLAN_AMENDMENT_INVALID", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_NOT_AVAILABLE", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_WINDOW_CLOSED", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_LEAD_TIME", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_STALE", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_EXPIRED", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_NOT_PENDING", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_DECISION_CONFLICT", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_INTENT_MISMATCH", () => planAmendmentErrorFromDatabase(msg)!],
    ["PLAN_AMENDMENT_FREEZE_INCONSISTENT", () => planAmendmentErrorFromDatabase(msg)!],
    // UG-CR-GATE-SSS-007: the opening and freeze refusals have their own typed errors (the shared status table does not know them; the two routes that
    // raise them answer for them). A deadline or freeze refusal of any OTHER write uses the existing TEAM_REGISTRATION_NOT_OPEN code below.
    ["REGISTRATION_OPENING_PLAN_MISSING", () => registrationOpeningErrorFromDatabase(msg)!],
    ["REGISTRATION_OPENING_PLAN_INVALID", () => registrationOpeningErrorFromDatabase(msg)!],
    ["REGISTRATION_OPENING_DEADLINE_EXPIRED", () => registrationOpeningErrorFromDatabase(msg)!],
    ["REGISTRATION_FREEZE_PLAN_MISSING", () => registrationFreezeErrorFromDatabase(msg)!],
    ["REGISTRATION_FREEZE_PLAN_INVALID", () => registrationFreezeErrorFromDatabase(msg)!],
    ["REGISTRATION_FREEZE_DEADLINE_NOT_REACHED", () => registrationFreezeErrorFromDatabase(msg)!],
    ["REGISTRATION_FREEZE_PENDING_PROPOSALS", () => registrationFreezeErrorFromDatabase(msg)!],
    ["REGISTRATION_FREEZE_PENDING_JOIN_REQUESTS", () => registrationFreezeErrorFromDatabase(msg)!],
    ["REGISTRATION_FREEZE_ROSTER_BELOW_MINIMUM", () => registrationFreezeErrorFromDatabase(msg)!],
    ["REGISTRATION_FREEZE_ROSTER_ABOVE_MAXIMUM", () => registrationFreezeErrorFromDatabase(msg)!],
    ["REGISTRATION_FREEZE_MEMBER_CONFLICT", () => registrationFreezeErrorFromDatabase(msg)!],
    ["PLANNING_INTENT_MISMATCH", () => new PlanningIntentMismatchError()],
    ["PLANNING_INVALID", () => planningValidationFromDatabase(msg)],
    ["START_OUT_OF_WINDOW", () => new StartTimeError()],
    ["EARLY_START_NOT_APPROVED", () => new EarlyStartNotApprovedError()],
    ["BEFORE_COMPETITION_START", () => new BeforeCompetitionStartError()],
    ["OPERATIONAL_AUTHORITY_REQUIRED", () => new OperationalAuthorityRequiredError()],
    ["UNSUPPORTED_ACTIVITY_KEY", () => new UnsupportedActivityKeyError()],
    ["COMPETITION_NOT_FOUND", () => new CompetitionNotFoundError()],
    ["COMPETITION_ACCESS_DENIED", () => new CompetitionAccessDeniedError(msg)],
    ["COMPETITION_NOT_DRAFT", () => new CompetitionNotDraftError()],
    ["COMPETITION_TEAM_COUNT_INVALID", () => new CompetitionTeamCountInvalidError(msg)],
    ["COMPETITION_PAIRING_INVALID", () => new CompetitionPairingInvalidError(msg)],
    ["COMPETITION_NOT_PUBLISHED", () => new CompetitionNotPublishedError()],
    ["COMPETITION_TEAM_NOT_FOUND", () => new CompetitionTeamNotFoundError()],
    ["COMPETITION_REGISTRATION_REQUIRED", () => new CompetitionRegistrationRequiredError()],
    ["ALREADY_TEAM_MEMBER", () => new AlreadyTeamMemberError()],
    ["DUPLICATE_PENDING_JOIN_REQUEST", () => new DuplicatePendingJoinRequestError()],
    ["JOIN_REQUEST_NOT_FOUND", () => new JoinRequestNotFoundError()],
    ["JOIN_REQUEST_NOT_PENDING", () => new JoinRequestNotPendingError()],
    ["NOT_TEAM_CAPTAIN", () => new NotTeamCaptainError(msg)],
    ["JOIN_REQUEST_NOT_REJECTED", () => new JoinRequestNotRejectedError()],
    ["JOIN_REQUEST_ALREADY_REVIEWED", () => new JoinRequestAlreadyReviewedError()],
    ["REASON_REQUIRED", () => new ReasonRequiredError(msg)],
    ["INVALID_DECISION", () => new InvalidDecisionError()],
    ["FIXTURE_NOT_FOUND", () => new FixtureNotFoundError()],
    ["FIXTURE_NOT_OPEN_FOR_ROSTER", () => new FixtureNotOpenForRosterError()],
    ["ROSTER_MEMBER_NOT_APPROVED", () => new RosterMemberNotApprovedError(msg)],
    ["EMPTY_ROSTER", () => new EmptyRosterError()],
    ["DUPLICATE_ROSTER_ENTRY", () => new DuplicateRosterEntryError()],
    ["SCOREKEEPER_CONFLICT_OF_INTEREST", () => new ScorekeeperConflictOfInterestError(msg)],
    ["CAPTAIN_MATCH_REQUIRES_REPORTS", () => new CaptainReportsRequiredError()],
    ["FIXTURE_NOT_READY_FOR_CHECKIN", () => new FixtureNotReadyForCheckinError()],
    ["NOT_ON_ROSTER", () => new NotOnRosterError()],
    ["FIXTURE_NOT_IN_EVIDENCE_PHASE", () => new FixtureNotInEvidencePhaseError()],
    ["INVALID_SCORE", () => new InvalidScoreError()],
    ["SHOOTOUT_REQUIRED", () => new ShootoutRequiredError()],
    ["INVALID_SHOOTOUT_WINNER", () => new InvalidShootoutWinnerError()],
    ["INVALID_GOAL_TEAM", () => new InvalidGoalTeamError(msg)],
    ["EVIDENCE_PARTICIPANT_NOT_ATTESTED", () => new EvidenceParticipantNotAttestedError(msg)],
    ["INVALID_ASSIST", () => new InvalidAssistError()],
    ["REGULATION_SCORE_EVENT_MISMATCH", () => new RegulationScoreEventMismatchError()],
    ["MINIMUM_PARTICIPATION_NOT_MET", () => new MinimumParticipationNotMetError(minimumParticipationFrom(msg))],
    ["FIXTURE_NOT_READY_TO_FINALIZE", () => new FixtureNotReadyToFinalizeError()],
    ["EVIDENCE_MISSING", () => new EvidenceMissingError()],
    ["INVALID_FORFEITING_TEAM", () => new InvalidForfeitingTeamError()],
    ["UNSUPPORTED_TARGET_FACT_TYPE", () => new UnsupportedTargetFactTypeError()],
    ["TARGET_FACT_NOT_FOUND", () => new TargetFactNotFoundError(msg)],
    ["TARGET_FACT_FIXTURE_MISMATCH", () => new TargetFactFixtureMismatchError()],
    ["TARGET_FACT_NOT_CURRENT", () => new TargetFactNotCurrentError()],
    ["DISPUTE_NOT_AUTHORIZED", () => new DisputeNotAuthorizedError()],
    ["COMPETITION_NOT_READY_TO_PUBLISH", () => new CompetitionNotReadyToPublishError()],
    ["TEAM_REGISTRATION_NOT_OPEN", () => new TeamRegistrationNotOpenError(msg)],
    ["TEAM_REGISTRATION_CAPACITY_NOT_REACHED", () => new TeamRegistrationCapacityNotReachedError(msg)],
    ["TEAM_CAPACITY_REACHED", () => new TeamCapacityReachedError()],
    ["TEAM_DECISION_ALREADY_MADE", () => new TeamDecisionAlreadyMadeError()],
    ["DUPLICATE_TEAM_NAME", () => new DuplicateTeamNameError()],
    ["ALREADY_CAPTAIN_OR_MEMBER", () => new AlreadyCaptainOrMemberError()],
    ["TEAM_NOT_ACCEPTED", () => new TeamNotAcceptedError()],
    ["COMPETITION_NOT_CANCELLABLE", () => new CompetitionNotCancellableError(msg)],
    ["COMPETITION_CANCELLED", () => new CompetitionCancelledError()],
    ["HOST_ACCESS_REVOKED", () => new HostAccessRevokedError()],
    ["FIXTURE_TEAM_SCOPE_MISMATCH", () => new FixtureTeamScopeError()],
  ];
  for (const [code, build] of table) {
    if (error.code === "P0001" && msg.includes(code)) return build();
  }
  return new Error(msg || "Unknown Competitions repository error.");
}

/** The same translation for a plan-amendment call: the planning validator's own refusals (raised while the complete plan is judged) are the amendment's validation error. */
function translateAmendmentError(error: { code?: string; message?: string }): Error {
  const translated = translateError(error);
  return translated instanceof PlanningValidationError ? new PlanAmendmentValidationError(translated.violations) : translated;
}

/** Everything one planning revision is made of, read in a single request so the answer is one consistent snapshot. */
const PLANNING_REVISION_SELECT = [
  "planning_revision_id, competition_id, format_key, revision_number, supersedes_revision_id, authored_by_gaming_member_id, created_at",
  "venue_name, venue_location_description, venue_time_zone, simultaneous_match_capacity, venue_restriction_notes, roster_minimum, roster_maximum",
  "registration_deadline_local, registration_deadline_time_zone, registration_deadline_utc_offset_minutes, registration_deadline_utc",
  "rules_version, rules_snapshot, rules_snapshot_digest",
  "pitches:competition_planning_pitches(position, label, is_usable, restriction_notes, formats:competition_planning_pitch_formats(format_key))",
  "dates:competition_planning_dates(plan_date, position)",
  "windows:competition_planning_windows(plan_date, window_index, start_time, end_time)",
].join(", ");

/** One stored revision, in the shapes the application uses: venue-local wall-clock strings, the UTC instant as ISO-8601, children in their saved order. */
function mapPlanningRevision(row: any): CompetitionPlanningRevisionRecord {
  const windows: any[] = row.windows ?? [];
  return {
    planningRevisionId: row.planning_revision_id,
    competitionId: row.competition_id,
    formatKey: row.format_key,
    revisionNumber: row.revision_number,
    // Revisions form one unbroken chain, so a revision's predecessor is always the one before it.
    supersedesRevisionNumber: row.supersedes_revision_id ? row.revision_number - 1 : null,
    authoredByGamingMemberId: row.authored_by_gaming_member_id,
    createdAt: new Date(row.created_at).toISOString(),
    venue: {
      name: row.venue_name, locationDescription: row.venue_location_description, timeZone: row.venue_time_zone,
      simultaneousMatchCapacity: row.simultaneous_match_capacity, restrictionNotes: row.venue_restriction_notes,
    },
    pitches: [...(row.pitches ?? [])].sort((a: any, b: any) => a.position - b.position).map((p: any) => ({
      label: p.label,
      usable: p.is_usable === true,
      supportedFormats: (p.formats ?? []).map((f: any) => f.format_key).sort(),
      restrictionNotes: p.restriction_notes ?? "",
    })),
    dates: [...(row.dates ?? [])].sort((a: any, b: any) => a.position - b.position).map((d: any) => ({
      date: d.plan_date,
      windows: windows.filter((w) => w.plan_date === d.plan_date).sort((a, b) => a.window_index - b.window_index)
        .map((w) => ({ start: String(w.start_time).slice(0, 5), end: String(w.end_time).slice(0, 5) })),
    })),
    roster: { minimum: row.roster_minimum, maximum: row.roster_maximum },
    registrationDeadline: {
      local: String(row.registration_deadline_local).slice(0, 16).replace(" ", "T"),
      timeZone: row.registration_deadline_time_zone,
      utcOffset: formatUtcOffset(row.registration_deadline_utc_offset_minutes),
      utc: new Date(row.registration_deadline_utc).toISOString(),
    },
    rules: { version: row.rules_version, snapshot: row.rules_snapshot, snapshotDigest: row.rules_snapshot_digest },
  };
}

export class SupabaseCompetitionsRepository implements CompetitionsRepository, CompetitionAdministrationReads, CompetitionPlanningStore, CompetitionPlanAmendmentStore, CompetitionDrawStore, CompetitionScheduleProposalStore, CompetitionSchedulePublicationStore, CompetitionLifetimeMatchStore {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceKey: string) {
    this.client = createClient(supabaseUrl, supabaseServiceKey, {
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit) },
    });
  }

  async getRegistrationStatus(competitionId: string): Promise<RegistrationStatusRead | null> {
    const { data, error } = await this.client.rpc("get_competition_registration_status", { p_competition_id: competitionId });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return null;
    return {
      deadlineUtc: new Date(row.deadline_utc).toISOString(),
      timeZone: row.time_zone,
      deadlineLocal: String(row.deadline_local).slice(0, 16).replace(" ", "T"),
      deadlinePassed: row.deadline_passed === true,
      acceptingNewWrites: row.accepting_new_writes === true,
      frozen: row.is_frozen === true,
      rosterMinimum: Number(row.roster_minimum),
      rosterMaximum: Number(row.roster_maximum),
    };
  }

  async getRegistrationFreeze(competitionId: string): Promise<RegistrationFreezeRecord | null> {
    const { data: freeze, error } = await this.client.from("competition_registration_freezes").select("*").eq("competition_id", competitionId).maybeSingle();
    if (error) throw translateError(error);
    if (!freeze) return null;
    const [teamsResult, membersResult] = await Promise.all([
      this.client.from("competition_registration_freeze_teams").select("position, competition_team_id, captain_gaming_member_id, member_count").eq("registration_freeze_id", freeze.registration_freeze_id).order("position", { ascending: true }),
      this.client.from("competition_registration_freeze_members").select("competition_team_id, gaming_member_id").eq("registration_freeze_id", freeze.registration_freeze_id),
    ]);
    if (teamsResult.error) throw translateError(teamsResult.error);
    if (membersResult.error) throw translateError(membersResult.error);
    const membersOf = new Map<string, string[]>();
    for (const m of membersResult.data ?? []) membersOf.set(m.competition_team_id, [...(membersOf.get(m.competition_team_id) ?? []), m.gaming_member_id]);
    return {
      registrationFreezeId: freeze.registration_freeze_id,
      competitionId: freeze.competition_id,
      planningRevisionId: freeze.planning_revision_id,
      formatKey: freeze.format_key,
      rosterMinimum: freeze.roster_minimum,
      rosterMaximum: freeze.roster_maximum,
      registrationDeadlineUtc: new Date(freeze.registration_deadline_utc).toISOString(),
      frozenAt: new Date(freeze.frozen_at).toISOString(),
      frozenByGamingMemberId: freeze.frozen_by_gaming_member_id,
      teamCount: freeze.team_count,
      memberCount: freeze.member_count,
      snapshotDigest: freeze.snapshot_digest,
      teams: (teamsResult.data ?? []).map((t) => ({
        position: t.position,
        competitionTeamId: t.competition_team_id,
        captainGamingMemberId: t.captain_gaming_member_id,
        memberCount: t.member_count,
        memberGamingMemberIds: [...(membersOf.get(t.competition_team_id) ?? [])].sort(),
      })),
    };
  }

  async savePlanningRevision(competitionId: string, organizerGamingMemberId: string, intentId: string, plan: CompetitionPlanningPlan): Promise<SavePlanningRevisionResult> {
    const { data, error } = await this.client.rpc("save_competition_planning_revision_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId, p_intent_id: intentId, p_plan: planToRpcPayload(plan),
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    const { data: stored, error: readError } = await this.client.from("competition_planning_revisions").select(PLANNING_REVISION_SELECT)
      .eq("planning_revision_id", row.planning_revision_id).single();
    if (readError || !stored) throw new Error("The saved planning revision could not be read back.");
    return { revision: mapPlanningRevision(stored), alreadySaved: row.already_saved === true, isCurrent: row.is_current === true };
  }

  async getCurrentPlanningRevision(competitionId: string): Promise<CompetitionPlanningRevisionRecord | null> {
    const { data, error } = await this.client.from("competition_planning_revisions").select(PLANNING_REVISION_SELECT)
      .eq("competition_id", competitionId).order("revision_number", { ascending: false }).limit(1);
    if (error) throw translateError(error);
    return data && data.length > 0 ? mapPlanningRevision(data[0]) : null;
  }

  async proposePlanAmendment(competitionId: string, organizerGamingMemberId: string, intentId: string, facts: PlanAmendmentFacts): Promise<ProposePlanAmendmentResult> {
    const { data, error } = await this.client.rpc("propose_competition_plan_amendment_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId, p_intent_id: intentId, p_amendment: planAmendmentRpcPayload(facts),
    });
    if (error) throw translateAmendmentError(error);
    return {
      digest: data.amendment_digest,
      sequenceNumber: Number(data.sequence_number),
      createdAt: new Date(data.created_at).toISOString(),
      expiresAt: new Date(data.expires_at).toISOString(),
      alreadyProposed: data.already_proposed === true,
      supersededDigest: data.superseded_digest ?? null,
    };
  }

  async decidePlanAmendment(competitionId: string, captainGamingMemberId: string, amendmentDigest: string, decision: PlanAmendmentDecision): Promise<DecidePlanAmendmentResult> {
    const { data, error } = await this.client.rpc("decide_competition_plan_amendment_atomically", {
      p_competition_id: competitionId, p_captain_gaming_member_id: captainGamingMemberId, p_amendment_digest: amendmentDigest, p_decision: decision,
    });
    if (error) throw translateAmendmentError(error);
    return {
      decision: data.decision,
      status: data.status,
      confirmedCount: Number(data.confirmed_count),
      requiredCount: Number(data.required_count),
      alreadyDecided: data.already_decided === true,
      activatedRevisionNumber: data.activated_revision_number === null || data.activated_revision_number === undefined ? null : Number(data.activated_revision_number),
    };
  }

  async withdrawPlanAmendment(competitionId: string, organizerGamingMemberId: string, amendmentDigest: string): Promise<WithdrawPlanAmendmentResult> {
    const { data, error } = await this.client.rpc("withdraw_competition_plan_amendment_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId, p_amendment_digest: amendmentDigest,
    });
    if (error) throw translateAmendmentError(error);
    return { status: "WITHDRAWN", alreadyWithdrawn: data.already_withdrawn === true };
  }

  async getPlanAmendmentStatus(competitionId: string, callerGamingMemberId: string): Promise<PlanAmendmentStatusRecord | null> {
    const { data, error } = await this.client.rpc("get_competition_plan_amendment_status", { p_competition_id: competitionId, p_caller_gaming_member_id: callerGamingMemberId });
    if (error) throw translateAmendmentError(error);
    return planAmendmentStatusFromDatabase(data);
  }

  async createCompetitionDraw(competitionId: string, organizerGamingMemberId: string, intentId: string): Promise<CreateCompetitionDrawResult> {
    const { data, error } = await this.client.rpc("create_competition_draw_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId, p_intent_id: intentId,
    });
    if (error) throw translateError(error);
    // The evidence is reproduced from itself before it is returned: evidence that does not verify is never handed on.
    const draw = drawRecordFromDatabase(data?.draw);
    assertDrawVerifies(competitionId, draw);
    return { draw, alreadyDrawn: data.already_drawn === true };
  }

  async getCompetitionDraw(competitionId: string, callerGamingMemberId: string): Promise<CompetitionDrawRead | null> {
    const { data, error } = await this.client.rpc("get_competition_draw", { p_competition_id: competitionId, p_caller_gaming_member_id: callerGamingMemberId });
    if (error) throw translateError(error);
    // SQL NULL is "no part in this draw"; { draw: null } is the organizer before a draw. Anything else must be genuine evidence: a response without the key is not
    // read as "no draw yet" (the database never sends one), it is a failure.
    if (data === null || data === undefined) return null;
    if (data.draw === null) return { draw: null };
    const draw = drawRecordFromDatabase(data.draw);
    assertDrawVerifies(competitionId, draw);
    return { draw };
  }

  async createScheduleProposal(competitionId: string, organizerGamingMemberId: string, intentId: string, placements: readonly ScheduleRequestPlacement[]): Promise<CreateScheduleProposalResult> {
    const { data, error } = await this.client.rpc("create_competition_schedule_proposal_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId, p_intent_id: intentId, p_placements: scheduleRpcPlacements(placements),
    });
    if (error) throw translateError(error);
    // The evidence is reproduced from itself before it is returned: evidence that does not verify is never handed on.
    const proposal = scheduleProposalRecordFromDatabase(data?.proposal);
    assertScheduleProposalVerifies(competitionId, proposal);
    return { proposal, alreadyProposed: data.already_proposed === true };
  }

  async getScheduleProposals(competitionId: string, callerGamingMemberId: string): Promise<ScheduleProposalRead | null> {
    const { data, error } = await this.client.rpc("get_competition_schedule_proposals", { p_competition_id: competitionId, p_caller_gaming_member_id: callerGamingMemberId });
    if (error) throw translateError(error);
    // SQL NULL is "no part in this"; anything else must be exactly the organizer's read — a response without its keys is a failure, never "nothing yet".
    if (data === null || data === undefined) return null;
    const read = scheduleReadFromDatabase(data);
    if (read.proposal) assertScheduleProposalVerifies(competitionId, read.proposal);
    return read;
  }

  async publishScheduledCompetition(competitionId: string, organizerGamingMemberId: string, scheduleProposalDigest: string): Promise<PublishScheduledCompetitionResult> {
    const { data, error } = await this.client.rpc("publish_competition_schedule_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId, p_schedule_proposal_digest: scheduleProposalDigest,
    });
    if (error) throw translateError(error);
    // The evidence is reproduced from itself before it is returned: evidence that does not verify is never handed on.
    const publication = schedulePublicationRecordFromDatabase(data?.publication);
    assertSchedulePublicationVerifies(competitionId, publication);
    return { competitionId, alreadyPublished: data.already_published === true, publication };
  }

  async createCompetition(organizerGamingMemberId: string, name: string, activityKey: string, publicCode: string, structure?: import("../tournamentStructure").TournamentStructure, startsAt?: string) {
    const { data, error } = await this.client.rpc(startsAt ? "create_dated_competition_atomically" : structure ? "create_structured_competition_atomically" : "create_competition_atomically", {
      ...(structure ? { p_tournament_kind: structure.kind, p_team_count: structure.teamCount } : {}),
      p_organizer_gaming_member_id: organizerGamingMemberId, p_name: name, p_activity_key: activityKey,
      p_public_code: publicCode,
      ...(startsAt ? { p_starts_at: startsAt } : {}),
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionId: row.competition_id, state: row.state, createdAt: row.created_at };
  }

  async addCompetitionTeam(competitionId: string, organizerGamingMemberId: string, name: string, captainGamingMemberId: string, publicCode: string) {
    const { data, error } = await this.client.rpc("add_competition_team_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId, p_name: name,
      p_captain_gaming_member_id: captainGamingMemberId, p_public_code: publicCode,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionTeamId: row.competition_team_id, createdAt: row.created_at };
  }

  async openTeamRegistration(competitionId: string, organizerGamingMemberId: string) {
    const { data, error } = await this.client.rpc("open_team_registration_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionId: row.competition_id, state: row.state };
  }

  async proposeCompetitionTeam(competitionId: string, name: string, proposingGamingMemberId: string, publicCode: string) {
    const { data, error } = await this.client.rpc("propose_competition_team_atomically", {
      p_competition_id: competitionId, p_name: name, p_proposing_gaming_member_id: proposingGamingMemberId,
      p_public_code: publicCode,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionTeamId: row.competition_team_id, status: row.status, createdAt: row.created_at };
  }

  async decideCompetitionTeam(competitionTeamId: string, organizerGamingMemberId: string, decision: "APPROVE" | "REJECT", reason: string | null) {
    const { data, error } = await this.client.rpc("decide_competition_team_atomically", {
      p_competition_team_id: competitionTeamId, p_organizer_gaming_member_id: organizerGamingMemberId,
      p_decision: decision, p_reason: reason,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionTeamId: row.competition_team_id, status: row.status, decidedAt: row.decided_at, competitionTeamMembershipId: row.competition_team_membership_id ?? null };
  }

  async closeTeamRegistration(competitionId: string, organizerGamingMemberId: string) {
    const { data, error } = await this.client.rpc("close_team_registration_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionId: row.competition_id, state: row.state };
  }

  async resolveCompetitionByPublicCode(publicCode: string) {
    const { data, error } = await this.client.rpc("resolve_competition_public_code_atomically", {
      p_public_code: publicCode,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionId: row.competition_id };
  }

  async resolveCompetitionTeamByPublicCode(competitionPublicCode: string, teamPublicCode: string) {
    const { data, error } = await this.client.rpc("resolve_competition_team_public_code_atomically", {
      p_competition_public_code: competitionPublicCode, p_team_public_code: teamPublicCode,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionId: row.competition_id, competitionTeamId: row.competition_team_id };
  }

  async cancelCompetition(competitionId: string, organizerGamingMemberId: string, reason: string) {
    const { data, error } = await this.client.rpc("cancel_incomplete_competition_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId, p_reason: reason,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionId: row.competition_id, state: row.state, cancelledReason: row.cancelled_reason, alreadyCancelled: row.already_cancelled };
  }

  async publishCompetition(
    competitionId: string, organizerGamingMemberId: string,
    semifinal1TeamAId: string, semifinal1TeamBId: string, semifinal2TeamAId: string, semifinal2TeamBId: string,
    semifinal1ScheduledAt: string, semifinal2ScheduledAt: string, finalScheduledAt: string
  ) {
    const { data, error } = await this.client.rpc("publish_competition_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId,
      p_semifinal_1_team_a_id: semifinal1TeamAId, p_semifinal_1_team_b_id: semifinal1TeamBId,
      p_semifinal_2_team_a_id: semifinal2TeamAId, p_semifinal_2_team_b_id: semifinal2TeamBId,
      p_semifinal_1_scheduled_at: semifinal1ScheduledAt, p_semifinal_2_scheduled_at: semifinal2ScheduledAt,
      p_final_scheduled_at: finalScheduledAt,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return {
      competitionId: row.competition_id, state: row.state, publishedAt: row.published_at,
      semifinal1FixtureId: row.semifinal_1_fixture_id, semifinal2FixtureId: row.semifinal_2_fixture_id, finalFixtureId: row.final_fixture_id,
    };
  }

  async registerForCompetition(competitionId: string, gamingMemberId: string, isAdultSelfAttested: boolean) {
    const { data, error } = await this.client.rpc("register_for_competition_atomically", {
      p_competition_id: competitionId, p_gaming_member_id: gamingMemberId, p_is_adult_self_attested: isAdultSelfAttested,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionRegistrationId: row.competition_registration_id, registeredAt: row.registered_at, alreadyRegistered: row.already_registered };
  }

  async requestJoinTeam(competitionId: string, competitionTeamId: string, requestingGamingMemberId: string) {
    const { data, error } = await this.client.rpc("request_join_competition_team_atomically", {
      p_competition_id: competitionId, p_competition_team_id: competitionTeamId, p_requesting_gaming_member_id: requestingGamingMemberId,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionJoinRequestId: row.competition_join_request_id, status: row.status, createdAt: row.created_at };
  }

  async decideJoinRequest(competitionJoinRequestId: string, decidingGamingMemberId: string, decision: "APPROVE" | "REJECT", isOrganizerOverride: boolean) {
    const { data, error } = await this.client.rpc("decide_join_request_atomically", {
      p_competition_join_request_id: competitionJoinRequestId, p_deciding_gaming_member_id: decidingGamingMemberId,
      p_decision: decision, p_is_organizer_override: isOrganizerOverride,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionJoinRequestId: row.competition_join_request_id, status: row.status, decidedAt: row.decided_at, competitionTeamMembershipId: row.competition_team_membership_id ?? null };
  }

  async organizerReviewJoinRequest(competitionJoinRequestId: string, organizerGamingMemberId: string, decision: "APPROVE" | "REJECT", reason: string) {
    const { data, error } = await this.client.rpc("organizer_review_join_request_atomically", {
      p_competition_join_request_id: competitionJoinRequestId, p_organizer_gaming_member_id: organizerGamingMemberId,
      p_decision: decision, p_reason: reason,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionJoinRequestId: row.competition_join_request_id, status: row.status, organizerReviewedAt: row.organizer_reviewed_at, competitionTeamMembershipId: row.competition_team_membership_id ?? null };
  }

  async declareRoster(competitionFixtureId: string, competitionTeamId: string, declaringGamingMemberId: string, isOrganizerAction: boolean, reason: string | null, gamingMemberIds: string[]) {
    const { data, error } = await this.client.rpc("declare_competition_roster_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_competition_team_id: competitionTeamId,
      p_declaring_gaming_member_id: declaringGamingMemberId, p_is_organizer_action: isOrganizerAction,
      p_reason: reason, p_gaming_member_ids: gamingMemberIds,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionRosterRevisionId: row.competition_roster_revision_id, declaredAt: row.declared_at, fixtureState: row.fixture_state };
  }

  async checkIn(competitionFixtureId: string, gamingMemberId: string) {
    const { data, error } = await this.client.rpc("check_in_competition_fixture_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_gaming_member_id: gamingMemberId,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionCheckinId: row.competition_checkin_id, checkedInAt: row.checked_in_at, alreadyCheckedIn: row.already_checked_in };
  }

  async appointScorekeeper(competitionFixtureId: string, organizerGamingMemberId: string, scorekeeperGamingMemberId: string) {
    const { data, error } = await this.client.rpc("appoint_competition_scorekeeper_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_organizer_gaming_member_id: organizerGamingMemberId,
      p_scorekeeper_gaming_member_id: scorekeeperGamingMemberId,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionFixtureId: row.competition_fixture_id, scorekeeperGamingMemberId: row.scorekeeper_gaming_member_id };
  }

  async submitFixtureEvidence(
    competitionFixtureId: string, scorekeeperGamingMemberId: string, teamAScore: number, teamBScore: number,
    goalEvents: GoalEventInput[], assistEvents: AssistEventInput[], participationAttestations: ParticipationAttestationInput[],
    penaltyShootoutWinningTeamId: string | null
  ) {
    const { data, error } = await this.client.rpc("submit_competition_fixture_evidence_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_scorekeeper_gaming_member_id: scorekeeperGamingMemberId,
      p_team_a_score: teamAScore, p_team_b_score: teamBScore, p_goal_events: goalEvents, p_assist_events: assistEvents,
      p_participation_attestations: participationAttestations, p_penalty_shootout_winning_team_id: penaltyShootoutWinningTeamId,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionFixtureEvidenceId: row.competition_fixture_evidence_id, fixtureState: row.fixture_state, alreadySubmitted: row.already_submitted };
  }

  async createLifetimeMatches(competitionId: string, organizerGamingMemberId: string): Promise<CreateLifetimeMatchesResult> {
    const { data, error } = await this.client.rpc("create_lifetime_matches_atomically", {
      p_competition_id: competitionId, p_organizer_gaming_member_id: organizerGamingMemberId,
    });
    // The pilot's own codes first (LIFETIME_MATCHES_*, and LIFETIME_FLOW_NOT_ENABLED, which the shared table must never match), then the shared table.
    if (error) throw (error.code === "P0001" ? lifetimeMatchErrorFromDatabase(typeof error.message === "string" ? error.message : "") : null) ?? translateError(error);
    // The answer is judged strictly before it is handed on: a response that is not exactly the three matches is a failure, never "nothing yet".
    return lifetimeMatchesFromDatabase(data);
  }

  async submitLifetimeMatchResult(
    competitionFixtureId: string, scorekeeperGamingMemberId: string, teamAScore: number, teamBScore: number,
    goalEvents: GoalEventInput[], assistEvents: AssistEventInput[], participationAttestations: ParticipationAttestationInput[],
    penaltyShootoutWinningTeamId: string | null, matchDetails: MatchDetailsInput
  ) {
    const { data, error } = await this.client.rpc("submit_lifetime_match_result_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_scorekeeper_gaming_member_id: scorekeeperGamingMemberId,
      p_team_a_score: teamAScore, p_team_b_score: teamBScore, p_goal_events: goalEvents, p_assist_events: assistEvents,
      p_participation_attestations: participationAttestations, p_penalty_shootout_winning_team_id: penaltyShootoutWinningTeamId,
      p_played_local: matchLocalTimestamp(matchDetails), p_venue: matchDetails.venue,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionFixtureEvidenceId: row.competition_fixture_evidence_id, fixtureState: row.fixture_state, alreadySubmitted: row.already_submitted };
  }

  async getLifetimeMatchRecord(competitionFixtureId: string): Promise<LifetimeMatchRecord | null> {
    const { data, error } = await this.client.from("competition_lifetime_match_records").select("played_local, time_zone, venue, assigned_date").eq("competition_fixture_id", competitionFixtureId).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      playedLocal: typeof data.played_local === "string" ? data.played_local.slice(0, 16).replace(" ", "T") : null,
      ...(typeof data.assigned_date === "string" ? { assignedDate: data.assigned_date } : {}),
      timeZone: data.time_zone as string, venue: data.venue as string,
    };
  }

  async raiseDispute(competitionFixtureId: string, raisedByGamingMemberId: string, targetFactType: string, targetFactId: string, reason: string) {
    const { data, error } = await this.client.rpc("raise_competition_dispute_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_raised_by_gaming_member_id: raisedByGamingMemberId,
      p_target_fact_type: targetFactType, p_target_fact_id: targetFactId, p_reason: reason,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionDisputeId: row.competition_dispute_id, raisedAt: row.raised_at };
  }

  async correctFixture(
    competitionFixtureId: string, organizerGamingMemberId: string, reason: string, teamAScore: number, teamBScore: number,
    goalEvents: GoalEventInput[], assistEvents: AssistEventInput[], penaltyShootoutWinningTeamId: string | null
  ) {
    const { data, error } = await this.client.rpc("correct_competition_fixture_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_organizer_gaming_member_id: organizerGamingMemberId, p_reason: reason,
      p_team_a_score: teamAScore, p_team_b_score: teamBScore, p_goal_events: goalEvents, p_assist_events: assistEvents,
      p_penalty_shootout_winning_team_id: penaltyShootoutWinningTeamId,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionFixtureEvidenceId: row.competition_fixture_evidence_id, newWinningCompetitionTeamId: row.new_winning_competition_team_id, competitionState: row.competition_state, cascadeOutcome: row.cascade_outcome };
  }

  async finalizeFixture(competitionFixtureId: string, organizerGamingMemberId: string) {
    const { data, error } = await this.client.rpc("finalize_competition_fixture_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_organizer_gaming_member_id: organizerGamingMemberId,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionFixtureFinalizationId: row.competition_fixture_finalization_id, outcomeType: row.outcome_type, winningCompetitionTeamId: row.winning_competition_team_id, alreadyFinalized: row.already_finalized };
  }

  async forfeitFixture(competitionFixtureId: string, organizerGamingMemberId: string, forfeitingCompetitionTeamId: string, reason: string) {
    const { data, error } = await this.client.rpc("forfeit_competition_fixture_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_organizer_gaming_member_id: organizerGamingMemberId,
      p_forfeiting_competition_team_id: forfeitingCompetitionTeamId, p_reason: reason,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionFixtureFinalizationId: row.competition_fixture_finalization_id, winningCompetitionTeamId: row.winning_competition_team_id, alreadyFinalized: row.already_finalized };
  }

  async voidFixture(competitionFixtureId: string, organizerGamingMemberId: string, reason: string) {
    const { data, error } = await this.client.rpc("void_competition_fixture_atomically", {
      p_competition_fixture_id: competitionFixtureId, p_organizer_gaming_member_id: organizerGamingMemberId, p_reason: reason,
    });
    if (error) throw translateError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { competitionFixtureFinalizationId: row.competition_fixture_finalization_id, competitionState: row.competition_state, alreadyFinalized: row.already_finalized };
  }

  // --- Reads (direct table access via the service-role client, which
  // bypasses RLS by design — this is the one place service-role
  // credentials are used, entirely server-side; see UG-CR-RPT-024 §8) ---

  /**
   * UG-CR-GATE-088 — which competitions were created through a host capability,
   * and whether that capability has since been revoked. Read from the service-role
   * client like every other read here. If the host tables do not exist yet (the
   * Become a Host migrations are not applied), no competition can be host-bound,
   * so only that exact "relation missing" condition is treated as "none"; any other
   * failure is rethrown, so a transient error can never make a revoked host look
   * active.
   */
  private async hostBindings(competitionId?: string): Promise<Map<string, boolean>> {
    const bindings = new Map<string, boolean>();
    // PostgREST caps a response (1000 rows by default). Read in stable pages so the private-pilot filter can never
    // fail open past the cap: a binding that was not read would make a pilot look like an ordinary public competition.
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      let query = this.client
        .from("competition_host_capabilities")
        .select("competition_id, state")
        .not("competition_id", "is", null)
        .order("competition_id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (competitionId) query = query.eq("competition_id", competitionId);
      const { data, error } = await query;
      if (error) {
        const code = (error as { code?: string }).code;
        if (code === "42P01" || code === "PGRST205") return new Map();
        throw error;
      }
      for (const row of data ?? []) bindings.set(row.competition_id as string, row.state === "REVOKED");
      if ((data ?? []).length < PAGE) return bindings;
    }
  }

  async listCompetitionIdsInvolvingMember(gamingMemberId: string): Promise<string[]> {
    const reads = [
      this.client.from("competition_registrations").select("competition_id").eq("gaming_member_id", gamingMemberId),
      this.client.from("competition_team_memberships").select("competition_id").eq("gaming_member_id", gamingMemberId),
      this.client.from("competition_teams").select("competition_id").eq("captain_gaming_member_id", gamingMemberId),
      this.client.from("competition_join_requests").select("competition_id").eq("requesting_gaming_member_id", gamingMemberId),
      this.client.from("competition_fixtures").select("competition_id").eq("scorekeeper_gaming_member_id", gamingMemberId),
    ];
    const ids = new Set<string>();
    for (const result of await Promise.all(reads)) {
      if (result.error) throw result.error;
      for (const row of result.data ?? []) ids.add(row.competition_id as string);
    }
    return Array.from(ids);
  }

  async listCompetitionIdsWithTeamMembership(gamingMemberId: string): Promise<string[]> {
    const { data, error } = await this.client.from("competition_team_memberships").select("competition_id").eq("gaming_member_id", gamingMemberId);
    if (error) throw error;
    return (data ?? []).map((row) => row.competition_id as string);
  }

  private mapCompetition(data: Record<string, any>, bindings: Map<string, boolean>): CompetitionRecord {
    const record: CompetitionRecord = {
      competitionId: data.competition_id, publicCode: data.public_code, activityKey: data.activity_key, name: data.name,
      organizerGamingMemberId: data.organizer_gaming_member_id, state: data.state, cancelledReason: data.cancelled_reason ?? null,
      createdAt: data.created_at, publishedAt: data.published_at ?? null,
    };
    if (data.starts_at) record.startsAt = new Date(data.starts_at).toISOString();
    if (data.managed_structure === true) {
      const structure = { kind: data.tournament_kind, teamCount: data.tournament_team_count };
      if (!isTournamentStructure(structure)) throw new Error("Invalid competition structure");
      record.structure = structure;
    }
    if (bindings.has(data.competition_id)) {
      record.hostBound = true;
      record.hostAccessRevoked = bindings.get(data.competition_id) === true;
    }
    return record;
  }

  async hasOperationalAuthority(gamingMemberId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from("authority_grants")
      .select("authority_grant_id")
      .eq("gaming_member_id", gamingMemberId)
      .eq("authority_class", "OPERATIONAL")
      .is("revoked_at", null)
      .limit(1);
    if (error) throw error;
    return (data ?? []).length > 0;
  }

  async listCompetitions(): Promise<CompetitionRecord[]> {
    const { data, error } = await this.client.from("competitions").select("*").order("created_at", { ascending: false });
    if (error) throw error;
    const bindings = await this.hostBindings();
    return (data ?? []).map((row) => this.mapCompetition(row, bindings));
  }

  async getCompetitionById(competitionId: string): Promise<CompetitionRecord | null> {
    const { data, error } = await this.client.from("competitions").select("*").eq("competition_id", competitionId).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return this.mapCompetition(data, await this.hostBindings(competitionId));
  }

  async getCompetitionTeams(competitionId: string): Promise<CompetitionTeamRecord[]> {
    const { data, error } = await this.client.from("competition_teams").select("*").eq("competition_id", competitionId);
    if (error) throw error;
    return (data ?? []).map(mapTeam);
  }

  async getCompetitionTeamById(competitionTeamId: string): Promise<CompetitionTeamRecord | null> {
    const { data, error } = await this.client.from("competition_teams").select("*").eq("competition_team_id", competitionTeamId).maybeSingle();
    if (error) throw error;
    return data ? mapTeam(data) : null;
  }

  async getTeamMemberships(competitionTeamId: string): Promise<CompetitionTeamMembershipRecord[]> {
    const { data, error } = await this.client.from("competition_team_memberships").select("*").eq("competition_team_id", competitionTeamId);
    if (error) throw error;
    return (data ?? []).map((r) => ({
      competitionTeamMembershipId: r.competition_team_membership_id, competitionId: r.competition_id, competitionTeamId: r.competition_team_id,
      gamingMemberId: r.gaming_member_id, approvedAt: r.approved_at, approvedByGamingMemberId: r.approved_by_gaming_member_id,
    }));
  }

  async getDisplayNames(gamingMemberIds: string[]): Promise<Record<string, string>> {
    const uniqueIds = Array.from(new Set(gamingMemberIds));
    if (uniqueIds.length === 0) return {};
    const { data, error } = await this.client.from("gaming_members").select("gaming_member_id, display_name").in("gaming_member_id", uniqueIds);
    if (error) throw error;
    const map: Record<string, string> = {};
    for (const row of data ?? []) map[row.gaming_member_id as string] = row.display_name as string;
    return map;
  }

  async getCompetitionFixtures(competitionId: string): Promise<CompetitionFixtureRecord[]> {
    const { data, error } = await this.client.from("competition_fixtures").select("*").eq("competition_id", competitionId);
    if (error) throw error;
    return (data ?? []).map(mapFixture);
  }

  async getFixtureById(competitionFixtureId: string): Promise<CompetitionFixtureRecord | null> {
    const { data, error } = await this.client.from("competition_fixtures").select("*").eq("competition_fixture_id", competitionFixtureId).maybeSingle();
    if (error) throw error;
    return data ? mapFixture(data) : null;
  }

  async getMyRegistration(competitionId: string, gamingMemberId: string): Promise<CompetitionRegistrationRecord | null> {
    const { data, error } = await this.client.from("competition_registrations").select("*").eq("competition_id", competitionId).eq("gaming_member_id", gamingMemberId).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return { competitionRegistrationId: data.competition_registration_id, competitionId: data.competition_id, gamingMemberId: data.gaming_member_id, isAdultSelfAttested: data.is_adult_self_attested, registeredAt: data.registered_at };
  }

  async getCompetitionRegistrations(competitionId: string): Promise<CompetitionRegistrationRecord[]> {
    const { data, error } = await this.client.from("competition_registrations").select("*").eq("competition_id", competitionId);
    if (error) throw error;
    return (data ?? []).map((r) => ({
      competitionRegistrationId: r.competition_registration_id, competitionId: r.competition_id,
      gamingMemberId: r.gaming_member_id, isAdultSelfAttested: r.is_adult_self_attested, registeredAt: r.registered_at,
    }));
  }

  async getMyTeamMembership(competitionId: string, gamingMemberId: string): Promise<CompetitionTeamMembershipRecord | null> {
    const { data, error } = await this.client.from("competition_team_memberships").select("*").eq("competition_id", competitionId).eq("gaming_member_id", gamingMemberId).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return { competitionTeamMembershipId: data.competition_team_membership_id, competitionId: data.competition_id, competitionTeamId: data.competition_team_id, gamingMemberId: data.gaming_member_id, approvedAt: data.approved_at, approvedByGamingMemberId: data.approved_by_gaming_member_id };
  }

  async getMyPendingJoinRequest(competitionId: string, gamingMemberId: string): Promise<CompetitionJoinRequestRecord | null> {
    const { data, error } = await this.client.from("competition_join_requests").select("*").eq("competition_id", competitionId).eq("requesting_gaming_member_id", gamingMemberId).eq("status", "REQUESTED").maybeSingle();
    if (error) throw error;
    return data ? mapJoinRequest(data) : null;
  }

  async getPendingJoinRequestsForTeam(competitionTeamId: string): Promise<CompetitionJoinRequestRecord[]> {
    const { data, error } = await this.client.from("competition_join_requests").select("*").eq("competition_team_id", competitionTeamId).eq("status", "REQUESTED");
    if (error) throw error;
    return (data ?? []).map(mapJoinRequest);
  }

  async getCurrentRoster(competitionFixtureId: string, competitionTeamId: string): Promise<CompetitionRosterRevisionRecord | null> {
    const { data, error } = await this.client.from("competition_roster_revisions").select("*, competition_roster_revision_entries(gaming_member_id)")
      .eq("competition_fixture_id", competitionFixtureId).eq("competition_team_id", competitionTeamId).eq("is_current", true).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      competitionRosterRevisionId: data.competition_roster_revision_id, competitionFixtureId: data.competition_fixture_id,
      competitionTeamId: data.competition_team_id, declaredByGamingMemberId: data.declared_by_gaming_member_id, declaredAt: data.declared_at,
      reason: data.reason, supersedesRevisionId: data.supersedes_revision_id, isCurrent: data.is_current,
      gamingMemberIds: (data.competition_roster_revision_entries ?? []).map((e: { gaming_member_id: string }) => e.gaming_member_id),
    };
  }

  async getCheckIns(competitionFixtureId: string): Promise<CompetitionCheckInRecord[]> {
    const { data, error } = await this.client.from("competition_checkins").select("*").eq("competition_fixture_id", competitionFixtureId);
    if (error) throw error;
    return (data ?? []).map((r) => ({ competitionCheckinId: r.competition_checkin_id, competitionFixtureId: r.competition_fixture_id, gamingMemberId: r.gaming_member_id, checkedInAt: r.checked_in_at }));
  }

  async getCurrentAttestations(competitionFixtureId: string): Promise<CompetitionParticipationAttestationRecord[]> {
    const { data, error } = await this.client.from("competition_participation_attestations").select("*").eq("competition_fixture_id", competitionFixtureId).eq("is_current", true);
    if (error) throw error;
    return (data ?? []).map((r) => ({
      competitionParticipationAttestationId: r.competition_participation_attestation_id, competitionFixtureId: r.competition_fixture_id,
      gamingMemberId: r.gaming_member_id, actuallyParticipated: r.actually_participated, attestedByGamingMemberId: r.attested_by_gaming_member_id,
      attestedAt: r.attested_at, supersedesAttestationId: r.supersedes_attestation_id, isCurrent: r.is_current,
    }));
  }

  async getCurrentEvidence(competitionFixtureId: string): Promise<CompetitionFixtureEvidenceRecord | null> {
    const { data, error } = await this.client.from("competition_fixture_evidence").select("*").eq("competition_fixture_id", competitionFixtureId).eq("is_current", true).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return { competitionFixtureEvidenceId: data.competition_fixture_evidence_id, competitionFixtureId: data.competition_fixture_id, teamAScore: data.team_a_score, teamBScore: data.team_b_score, enteredByGamingMemberId: data.entered_by_gaming_member_id, enteredAt: data.entered_at, supersedesEvidenceId: data.supersedes_evidence_id, isCurrent: data.is_current };
  }

  async getCurrentGoalEvents(competitionFixtureId: string): Promise<SoccerGoalEventRecord[]> {
    const { data, error } = await this.client.from("soccer_goal_events").select("*").eq("competition_fixture_id", competitionFixtureId).eq("is_current", true);
    if (error) throw error;
    return (data ?? []).map((r) => ({ soccerGoalEventId: r.soccer_goal_event_id, competitionFixtureId: r.competition_fixture_id, scorerGamingMemberId: r.scorer_gaming_member_id, competitionTeamId: r.competition_team_id, enteredByGamingMemberId: r.entered_by_gaming_member_id, enteredAt: r.entered_at, isCurrent: r.is_current }));
  }

  async getCurrentAssistEvents(competitionFixtureId: string): Promise<SoccerAssistEventRecord[]> {
    const { data, error } = await this.client.from("soccer_assist_events").select("*").eq("competition_fixture_id", competitionFixtureId).eq("is_current", true);
    if (error) throw error;
    return (data ?? []).map((r) => ({ soccerAssistEventId: r.soccer_assist_event_id, competitionFixtureId: r.competition_fixture_id, assistingGamingMemberId: r.assisting_gaming_member_id, assistedGoalEventId: r.assisted_goal_event_id, enteredByGamingMemberId: r.entered_by_gaming_member_id, enteredAt: r.entered_at, isCurrent: r.is_current }));
  }

  async getCurrentShootout(competitionFixtureId: string): Promise<SoccerPenaltyShootoutRecord | null> {
    const { data, error } = await this.client.from("soccer_penalty_shootouts").select("*").eq("competition_fixture_id", competitionFixtureId).eq("is_current", true).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return { soccerPenaltyShootoutId: data.soccer_penalty_shootout_id, competitionFixtureId: data.competition_fixture_id, winningCompetitionTeamId: data.winning_competition_team_id, enteredByGamingMemberId: data.entered_by_gaming_member_id, enteredAt: data.entered_at, isCurrent: data.is_current };
  }

  async getDisputes(competitionFixtureId: string): Promise<CompetitionDisputeRecord[]> {
    const { data, error } = await this.client.from("competition_disputes").select("*").eq("competition_fixture_id", competitionFixtureId);
    if (error) throw error;
    return (data ?? []).map((r) => ({
      competitionDisputeId: r.competition_dispute_id, competitionFixtureId: r.competition_fixture_id, raisedByGamingMemberId: r.raised_by_gaming_member_id,
      targetFactType: r.target_fact_type, targetFactId: r.target_fact_id, reason: r.reason, raisedAt: r.raised_at,
      resolvedAt: r.resolved_at, resolvedByGamingMemberId: r.resolved_by_gaming_member_id, resolutionAction: r.resolution_action,
    }));
  }

  async getCurrentFinalization(competitionFixtureId: string): Promise<CompetitionFixtureFinalizationRecord | null> {
    const { data, error } = await this.client.from("competition_fixture_finalizations").select("*").eq("competition_fixture_id", competitionFixtureId).eq("is_current", true).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      competitionFixtureFinalizationId: data.competition_fixture_finalization_id, competitionFixtureId: data.competition_fixture_id,
      finalizedByGamingMemberId: data.finalized_by_gaming_member_id, finalizedAt: data.finalized_at, outcomeType: data.outcome_type,
      winningCompetitionTeamId: data.winning_competition_team_id, reason: data.reason, supersedesFinalizationId: data.supersedes_finalization_id, isCurrent: data.is_current,
    };
  }

  async getMemberParticipationRecords(competitionId: string, gamingMemberId: string): Promise<CompetitionMemberParticipationRecord[]> {
    const { data, error } = await this.client.from("competition_member_participation_records").select("*").eq("competition_id", competitionId).eq("gaming_member_id", gamingMemberId).eq("is_current", true);
    if (error) throw error;
    return (data ?? []).map((r) => ({
      competitionMemberParticipationRecordId: r.competition_member_participation_record_id, competitionId: r.competition_id,
      competitionFixtureId: r.competition_fixture_id, gamingMemberId: r.gaming_member_id, appeared: r.appeared, goals: r.goals,
      assists: r.assists, derivedFromFinalizationId: r.derived_from_finalization_id, derivedAt: r.derived_at, isCurrent: r.is_current,
    }));
  }
}

function mapTeam(r: Record<string, unknown>): CompetitionTeamRecord {
  return {
    competitionTeamId: r.competition_team_id as string, publicCode: r.public_code as string, competitionId: r.competition_id as string, name: r.name as string,
    captainGamingMemberId: r.captain_gaming_member_id as string,
    status: r.status as CompetitionTeamRecord["status"], provenance: r.provenance as CompetitionTeamRecord["provenance"],
    decidedAt: (r.decided_at as string | null) ?? null, decidedByGamingMemberId: (r.decided_by_gaming_member_id as string | null) ?? null,
    rejectionReason: (r.rejection_reason as string | null) ?? null, createdAt: r.created_at as string,
  };
}

function mapFixture(r: Record<string, unknown>): CompetitionFixtureRecord {
  return {
    competitionFixtureId: r.competition_fixture_id as string, competitionId: r.competition_id as string,
    fixtureRole: r.fixture_role as CompetitionFixtureRecord["fixtureRole"], scheduledAt: (r.scheduled_at as string | null) ?? null,
    teamACompetitionTeamId: (r.team_a_competition_team_id as string | null) ?? null,
    teamBCompetitionTeamId: (r.team_b_competition_team_id as string | null) ?? null,
    teamASourceFixtureId: (r.team_a_source_fixture_id as string | null) ?? null,
    teamBSourceFixtureId: (r.team_b_source_fixture_id as string | null) ?? null,
    state: r.state as CompetitionFixtureRecord["state"], scorekeeperGamingMemberId: (r.scorekeeper_gaming_member_id as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

function mapJoinRequest(r: Record<string, unknown>): CompetitionJoinRequestRecord {
  return {
    competitionJoinRequestId: r.competition_join_request_id as string, competitionId: r.competition_id as string,
    competitionTeamId: r.competition_team_id as string, requestingGamingMemberId: r.requesting_gaming_member_id as string,
    status: r.status as CompetitionJoinRequestRecord["status"], decidedByGamingMemberId: (r.decided_by_gaming_member_id as string | null) ?? null,
    decidedAt: (r.decided_at as string | null) ?? null, organizerReviewedAt: (r.organizer_reviewed_at as string | null) ?? null,
    organizerReviewedByGamingMemberId: (r.organizer_reviewed_by_gaming_member_id as string | null) ?? null, createdAt: r.created_at as string,
  };
}
