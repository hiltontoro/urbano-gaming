/**
 * What leaves the server about a room. The board has no secrets, but every field
 * is still picked by name, so that nothing added to a room later leaves by itself.
 */

import { winningLine } from "./rules";
import type {
  LineaEndReason,
  LineaGame,
  LineaMatch,
  LineaMatchStatus,
  LineaMove,
  LineaPreview,
  LineaRoomStatus,
  LineaSide,
  LineaSnapshot,
} from "./types";

export type LineaPreviewView = LineaPreview;

export function projectPreview(preview: LineaPreview): LineaPreviewView {
  return { game: preview.game, challenger: preview.challenger, open: preview.open };
}

export interface LineaPlayerView {
  side: LineaSide;
  displayName: string;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface LineaMatchView {
  number: number;
  status: LineaMatchStatus;
  turn: LineaSide | null;
  turnOpensAt: number | null;
  turnClosesAt: number | null;
  missed: Record<LineaSide, number>;
  moves: LineaMove[];
  /** The cells of the winning line; empty unless someone made one. */
  line: Array<{ row: number; col: number }>;
  winner: LineaSide | null;
  endReason: LineaEndReason | null;
}

export interface LineaView {
  serverNow: number;
  code: string;
  game: LineaGame;
  status: LineaRoomStatus;
  you: LineaSide;
  players: LineaPlayerView[];
  match: LineaMatchView | null;
}

function matchView(game: LineaGame, match: LineaMatch): LineaMatchView {
  const moves = match.moves.map((m) => ({ side: m.side, row: m.row, col: m.col }));
  return {
    number: match.number,
    status: match.status,
    turn: match.turn,
    turnOpensAt: match.turnOpensAt,
    turnClosesAt: match.turnClosesAt,
    missed: { HOME: match.missed.HOME, AWAY: match.missed.AWAY },
    moves,
    line: match.endReason === "LINE" ? winningLine(game, moves, moves[moves.length - 1]) : [],
    winner: match.winner,
    endReason: match.endReason,
  };
}

export function projectLinea(snapshot: LineaSnapshot, you: LineaSide): LineaView {
  const { room, now } = snapshot;
  return {
    serverNow: now,
    code: room.code,
    game: room.game,
    status: room.status,
    you,
    players: room.players.map((p) => ({
      side: p.side,
      displayName: p.displayName,
      rematchRequested: p.rematchRequested,
      seriesWins: p.seriesWins,
    })),
    match: room.match ? matchView(room.game, room.match) : null,
  };
}
