/**
 * What leaves the server about a room. The board has no secrets, but every field
 * is still picked by name, so that nothing added to a room later leaves by itself.
 */

import { inCheck, legalMoves, parseFen, uciOf } from "./engine";
import { clockRuns } from "./rules";
import type {
  ChessEndReason,
  ChessMatch,
  ChessMatchStatus,
  ChessPreview,
  ChessRoomStatus,
  ChessSide,
  ChessSnapshot,
} from "./types";

export type ChessPreviewView = ChessPreview;

export function projectPreview(preview: ChessPreview): ChessPreviewView {
  return { challenger: preview.challenger, open: preview.open, minutes: preview.minutes };
}

export interface ChessPlayerView {
  side: ChessSide;
  displayName: string;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface ChessMatchView {
  number: number;
  status: ChessMatchStatus;
  white: ChessSide;
  fen: string;
  /** Half moves played. */
  ply: number;
  lastMove: string | null;
  /** Whether the side to move is in check. */
  check: boolean;
  /** The moves the reader may make now; empty unless it is their turn. */
  legal: string[];
  clockMs: Record<ChessSide, number>;
  turn: ChessSide | null;
  turnOpensAt: number | null;
  /** Whether the clock of the side to move is running. */
  clockRunning: boolean;
  drawOfferedBy: ChessSide | null;
  winner: ChessSide | null;
  endReason: ChessEndReason | null;
}

export interface ChessView {
  serverNow: number;
  code: string;
  minutes: number;
  status: ChessRoomStatus;
  you: ChessSide;
  players: ChessPlayerView[];
  match: ChessMatchView | null;
}

function matchView(match: ChessMatch, you: ChessSide): ChessMatchView {
  const position = parseFen(match.fen);
  return {
    number: match.number,
    status: match.status,
    white: match.white,
    fen: match.fen,
    ply: match.moves.length,
    lastMove: match.moves.length ? match.moves[match.moves.length - 1] : null,
    check: inCheck(position),
    legal: match.status === "PLAYING" && match.turn === you ? legalMoves(position).map(uciOf) : [],
    clockMs: { HOME: match.clockMs.HOME, AWAY: match.clockMs.AWAY },
    turn: match.turn,
    turnOpensAt: match.turnOpensAt,
    clockRunning: clockRuns(match),
    drawOfferedBy: match.drawOfferedBy,
    winner: match.winner,
    endReason: match.endReason,
  };
}

export function projectChess(snapshot: ChessSnapshot, you: ChessSide): ChessView {
  const { room, now } = snapshot;
  return {
    serverNow: now,
    code: room.code,
    minutes: room.minutes,
    status: room.status,
    you,
    players: room.players.map((p) => ({
      side: p.side,
      displayName: p.displayName,
      rematchRequested: p.rematchRequested,
      seriesWins: p.seriesWins,
    })),
    match: room.match ? matchView(room.match, you) : null,
  };
}
