/**
 * The line games: Tic Tac Toe and 4 en línea, 1 vs 1 without a host. One board,
 * two players, take turns, first to line theirs up wins. Nothing on the board is
 * secret; only the players' tokens are.
 *
 * Times are epoch milliseconds.
 */

export type LineaGame = "TICTACTOE" | "FOUR";
export type LineaSide = "HOME" | "AWAY";
export type LineaRoomStatus = "WAITING_OPPONENT" | "PLAYING" | "FINISHED";
export type LineaMatchStatus = "PLAYING" | "FINISHED" | "VOIDED";
export type LineaEndReason = "LINE" | "DRAW" | "FORFEIT" | "ABANDONED";

export interface LineaPlayer {
  side: LineaSide;
  displayName: string;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface LineaMove {
  side: LineaSide;
  /** 0 is the top row. */
  row: number;
  col: number;
}

export interface LineaMatch {
  number: number;
  status: LineaMatchStatus;
  /** Who started this match; the next one starts with the other. */
  first: LineaSide;
  /** Whose turn it is; null unless PLAYING. */
  turn: LineaSide | null;
  turnOpensAt: number | null;
  turnClosesAt: number | null;
  /** Turns let go by in a row, per player. */
  missed: Record<LineaSide, number>;
  /** Oldest first. */
  moves: LineaMove[];
  /** Null while playing, on a draw and on a voided match. */
  winner: LineaSide | null;
  endReason: LineaEndReason | null;
}

export interface LineaRoomData {
  id: string;
  code: string;
  game: LineaGame;
  status: LineaRoomStatus;
  /** HOME first. */
  players: LineaPlayer[];
  /** The latest match, or null while the second seat is free. */
  match: LineaMatch | null;
}

export interface LineaPreview {
  game: LineaGame;
  challenger: string;
  open: boolean;
}

export interface LineaSnapshot {
  now: number;
  room: LineaRoomData;
}

export type LineaErrorCode =
  | "INVALID_NAME"
  | "INVALID_GAME"
  | "NAME_TAKEN"
  | "ROOM_NOT_FOUND"
  | "ROOM_CLOSED"
  | "ROOM_FULL"
  | "PLAYER_NOT_FOUND"
  | "SEAT_NOT_FOUND"
  | "NOT_READY"
  | "STALE_MATCH"
  | "MATCH_IN_PROGRESS"
  | "NOT_PLAYING"
  | "NOT_YOUR_TURN"
  | "INVALID_CELL"
  | "CELL_TAKEN"
  | "INVALID_TOKEN"
  | "CODE_ALLOCATION_FAILED";

export class LineaError extends Error {
  readonly code: LineaErrorCode;

  constructor(code: LineaErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "LineaError";
    this.code = code;
  }
}
