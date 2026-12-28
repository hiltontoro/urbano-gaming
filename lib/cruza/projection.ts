/**
 * What leaves the server about a room. While a match is going, a cell's letter
 * leaves only once somebody has filled it, and a player gets their own hand and
 * only the size of the rival's. Every field is picked by name, so nothing added
 * to a puzzle or a match later leaves by itself.
 */

import { solutionOf, wordCells } from "./rules";
import type {
  CruzaDirection,
  CruzaEndReason,
  CruzaMatch,
  CruzaMatchStatus,
  CruzaPreview,
  CruzaPuzzle,
  CruzaRoomStatus,
  CruzaSide,
  CruzaSnapshot,
  CruzaTurnSummary,
} from "./types";

export type CruzaPreviewView = CruzaPreview;

export function projectPreview(preview: CruzaPreview): CruzaPreviewView {
  return { challenger: preview.challenger, open: preview.open, turnSeconds: preview.turnSeconds };
}

export interface CruzaPlayerView {
  side: CruzaSide;
  displayName: string;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface CruzaCellView {
  cell: number;
  /** Null until filled; once the match ends, every letter. */
  letter: string | null;
  by: CruzaSide | null;
  /** The number printed in the corner of a word's first cell. */
  number: number | null;
}

export interface CruzaWordView {
  /** Its position in the puzzle's list, as `last.words` names it. */
  index: number;
  number: number;
  dir: CruzaDirection;
  cells: number[];
  clue: string;
  done: boolean;
}

export interface CruzaMatchView {
  number: number;
  status: CruzaMatchStatus;
  title: string;
  rows: number;
  cols: number;
  cells: CruzaCellView[];
  words: CruzaWordView[];
  scores: Record<CruzaSide, number>;
  /** The reader's own letters. */
  hand: string;
  /** How many letters the rival holds. */
  rivalHand: number;
  turn: CruzaSide | null;
  turnNumber: number;
  turnOpensAt: number | null;
  turnEndsAt: number | null;
  last: CruzaTurnSummary | null;
  winner: CruzaSide | null;
  endReason: CruzaEndReason | null;
}

export interface CruzaView {
  serverNow: number;
  code: string;
  turnSeconds: number;
  status: CruzaRoomStatus;
  you: CruzaSide;
  players: CruzaPlayerView[];
  match: CruzaMatchView | null;
}

/** Numbers the first cell of each word, in reading order. */
function startNumbers(puzzle: CruzaPuzzle): Map<number, number> {
  const starts = [...new Set(puzzle.words.map((w) => w.row * puzzle.cols + w.col))].sort((a, b) => a - b);
  return new Map(starts.map((cell, i) => [cell, i + 1]));
}

function matchView(match: CruzaMatch, puzzle: CruzaPuzzle, you: CruzaSide, turnSeconds: number): CruzaMatchView {
  const solution = solutionOf(puzzle);
  const numbers = startNumbers(puzzle);
  const over = match.status === "FINISHED";
  const rival: CruzaSide = you === "HOME" ? "AWAY" : "HOME";
  return {
    number: match.number,
    status: match.status,
    title: puzzle.title,
    rows: puzzle.rows,
    cols: puzzle.cols,
    cells: [...solution.keys()]
      .sort((a, b) => a - b)
      .map((cell) => {
        const by = match.filled[String(cell)] ?? null;
        return { cell, letter: by || over ? solution.get(cell)! : null, by, number: numbers.get(cell) ?? null };
      }),
    words: puzzle.words
      .map((word, index) => {
        const cells = wordCells(puzzle, word);
        return {
          index,
          number: numbers.get(cells[0])!,
          dir: word.dir,
          cells,
          clue: word.clue,
          done: cells.every((cell) => Boolean(match.filled[String(cell)])),
        };
      })
      .sort((a, b) => (a.dir === b.dir ? a.number - b.number : a.dir === "H" ? -1 : 1)),
    scores: { HOME: match.scores.HOME, AWAY: match.scores.AWAY },
    hand: match.racks[you],
    rivalHand: match.racks[rival].length,
    turn: match.turn,
    turnNumber: match.turnNumber,
    turnOpensAt: match.turnOpensAt,
    turnEndsAt: match.turnOpensAt === null ? null : match.turnOpensAt + turnSeconds * 1000,
    last: match.last
      ? {
          side: match.last.side,
          cells: [...match.last.cells],
          words: [...match.last.words],
          wrong: match.last.wrong,
          points: match.last.points,
          missed: match.last.missed,
        }
      : null,
    winner: match.winner,
    endReason: match.endReason,
  };
}

export function projectCruza(snapshot: CruzaSnapshot, you: CruzaSide): CruzaView {
  const { room, now, puzzle } = snapshot;
  return {
    serverNow: now,
    code: room.code,
    turnSeconds: room.turnSeconds,
    status: room.status,
    you,
    players: room.players.map((p) => ({
      side: p.side,
      displayName: p.displayName,
      rematchRequested: p.rematchRequested,
      seriesWins: p.seriesWins,
    })),
    match: room.match && puzzle ? matchView(room.match, puzzle, you, room.turnSeconds) : null,
  };
}
