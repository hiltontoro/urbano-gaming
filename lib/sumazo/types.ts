/**
 * URBANO Sumazo domain types (Product/Sumazo_Minigame.md, "SZ-n").
 *
 * Everybody plays the same board at the same time, each on their own phone. A
 * match is one JSON document: who plays, the round in course (its starting
 * board, the numbers still to come in each column and what each person has
 * played) and the points of every closed round.
 *
 * A round has no stored phase: whether it has not started, is being played or
 * is over follows from the clock and the boards, so nothing has to happen on
 * time for the result to show.
 */

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 20;
/** SZ-10. */
export const ROUNDS = 3;
/** SZ-3. */
export const SIZE = 5;
export const CELLS = SIZE * SIZE;
/** SZ-7. */
export const MOVES_PER_ROUND = 30;
export const ROUND_MS = 120_000;
/** SZ-7: long enough for every phone to hear of the round before it starts (the room is read every 2.5 s). */
export const COUNTDOWN_MS = 4_000;
/** SZ-8: a move made just before the end may still be on its way. */
export const GRACE_MS = 3_000;
/** A phone only estimates the server's clock: a first move may arrive a moment before the start. */
export const EARLY_MS = 1_000;

export type SumazoStatus = "PLAYING" | "FINISHED" | "CANCELLED";
/** COMPLETED: all the rounds. ENDED_EARLY: closed after a round's result (SZ-10). */
export type EndReason = "COMPLETED" | "ENDED_EARLY";

/** From this cell to that one; cells are numbered row by row from the top left, 0 to 24. */
export type Move = [number, number];

/** What one person has played in the round in course. */
export interface PlayedRound {
  moves: Move[];
  /** Worked out by the server from the moves (SZ-8). */
  score: number;
  /** No two equal neighbours are left, so no further move exists. */
  stuck: boolean;
}

export interface Round {
  /** 1 to ROUNDS. */
  number: number;
  startsAt: number;
  endsAt: number;
  /** The board everybody starts from (SZ-5). */
  cells: number[];
  /** Per column, the numbers that will come in, in order (SZ-5). */
  incoming: number[][];
  /** member id -> what they have played. */
  played: Record<string, PlayedRound>;
}

export interface SumazoPlayer {
  memberId: string;
  displayName: string;
  /** The points of each closed round. */
  scores: number[];
}

export interface SumazoMatch {
  id: string;
  roomId: string;
  status: SumazoStatus;
  players: SumazoPlayer[];
  /** null once the match is over: boards and moves are not kept (SZ-12). */
  round: Round | null;
  /** The players with the most points when the match ends (SZ-11). */
  winnerIds: string[];
  endReason: EndReason | null;
  createdAt: number;
  finishedAt: number | null;
}

export type SumazoErrorCode =
  | "INVALID_PLAYERS"
  | "INVALID_MOVE"
  | "MOVES_OUT_OF_SYNC"
  | "ROUND_NOT_STARTED"
  | "NOT_HOST"
  | "NOT_A_PLAYER"
  | "MATCH_CLOSED";

export class SumazoError extends Error {
  readonly code: SumazoErrorCode;

  constructor(code: SumazoErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "SumazoError";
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

/** Own keys only: a member id from a request is never looked up on the prototype. */
export const hasKey = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);
