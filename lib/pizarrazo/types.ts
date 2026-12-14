/**
 * URBANO Pizarrazo domain types (Product/Pizarrazo_Minigame.md, "PZ-n").
 *
 * A match is one JSON document. It is born PLAYING: the teams and the settings
 * are chosen on the phone of whoever runs the room and arrive together.
 *
 * The drawing itself is not here: it stays on the drawer's phone (PZ-7).
 */

export const MIN_TEAMS = 2;
export const MAX_TEAMS = 4;
export const MIN_TEAM_SIZE = 2;
export const MAX_PLAYERS = 20;
export const TURN_SECONDS_OPTIONS = [45, 60, 90] as const;
export const DEFAULT_TURN_SECONDS = 60;
export const MAX_TURNS_PER_TEAM = 6;
export const DEFAULT_TURNS_PER_TEAM = 3;
/** A "they got it" press for a word guessed as the time ran out still counts this long. */
export const GRACE_MS = 5000;

export type PizarrazoStatus = "PLAYING" | "FINISHED" | "CANCELLED";
/** READY: the next drawer has not started. DRAWING: the clock runs. REVIEW: time is up, the drawer checks the words. */
export type TurnPhase = "READY" | "DRAWING" | "REVIEW";

export interface PizarrazoPlayer {
  memberId: string;
  displayName: string;
  teamIndex: number;
}

export interface Turn {
  /** Identifies the turn; a late tap for an earlier one does nothing. */
  seq: number;
  teamIndex: number;
  drawerId: string;
  phase: TurnPhase;
  endsAt: number | null;
  /** The word being drawn, or the one left over when the time ran out. */
  wordId: string | null;
  /** Words this team guessed in this turn, in order. */
  guessedIds: string[];
}

export interface PizarrazoMatch {
  id: string;
  roomId: string;
  status: PizarrazoStatus;
  players: PizarrazoPlayer[];
  teamCount: number;
  turnSeconds: number;
  turnsPerTeam: number;
  /** Points of the finished turns, by team. */
  scores: number[];
  /** Words already dealt, so none comes back in the same match. */
  usedWordIds: string[];
  /** How many turns each team has finished; chooses who draws next. */
  turnsDone: number[];
  turn: Turn;
  winners: number[];
  createdAt: number;
  finishedAt: number | null;
}

export type PizarrazoErrorCode =
  | "INVALID_TEAMS"
  | "INVALID_CONFIG"
  | "NOT_HOST"
  | "NOT_YOUR_TURN"
  | "STALE_TURN"
  | "STALE_WORD"
  | "WRONG_PHASE"
  | "MATCH_CLOSED";

export class PizarrazoError extends Error {
  readonly code: PizarrazoErrorCode;

  constructor(code: PizarrazoErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "PizarrazoError";
    this.code = code;
  }
}

export interface Deps {
  /** Uniform in [0, 1). */
  rng: () => number;
}

/** Who is asking. The room decides who runs it; the match never stores that. */
export interface Actor {
  memberId: string;
  isHost: boolean;
}
