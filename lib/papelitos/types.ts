/**
 * URBANO Papelitos — domain types and fixed rules.
 *
 * Authority: Product/Papelitos_Minigame.md (rule ids in comments, e.g.
 * RT-7) under ADR-038. This module is pure: no I/O, no clock, no
 * randomness of its own. Time and randomness are always injected so
 * every transition is deterministic and testable.
 *
 * The whole Match is plain JSON-serializable data. Every transition
 * returns a new Match and never mutates its input.
 */

export const MIN_PLAYERS = 4; // MC-1 (2 teams x 2 players)
export const MAX_PLAYERS = 20; // MC-1
export const DEFAULT_CAPACITY = 20;
export const MIN_SLIPS_PER_PLAYER = 1; // SL-1
export const MAX_SLIPS_PER_PLAYER = 10;
export const DEFAULT_SLIPS_PER_PLAYER = 5;
export const MIN_TURN_SECONDS = 30;
export const MAX_TURN_SECONDS = 120;
export const DEFAULT_TURN_SECONDS = 60;
export const MAX_SLIP_LENGTH = 80; // SL-1
export const MAX_TOPIC_LENGTH = 80;
export const MAX_TEAM_NAME_LENGTH = 30; // TM-4
export const MIN_TEAM_SIZE = 2; // TM-1
export const MIN_TEAMS = 2; // TM-1
export const ROUND_COUNT = 3; // RT-1
/** RT-8: a Guessed press arriving this long after the timer still counts. */
export const TURN_GRACE_MS = 2000;

export type RoundNumber = 1 | 2 | 3;
export type RoundMode = "DESCRIBE" | "MIME" | "ONE_WORD";

export const ROUND_MODES: Record<RoundNumber, RoundMode> = {
  1: "DESCRIBE",
  2: "MIME",
  3: "ONE_WORD",
};

export type MatchStatus = "SETUP" | "PLAYING" | "FINISHED" | "CANCELLED";
export type TurnPhase = "READY" | "RUNNING" | "REVIEW";
/**
 * Why a turn ended. FOUL never means "a foul ended the turn" by itself: a
 * foul only returns the slip to the jar (RT-7). It is used when nothing
 * dealable is left because every slip still in the jar was fouled in
 * this same turn.
 */
export type TurnEndReason = "TIME" | "JAR_EMPTY" | "FOUL";

export interface MatchConfig {
  /** Maximum number of players; a referee host is not counted. */
  capacity: number;
  slipsPerPlayer: number;
  topic: string | null;
  turnSeconds: number;
}

/** What a caller may pass; every field is optional and defaulted. */
export interface MatchConfigInput {
  capacity?: number;
  slipsPerPlayer?: number;
  topic?: string | null;
  turnSeconds?: number;
}

export interface MatchPlayer {
  memberId: string;
  displayName: string;
}

export interface MatchTeam {
  index: number;
  name: string | null;
  /** Fixed playing order inside the team (TM-5). */
  memberIds: string[];
  /** Index of the member who plays this team's next turn. */
  cursor: number;
}

/** A slip in the started jar. Authorship is deliberately not kept (SL-5). */
export interface MatchSlip {
  id: string;
  text: string;
}

export type MarkKind = "GUESSED" | "FOULED";

/** Append-only history of what happened to slips. */
export interface Mark {
  n: number;
  turnSeq: number;
  round: RoundNumber;
  teamIndex: number;
  slipId: string;
  kind: MarkKind;
  undone: boolean;
}

export interface Turn {
  seq: number;
  round: RoundNumber;
  teamIndex: number;
  playerId: string;
  phase: TurnPhase;
  /** Epoch milliseconds, server clock. */
  startedAt: number | null;
  endsAt: number | null;
  currentSlipId: string | null;
  /** Slip already dealt after the last Guessed, restored if that guess is undone (RT-10). */
  reservedNextSlipId: string | null;
  endReason: TurnEndReason | null;
}

export interface Match {
  id: string;
  roomId: string;
  status: MatchStatus;
  hostMemberId: string;
  config: MatchConfig;
  players: MatchPlayer[];
  /** Raw slips by member, only while SETUP (SL-5, SL-6). */
  submissions: Record<string, string[]>;
  teams: MatchTeam[];
  /** Started jar; empty again once the match finishes or is cancelled (SL-6). */
  slips: MatchSlip[];
  round: RoundNumber | null;
  turn: Turn | null;
  marks: Mark[];
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface Deps {
  /** Uniform random number in [0, 1). */
  rng: () => number;
  newId: () => string;
}

export type PapelitosErrorCode =
  | "INVALID_CONFIG"
  | "NOT_HOST"
  | "NOT_IN_SETUP"
  | "NOT_PLAYING"
  | "MATCH_FULL"
  | "NOT_A_PLAYER"
  | "INVALID_NAME"
  | "INVALID_SLIP"
  | "WRONG_SLIP_COUNT"
  | "DUPLICATE_OWN_SLIP"
  | "INVALID_TEAMS"
  | "NAME_NOT_ALLOWED"
  | "NOT_ENOUGH_PLAYERS"
  | "SLIPS_MISSING"
  | "TEAMS_NOT_SET"
  | "NOT_YOUR_TURN"
  | "WRONG_PHASE"
  | "STALE_TURN"
  | "STALE_SLIP"
  | "NOTHING_TO_UNDO"
  | "CANNOT_SKIP";

export class PapelitosError extends Error {
  readonly code: PapelitosErrorCode;

  constructor(code: PapelitosErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "PapelitosError";
    this.code = code;
  }
}

export interface TeamScore {
  teamIndex: number;
  name: string | null;
  /** Points per round, index 0 = round 1. */
  byRound: [number, number, number];
  total: number;
}
