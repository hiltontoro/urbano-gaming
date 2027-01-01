import type {
  CompetitionRecord,
  CompetitionTeamRecord,
  CompetitionRegistrationRecord,
  CompetitionJoinRequestRecord,
  CompetitionTeamMembershipRecord,
  CompetitionFixtureRecord,
  CompetitionRosterRevisionRecord,
  CompetitionCheckInRecord,
  CompetitionParticipationAttestationRecord,
  CompetitionFixtureEvidenceRecord,
  SoccerGoalEventRecord,
  SoccerAssistEventRecord,
  SoccerPenaltyShootoutRecord,
  CompetitionDisputeRecord,
  CompetitionFixtureFinalizationRecord,
  CompetitionMemberParticipationRecord,
  GoalEventInput,
  AssistEventInput,
  ParticipationAttestationInput,
  StartCompetitionResult,
  AddCompetitionTeamResult,
  OpenTeamRegistrationResult,
  ProposeCompetitionTeamResult,
  DecideCompetitionTeamResult,
  CloseTeamRegistrationResult,
  PublishCompetitionResult,
  RegisterForCompetitionResult,
  RequestJoinTeamResult,
  DecideJoinRequestResult,
  OrganizerReviewJoinRequestResult,
  DeclareRosterResult,
  CheckInResult,
  AppointScorekeeperResult,
  SubmitFixtureEvidenceResult,
  RaiseDisputeResult,
  CorrectFixtureResult,
  FinalizeFixtureResult,
  ForfeitFixtureResult,
  VoidFixtureResult,
  ResolveCompetitionPublicCodeResult,
  ResolveCompetitionTeamPublicCodeResult,
  CancelCompetitionResult,
  CompetitionPlanningPlan,
  CompetitionPlanningRevisionRecord,
  SavePlanningRevisionResult,
  RegistrationStatusRead,
  RegistrationFreezeRecord,
  PlanAmendmentFacts,
  PlanAmendmentDecision,
  PlanAmendmentStatusRecord,
  ProposePlanAmendmentResult,
  DecidePlanAmendmentResult,
  WithdrawPlanAmendmentResult,
  CompetitionDrawRead,
  CreateCompetitionDrawResult,
  ScheduleRequestPlacement,
  CreateScheduleProposalResult,
  ScheduleProposalRead,
  PublishScheduledCompetitionResult,
  MatchDetailsInput,
  LifetimeMatchRecord,
  CreateLifetimeMatchesResult,
} from "../types";

/**
 * URBANO Gaming Competitions — Soccer Slice 001 repository boundary.
 * Mirrors the established repository-interface convention (see
 * lib/gaming/predictions/db/predictionsRepository.ts): one interface,
 * one InMemory implementation, one Supabase implementation, each
 * command's authoritative check living inside the atomic operation
 * itself — never a fast-path-only guarantee.
 */
export interface CompetitionsRepository {
  createCompetition(organizerGamingMemberId: string, name: string, activityKey: string, publicCode: string, structure?: import("../tournamentStructure").TournamentStructure, startsAt?: string): Promise<StartCompetitionResult>;
  addCompetitionTeam(competitionId: string, organizerGamingMemberId: string, name: string, captainGamingMemberId: string, publicCode: string): Promise<AddCompetitionTeamResult>;
  openTeamRegistration(competitionId: string, organizerGamingMemberId: string): Promise<OpenTeamRegistrationResult>;
  proposeCompetitionTeam(competitionId: string, name: string, proposingGamingMemberId: string, publicCode: string): Promise<ProposeCompetitionTeamResult>;
  decideCompetitionTeam(competitionTeamId: string, organizerGamingMemberId: string, decision: "APPROVE" | "REJECT", reason: string | null): Promise<DecideCompetitionTeamResult>;
  closeTeamRegistration(competitionId: string, organizerGamingMemberId: string): Promise<CloseTeamRegistrationResult>;
  /** RESOLVE_COMPETITION_PUBLIC_CODE (UG-CR-GATE-081 Phase 3A) — opaque public_code to real competitionId; grants nothing by itself. */
  resolveCompetitionByPublicCode(publicCode: string): Promise<ResolveCompetitionPublicCodeResult>;
  /** RESOLVE_COMPETITION_TEAM_PUBLIC_CODE — opaque (competition, team) public_code pair to real ids; grants nothing by itself. */
  resolveCompetitionTeamByPublicCode(competitionPublicCode: string, teamPublicCode: string): Promise<ResolveCompetitionTeamPublicCodeResult>;
  /** CANCEL_INCOMPLETE_COMPETITION (UG-CR-GATE-081 Phase 3E). Organizer only, DRAFT/TEAM_REGISTRATION_OPEN/READY_TO_PUBLISH only, reason required. */
  cancelCompetition(competitionId: string, organizerGamingMemberId: string, reason: string): Promise<CancelCompetitionResult>;
  publishCompetition(
    competitionId: string,
    organizerGamingMemberId: string,
    semifinal1TeamAId: string,
    semifinal1TeamBId: string,
    semifinal2TeamAId: string,
    semifinal2TeamBId: string,
    semifinal1ScheduledAt: string,
    semifinal2ScheduledAt: string,
    finalScheduledAt: string
  ): Promise<PublishCompetitionResult>;

  registerForCompetition(competitionId: string, gamingMemberId: string, isAdultSelfAttested: boolean): Promise<RegisterForCompetitionResult>;
  requestJoinTeam(competitionId: string, competitionTeamId: string, requestingGamingMemberId: string): Promise<RequestJoinTeamResult>;
  decideJoinRequest(competitionJoinRequestId: string, decidingGamingMemberId: string, decision: "APPROVE" | "REJECT", isOrganizerOverride: boolean): Promise<DecideJoinRequestResult>;
  organizerReviewJoinRequest(competitionJoinRequestId: string, organizerGamingMemberId: string, decision: "APPROVE" | "REJECT", reason: string): Promise<OrganizerReviewJoinRequestResult>;

  declareRoster(
    competitionFixtureId: string,
    competitionTeamId: string,
    declaringGamingMemberId: string,
    isOrganizerAction: boolean,
    reason: string | null,
    gamingMemberIds: string[]
  ): Promise<DeclareRosterResult>;

  checkIn(competitionFixtureId: string, gamingMemberId: string): Promise<CheckInResult>;
  appointScorekeeper(competitionFixtureId: string, organizerGamingMemberId: string, scorekeeperGamingMemberId: string): Promise<AppointScorekeeperResult>;

  submitFixtureEvidence(
    competitionFixtureId: string,
    scorekeeperGamingMemberId: string,
    teamAScore: number,
    teamBScore: number,
    goalEvents: GoalEventInput[],
    assistEvents: AssistEventInput[],
    participationAttestations: ParticipationAttestationInput[],
    penaltyShootoutWinningTeamId: string | null
  ): Promise<SubmitFixtureEvidenceResult>;

  raiseDispute(competitionFixtureId: string, raisedByGamingMemberId: string, targetFactType: string, targetFactId: string, reason: string): Promise<RaiseDisputeResult>;

  correctFixture(
    competitionFixtureId: string,
    organizerGamingMemberId: string,
    reason: string,
    teamAScore: number,
    teamBScore: number,
    goalEvents: GoalEventInput[],
    assistEvents: AssistEventInput[],
    penaltyShootoutWinningTeamId: string | null
  ): Promise<CorrectFixtureResult>;

  finalizeFixture(competitionFixtureId: string, organizerGamingMemberId: string): Promise<FinalizeFixtureResult>;
  forfeitFixture(competitionFixtureId: string, organizerGamingMemberId: string, forfeitingCompetitionTeamId: string, reason: string): Promise<ForfeitFixtureResult>;
  voidFixture(competitionFixtureId: string, organizerGamingMemberId: string, reason: string): Promise<VoidFixtureResult>;

  // Read accessors — role-aware projection is built above these by
  // getCompetitionView.ts, never by a route reading raw rows directly.
  listCompetitions(): Promise<CompetitionRecord[]>;
  /**
   * UG-CR-GATE-088 — the competitions in which this member holds a role: registrant, team member,
   * team captain or proposer, join requester, or appointed scorekeeper. Used only to decide which
   * private (host-bound) pilots the member may find in the list.
   */
  listCompetitionIdsInvolvingMember(gamingMemberId: string): Promise<string[]>;
  /**
   * The competitions in which this member holds a team place. A place is written only when a request to join a team, or the team
   * this member proposed, is accepted: never while it waits or after it is turned down. «My competitions» lists these.
   */
  listCompetitionIdsWithTeamMembership(gamingMemberId: string): Promise<string[]>;
  getCompetitionById(competitionId: string): Promise<CompetitionRecord | null>;
  getCompetitionTeams(competitionId: string): Promise<CompetitionTeamRecord[]>;
  getCompetitionTeamById(competitionTeamId: string): Promise<CompetitionTeamRecord | null>;
  getCompetitionFixtures(competitionId: string): Promise<CompetitionFixtureRecord[]>;
  getFixtureById(competitionFixtureId: string): Promise<CompetitionFixtureRecord | null>;
  getMyRegistration(competitionId: string, gamingMemberId: string): Promise<CompetitionRegistrationRecord | null>;
  /** UG-CR-GATE-082 (REV-053 #4) — every member registered for this competition, the "competition-scoped eligible members" source for human-readable, non-enumerating selection (e.g. scorekeeper appointment). */
  getCompetitionRegistrations(competitionId: string): Promise<CompetitionRegistrationRecord[]>;
  getMyTeamMembership(competitionId: string, gamingMemberId: string): Promise<CompetitionTeamMembershipRecord | null>;
  getMyPendingJoinRequest(competitionId: string, gamingMemberId: string): Promise<CompetitionJoinRequestRecord | null>;
  getPendingJoinRequestsForTeam(competitionTeamId: string): Promise<CompetitionJoinRequestRecord[]>;
  getTeamMemberships(competitionTeamId: string): Promise<CompetitionTeamMembershipRecord[]>;
  /** Batched display-name lookup — never a per-id round trip. Missing ids (a deleted/never-created member) are simply absent from the returned map. */
  getDisplayNames(gamingMemberIds: string[]): Promise<Record<string, string>>;
  getCurrentRoster(competitionFixtureId: string, competitionTeamId: string): Promise<CompetitionRosterRevisionRecord | null>;
  getCheckIns(competitionFixtureId: string): Promise<CompetitionCheckInRecord[]>;
  getCurrentAttestations(competitionFixtureId: string): Promise<CompetitionParticipationAttestationRecord[]>;
  getCurrentEvidence(competitionFixtureId: string): Promise<CompetitionFixtureEvidenceRecord | null>;
  getCurrentGoalEvents(competitionFixtureId: string): Promise<SoccerGoalEventRecord[]>;
  getCurrentAssistEvents(competitionFixtureId: string): Promise<SoccerAssistEventRecord[]>;
  getCurrentShootout(competitionFixtureId: string): Promise<SoccerPenaltyShootoutRecord | null>;
  getDisputes(competitionFixtureId: string): Promise<CompetitionDisputeRecord[]>;
  getCurrentFinalization(competitionFixtureId: string): Promise<CompetitionFixtureFinalizationRecord | null>;
  /** UG-CR-GATE-CFM-027 — the date, time and venue recorded with a result of a match the teams arranged themselves; null before the result, and null for any scheduled fixture. */
  getLifetimeMatchRecord(competitionFixtureId: string): Promise<LifetimeMatchRecord | null>;
  getMemberParticipationRecords(competitionId: string, gamingMemberId: string): Promise<CompetitionMemberParticipationRecord[]>;

  // UG-CR-GATE-SSS-007 — the two server-only reads the registration deadline and freeze are shown from. Each is for ONE addressed competition; neither is
  // part of discovery, and neither decides anything: the atomic operations above judge every write by the database clock themselves.
  /** The deadline facts and whether the DATABASE says new entries are accepted now, or null for a draft or a competition that has no plan. */
  getRegistrationStatus(competitionId: string): Promise<RegistrationStatusRead | null>;
  /** The recorded freeze of this competition, or null if it has none. */
  getRegistrationFreeze(competitionId: string): Promise<RegistrationFreezeRecord | null>;
}

/**
 * UG-CR-GATE-100 — the only two reads the organizer-access signal and the organizer-scoped administrative
 * source are built on. They are kept apart from {@link CompetitionsRepository} on purpose: administration
 * is not member discovery, and this interface neither widens nor changes any discovery read.
 *
 * It deliberately offers no way to list a member's scorekeeper appointments across competitions, and no read of
 * host applications or capabilities: neither a scorekeeper appointment nor an unused pilot capability is
 * organizer authority, so neither is consulted by the organizer-access signal or the default administrative source.
 */
export interface CompetitionAdministrationReads {
  /** Every competition, newest first (the same read the general list starts from; never returned to a browser as is). */
  listCompetitions(): Promise<CompetitionRecord[]>;
  /** Does this member hold the active internal OPERATIONAL authority that create_competition_atomically itself requires? */
  hasOperationalAuthority(gamingMemberId: string): Promise<boolean>;
}

/**
 * UG-CR-GATE-SSS-004 — the two operations Organizer Planning is built on. Kept apart from {@link CompetitionsRepository} for the same reason as the
 * administration reads: planning is its own bounded surface, and it neither widens nor changes any existing read or command.
 *
 * Saving is ONE atomic database operation that makes every decision itself — exact organizer ownership, the host-revocation guard, the DRAFT state,
 * the format taken from the locked competition, the whole payload — and never relies on a caller having checked first. The current revision is read
 * for one addressed competition only; the application decides who may see it.
 */
export interface CompetitionPlanningStore {
  /** SAVE_COMPETITION_PLANNING_REVISION: one immutable revision and its facts, or the existing one for an exact replay of the same intent. */
  savePlanningRevision(competitionId: string, organizerGamingMemberId: string, intentId: string, plan: CompetitionPlanningPlan): Promise<SavePlanningRevisionResult>;
  /** The highest-numbered revision of this one competition, or null if none was ever saved. */
  getCurrentPlanningRevision(competitionId: string): Promise<CompetitionPlanningRevisionRecord | null>;
}

/**
 * UG-CR-GATE-SSS-011 — the four operations Post-Freeze Plan Amendment is built on. Kept apart from {@link CompetitionsRepository} and
 * {@link CompetitionPlanningStore} for the same reason as they are: an amendment is its own bounded surface, and it neither widens nor changes any existing read
 * or command.
 *
 * Each write is ONE atomic database operation that makes every decision itself — the lock, who is acting (the organizer's exact ownership and the host-revocation
 * guard, or a frozen captain from the registration-freeze snapshot), the amendment window, the digest, the expiry by the database clock and, for the fourth
 * confirmation, the whole activation. None takes a time of any kind, and none relies on a caller having checked first.
 */
export interface CompetitionPlanAmendmentStore {
  /** PROPOSE (organizer): only the amendable facts; every preserved fact is composed in the database from the current revision. */
  proposePlanAmendment(competitionId: string, organizerGamingMemberId: string, intentId: string, facts: PlanAmendmentFacts): Promise<ProposePlanAmendmentResult>;
  /** DECIDE (a frozen captain): CONFIRMED or REJECTED, bound to the proposal's exact digest. The fourth distinct confirmation activates it atomically. */
  decidePlanAmendment(competitionId: string, captainGamingMemberId: string, amendmentDigest: string, decision: PlanAmendmentDecision): Promise<DecidePlanAmendmentResult>;
  /** WITHDRAW (organizer): a pending, unexpired proposal, bound to its exact digest. */
  withdrawPlanAmendment(competitionId: string, organizerGamingMemberId: string, amendmentDigest: string): Promise<WithdrawPlanAmendmentResult>;
  /** The latest proposal as ONE caller may see it, or null for anyone but the active organizer and the four frozen captains (and for an unknown competition). */
  getPlanAmendmentStatus(competitionId: string, callerGamingMemberId: string): Promise<PlanAmendmentStatusRecord | null>;
}

/**
 * UG-CR-GATE-SSS-019 — the two operations the auditable four-team draw is built on. Kept apart from {@link CompetitionsRepository}, {@link CompetitionPlanningStore}
 * and {@link CompetitionPlanAmendmentStore} for the same reason as they are: the draw is its own bounded surface, and it neither widens nor changes any existing read
 * or command.
 *
 * The write is ONE atomic database operation that makes every decision itself — the lock, who is acting (the competition's own ACTIVE organizer, exactly and
 * null-safely, with the host-revocation guard), the exact replay of the same request, the lifecycle, the consistent freeze of exactly four accepted teams, a plan
 * change that genuinely awaits the captains, the entropy and the one permanent record. It takes no seed, no teams, no order, no pairing and no time of any kind, and
 * it relies on no caller having checked first. The read answers for the caller alone.
 */
export interface CompetitionDrawStore {
  /** MAKE_COMPETITION_DRAW: the one permanent draw, or the existing one for an exact replay of the same request (`alreadyDrawn`). Anything else after a draw is a conflict. */
  createCompetitionDraw(competitionId: string, organizerGamingMemberId: string, intentId: string): Promise<CreateCompetitionDrawResult>;
  /** The draw as ONE caller may see it: the active organizer (the draw, or null draw before one exists) and, once a draw exists, the four frozen captains; null for anyone else. */
  getCompetitionDraw(competitionId: string, callerGamingMemberId: string): Promise<CompetitionDrawRead | null>;
}

/**
 * UG-CR-GATE-SSS-022 — the two operations the four-team schedule proposal is built on. Kept apart from {@link CompetitionsRepository}, {@link CompetitionPlanningStore},
 * {@link CompetitionPlanAmendmentStore} and {@link CompetitionDrawStore} for the same reason as they are: a schedule proposal is its own bounded surface, and it neither widens
 * nor changes any existing read or command.
 *
 * The write is ONE atomic database operation that makes every decision itself — the lock, who is acting (the competition's own ACTIVE organizer, exactly and null-safely, with
 * the host-revocation guard), the shape of the request, the exact replay of the same request or the conflict, the lifecycle (READY_TO_PUBLISH, a consistent freeze, the one
 * permanent draw, the current accepted plan, no plan change awaiting the captains, no fixture), every scheduling rule against the current plan and the format registry, the
 * decision instant, the next sequence number and the supersession. It takes no team, no pairing, no instant, no zone, no duration, no capacity, no format, no timing and no
 * actor beyond the verified caller, and it relies on no caller having checked first. The read answers for the active organizer alone.
 */
export interface CompetitionScheduleProposalStore {
  /** PROPOSE_COMPETITION_SCHEDULE: the next version, or the existing proposal for an exact replay of the same request (`alreadyProposed`). The same intent for anything else is a conflict. */
  createScheduleProposal(competitionId: string, organizerGamingMemberId: string, intentId: string, placements: readonly ScheduleRequestPlacement[]): Promise<CreateScheduleProposalResult>;
  /** The plan, the latest proposal and the bounded history as the ACTIVE ORGANIZER may see them; null for anyone else (and for an unknown competition). */
  getScheduleProposals(competitionId: string, callerGamingMemberId: string): Promise<ScheduleProposalRead | null>;
}

/**
 * UG-CR-GATE-SSS-025 — the one operation a four-team competition is published by. Kept apart from {@link CompetitionsRepository} and the other stores for the same reason they are
 * kept apart: it is its own bounded surface and neither widens nor changes any existing read or command (the manual publication stays on {@link CompetitionsRepository}, guarded
 * in the database).
 *
 * It is ONE atomic database operation that makes every decision itself — the lock, who is acting (the competition's own ACTIVE organizer, exactly and null-safely, with the
 * host-revocation guard, both BEFORE an exact replay), the proposal named by its digest, the replay, the lifecycle, the freeze, the permanent draw and its evidence, a plan change
 * awaiting the captains, the latest and CURRENT proposal, the reproduction of its evidence, every scheduling rule again at the publication instant, the three fixtures, the
 * resolution and the state transition. It takes the competition, the verified caller and ONE digest: no team, pairing, instant, pitch, venue, zone, duration, capacity, format,
 * draw, plan revision, fixture or actor beyond the caller.
 */
export interface CompetitionSchedulePublicationStore {
  /** PUBLISH_COMPETITION from a schedule proposal: the publication, or the existing one for an exact replay (`alreadyPublished`). Any other call after publication is a conflict. */
  publishScheduledCompetition(competitionId: string, organizerGamingMemberId: string, scheduleProposalDigest: string): Promise<PublishScheduledCompetitionResult>;
}

/**
 * UG-CR-GATE-CFM-027 — the two commands an invite-only pilot's matches are made of. Kept apart from {@link CompetitionsRepository} and the other stores for the same reason as
 * they are: the pilot's matches are their own bounded surface, and they neither widen nor change any existing read or command.
 *
 * Each write is ONE atomic database operation that makes every decision itself. Opening the matches takes the competition and the verified caller and nothing else: the lock,
 * who is acting (the competition's own ACTIVE organizer, exactly and null-safely, with the host-revocation guard), the lifecycle, the stored draw (reproduced from itself),
 * the three matches and the frozen rosters of the teams in them. A result is the existing evidence submission — the lock, the appointed scorekeeper, every refusal — plus the
 * date, time and venue, validated against the plan's venue clock and recorded once in the same transaction. Neither takes a team, a pairing, a roster, a role, a scheduled
 * time, a zone or an actor beyond the verified caller, and neither relies on any caller having checked first.
 */
export interface CompetitionLifetimeMatchStore {
  /** OPEN_LIFETIME_MATCHES: the three matches of the stored draw, or the existing ones for a replay (`alreadyCreated`). */
  createLifetimeMatches(competitionId: string, organizerGamingMemberId: string): Promise<CreateLifetimeMatchesResult>;
  /** SUBMIT_LIFETIME_MATCH_RESULT: the existing evidence bundle plus when and where the match was played, in one transaction. */
  submitLifetimeMatchResult(
    competitionFixtureId: string,
    scorekeeperGamingMemberId: string,
    teamAScore: number,
    teamBScore: number,
    goalEvents: GoalEventInput[],
    assistEvents: AssistEventInput[],
    participationAttestations: ParticipationAttestationInput[],
    penaltyShootoutWinningTeamId: string | null,
    matchDetails: MatchDetailsInput
  ): Promise<SubmitFixtureEvidenceResult>;
}
