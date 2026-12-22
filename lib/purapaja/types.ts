/**
 * URBANO Pura Paja domain types (Product/Pura_Paja_Minigame.md, "PP-n").
 *
 * A match is one JSON document. It is born PLAYING with everybody writing;
 * whoever runs the room chooses who plays on their phone, so there is no setup
 * state to store.
 */

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 20;
/** PP-6: with one writer there is nothing to compare. */
export const MIN_WRITERS = 2;
/** PP-3: two truths and one lie. */
export const STATEMENT_COUNT = 3;
/** PP-5, counted in characters as a person sees them (code points). */
export const MAX_STATEMENT_LENGTH = 100;

export type PuraPajaStatus = "PLAYING" | "FINISHED" | "CANCELLED";
/** WRITE: everybody writes. VOTE: one person's three are on every phone. REVEAL: the table sees which was the lie. */
export type PuraPajaPhase = "WRITE" | "VOTE" | "REVEAL";
/** COMPLETED: everyone who wrote had a turn. ENDED_EARLY: closed after a reveal (PP-14). */
export type EndReason = "COMPLETED" | "ENDED_EARLY";

export interface PuraPajaPlayer {
  memberId: string;
  displayName: string;
  /** PP-13. */
  points: number;
  /** How many votes this player's lies drew away from them: who fooled the most (PP-15). */
  fooled: number;
  /** How many lies this player spotted (PP-15). */
  spotted: number;
}

/** What one person wrote; theirs alone until their turn. */
export interface Submission {
  truth1: string;
  truth2: string;
  lie: string;
}

/** The turn being voted on. */
export interface OpenTurn {
  /** Starts at 1; identifies this turn so a late tap for an earlier one does nothing. */
  seq: number;
  authorId: string;
  /** The three, shuffled once for the whole table (PP-8). */
  statements: string[];
  /** Secret until the reveal: only the author's phone receives it (PP-16). */
  lieIndex: number;
  /** member id -> which one they think is the lie; secret until the reveal. */
  votes: Record<string, number>;
}

/** What the last closed turn did; public to the whole table (PP-11). */
export interface TurnResult {
  seq: number;
  authorId: string;
  statements: string[];
  lieIndex: number;
  /** Voted for the lie: one point each. */
  spottedIds: string[];
  /** Voted for a truth: one point each for the author. */
  fooledIds: string[];
}

export interface PuraPajaMatch {
  id: string;
  roomId: string;
  status: PuraPajaStatus;
  phase: PuraPajaPhase;
  players: PuraPajaPlayer[];
  /** member id -> what they wrote. Emptied when the match ends (PP-17). */
  submissions: Record<string, Submission>;
  /** Who gets a turn, in order (PP-7); empty while people are still writing. */
  order: string[];
  open: OpenTurn | null;
  last: TurnResult | null;
  /** The players with the most points when the match ends (PP-15). */
  winnerIds: string[];
  endReason: EndReason | null;
  createdAt: number;
  finishedAt: number | null;
}

export type PuraPajaErrorCode =
  | "INVALID_PLAYERS"
  | "INVALID_STATEMENT"
  | "REPEATED_STATEMENT"
  | "INVALID_VOTE"
  | "NOT_HOST"
  | "NOT_A_PLAYER"
  | "OWN_TURN"
  | "WRITING_CLOSED"
  | "NOT_ENOUGH_WRITERS"
  | "MATCH_CLOSED";

export class PuraPajaError extends Error {
  readonly code: PuraPajaErrorCode;

  constructor(code: PuraPajaErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "PuraPajaError";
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
