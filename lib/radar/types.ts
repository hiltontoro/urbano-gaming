/**
 * URBANO Radar: a 1-vs-1 search game without a host.
 *
 * Everything here is the SERVER's picture of a room. It holds both players'
 * hidden figures, so none of it is ever sent to a client as is:
 * lib/radar/projection.ts decides what each player may see.
 *
 * Times are epoch milliseconds.
 */

import type { PulseForm } from "../session/types";

export type RadarSide = "HOME" | "AWAY";
export type RadarRoomStatus = "WAITING_OPPONENT" | "SETUP" | "PLAYING" | "FINISHED";
export type RadarMatchStatus = "SETUP" | "PLAYING" | "FINISHED" | "VOIDED";
export type RadarEndReason = "CLEARED" | "FORFEIT" | "ABANDONED";
export type RadarShotResult = "MISS" | "HIT" | "SUNK";
/** A figure hidden on a board: 2 to 4 cells in a straight line. Same shape as the hosted Pulse. */
export type RadarForm = PulseForm;

export interface RadarPlayer {
  side: RadarSide;
  displayName: string;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface RadarShot {
  /** Who fired; the cell is on the other player's board. */
  side: RadarSide;
  row: number;
  col: number;
  result: RadarShotResult;
}

export interface RadarMatch {
  number: number;
  status: RadarMatchStatus;
  forms: Record<RadarSide, RadarForm[] | null>;
  /** Whose turn it is; null unless PLAYING. */
  turn: RadarSide | null;
  turnOpensAt: number | null;
  turnClosesAt: number | null;
  /** Turns let go by in a row, per player. */
  missed: Record<RadarSide, number>;
  /** Oldest first. */
  shots: RadarShot[];
  winner: RadarSide | null;
  endReason: RadarEndReason | null;
}

export interface RadarRoomData {
  id: string;
  code: string;
  status: RadarRoomStatus;
  /** HOME first. */
  players: RadarPlayer[];
  /** The latest match, or null while the second seat is free. */
  match: RadarMatch | null;
}

export interface RadarPreview {
  challenger: string;
  open: boolean;
}

export interface RadarSnapshot {
  now: number;
  room: RadarRoomData;
}

export type RadarErrorCode =
  | "INVALID_NAME"
  | "NAME_TAKEN"
  | "ROOM_NOT_FOUND"
  | "ROOM_CLOSED"
  | "ROOM_FULL"
  | "PLAYER_NOT_FOUND"
  | "NOT_READY"
  | "INVALID_SETUP"
  | "SETUP_ALREADY_COMMITTED"
  | "STALE_MATCH"
  | "MATCH_IN_PROGRESS"
  | "NOT_PLAYING"
  | "NOT_YOUR_TURN"
  | "INVALID_CELL"
  | "ALREADY_FIRED"
  | "INVALID_TOKEN"
  /** Seat recovery: this account holds no seat in a live room with that code. */
  | "SEAT_NOT_FOUND"
  | "CODE_ALLOCATION_FAILED";

export class RadarError extends Error {
  readonly code: RadarErrorCode;

  constructor(code: RadarErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "RadarError";
    this.code = code;
  }
}
