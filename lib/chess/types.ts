/**
 * Chess, 1 vs 1 without a host, on the clock: each player has a number of
 * minutes for the whole game. Nothing on the board is secret; only the players'
 * tokens are.
 *
 * Times are epoch milliseconds; clocks are milliseconds left.
 */

import type { ChessOutcome, PromotionPiece } from "./engine";

export type ChessSide = "HOME" | "AWAY";
export type ChessRoomStatus = "WAITING_OPPONENT" | "PLAYING" | "FINISHED";
export type ChessMatchStatus = "PLAYING" | "FINISHED";
export type ChessEndReason = ChessOutcome | "RESIGN" | "TIMEOUT" | "TIMEOUT_MATERIAL" | "AGREEMENT";
export type ChessDrawAction = "OFFER" | "ACCEPT" | "DECLINE";

export interface ChessPlayer {
  side: ChessSide;
  displayName: string;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface ChessMatch {
  number: number;
  status: ChessMatchStatus;
  /** Who plays white; the next match swaps. */
  white: ChessSide;
  fen: string;
  /** "e2e4", "e7e8q"; oldest first. */
  moves: string[];
  /** Position keys since the last capture or pawn move, for repetition. Never leaves the server. */
  seen: string[];
  /** Time left, for the side to move as it was when its turn opened. */
  clockMs: Record<ChessSide, number>;
  /** Whose turn it is; null once finished. The clocks wait for both first moves. */
  turn: ChessSide | null;
  turnOpensAt: number | null;
  /** Whether each could still win if the other ran out of time. */
  canMate: Record<ChessSide, boolean>;
  drawOfferedBy: ChessSide | null;
  winner: ChessSide | null;
  endReason: ChessEndReason | null;
}

export interface ChessRoomData {
  id: string;
  code: string;
  /** Each player's time for a whole game. */
  minutes: number;
  status: ChessRoomStatus;
  /** HOME first. */
  players: ChessPlayer[];
  /** The latest match, or null while the second seat is free. */
  match: ChessMatch | null;
}

export interface ChessPreview {
  challenger: string;
  open: boolean;
  minutes: number;
}

export interface ChessSnapshot {
  now: number;
  room: ChessRoomData;
}

/** A move worked out by the server, with everything the storage has to keep about it. */
export interface ComputedMove {
  uci: string;
  fen: string;
  key: string;
  /** A capture or a pawn move: earlier positions can never come back. */
  irreversible: boolean;
  winner: ChessSide | null;
  endReason: ChessEndReason | null;
  canMate: Record<ChessSide, boolean>;
}

export interface MoveInput {
  from: number;
  to: number;
  promotion: PromotionPiece | null;
}

export type ChessErrorCode =
  | "INVALID_NAME"
  | "INVALID_CLOCK"
  | "NAME_TAKEN"
  | "ROOM_NOT_FOUND"
  | "ROOM_CLOSED"
  | "ROOM_FULL"
  | "PLAYER_NOT_FOUND"
  | "SEAT_NOT_FOUND"
  | "NOT_READY"
  | "STALE_MATCH"
  | "STALE_POSITION"
  | "MATCH_IN_PROGRESS"
  | "NOT_PLAYING"
  | "NOT_YOUR_TURN"
  | "ILLEGAL_MOVE"
  | "NO_DRAW_OFFER"
  | "INVALID_DRAW_ACTION"
  | "INVALID_TOKEN"
  | "CODE_ALLOCATION_FAILED";

export class ChessError extends Error {
  readonly code: ChessErrorCode;

  constructor(code: ChessErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ChessError";
    this.code = code;
  }
}
