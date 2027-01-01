/**
 * URBANO Cruza, 1 vs 1 without a host: both fill the same crossword by turns,
 * each from a hand of letters. The answers and the rival's hand never leave the
 * server.
 *
 * Times are epoch milliseconds. A cell is numbered row * cols + col.
 */

export type CruzaSide = "HOME" | "AWAY";
export type CruzaRoomStatus = "WAITING_OPPONENT" | "PLAYING" | "FINISHED";
export type CruzaMatchStatus = "PLAYING" | "FINISHED";
export type CruzaEndReason = "FILLED" | "RESIGN" | "ABANDONED";
export type CruzaDirection = "H" | "V";

export interface CruzaWord {
  /** A to Z and Ñ, without accents. */
  answer: string;
  clue: string;
  row: number;
  col: number;
  dir: CruzaDirection;
}

export interface CruzaPuzzle {
  id: string;
  title: string;
  rows: number;
  cols: number;
  words: CruzaWord[];
}

export interface CruzaPlayer {
  side: CruzaSide;
  displayName: string;
  rematchRequested: boolean;
  seriesWins: number;
}

/** What the last turn did. Nothing in it is secret. */
export interface CruzaTurnSummary {
  side: CruzaSide;
  /** The cells it filled. */
  cells: number[];
  /** The words it completed, as positions in the puzzle's list. */
  words: number[];
  /** Letters that did not belong and went back to the hand. */
  wrong: number;
  points: number;
  /** Time ran out with nothing sent. */
  missed: boolean;
}

export interface CruzaMatch {
  number: number;
  status: CruzaMatchStatus;
  puzzleId: string;
  /** Who played first; the next match swaps. */
  starter: CruzaSide;
  /** Cell number → who filled it. */
  filled: Record<string, CruzaSide>;
  /** Each hand, as letters. A hand leaves the server only to its owner. */
  racks: Record<CruzaSide, string>;
  scores: Record<CruzaSide, number>;
  /** Turns in a row lost to the clock. */
  missed: Record<CruzaSide, number>;
  turn: CruzaSide | null;
  turnNumber: number;
  turnOpensAt: number | null;
  last: CruzaTurnSummary | null;
  winner: CruzaSide | null;
  endReason: CruzaEndReason | null;
}

export interface CruzaRoomData {
  id: string;
  code: string;
  turnSeconds: number;
  status: CruzaRoomStatus;
  /** HOME first. */
  players: CruzaPlayer[];
  /** The latest match, or null while the second seat is free. */
  match: CruzaMatch | null;
}

export interface CruzaPreview {
  challenger: string;
  open: boolean;
  turnSeconds: number;
}

export interface CruzaSnapshot {
  now: number;
  room: CruzaRoomData;
  /** The latest match's crossword, answers included: for the server only. */
  puzzle: CruzaPuzzle | null;
}

/** How a match starts, worked out by the server. */
export interface CruzaOpening {
  puzzleId: string;
  starter: CruzaSide;
  racks: Record<CruzaSide, string>;
}

export interface CruzaPlacement {
  cell: number;
  letter: string;
}

/** A turn worked out by the server, with everything the storage has to keep. */
export interface ComputedTurn {
  cells: number[];
  words: number[];
  wrong: number;
  points: number;
  racks: Record<CruzaSide, string>;
  next: CruzaSide;
  /** Set when this turn filled the last cell. */
  end: { winner: CruzaSide | null } | null;
}

export type CruzaErrorCode =
  | "INVALID_NAME"
  | "INVALID_TIME"
  | "NAME_TAKEN"
  | "ROOM_NOT_FOUND"
  | "ROOM_CLOSED"
  | "ROOM_FULL"
  | "PLAYER_NOT_FOUND"
  | "NOT_READY"
  | "STALE_MATCH"
  | "STALE_TURN"
  | "MATCH_IN_PROGRESS"
  | "NOT_PLAYING"
  | "NOT_YOUR_TURN"
  | "INVALID_LETTERS"
  | "INVALID_TOKEN"
  | "SEAT_NOT_FOUND"
  | "NO_PUZZLES"
  | "CODE_ALLOCATION_FAILED";

export class CruzaError extends Error {
  readonly code: CruzaErrorCode;

  constructor(code: CruzaErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "CruzaError";
    this.code = code;
  }
}
