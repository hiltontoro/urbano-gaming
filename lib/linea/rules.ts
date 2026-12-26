/**
 * The rules of the line games, written once for the in-memory repository. The
 * migration 20261227120000_linea_rooms.sql writes them again in SQL, and
 * __tests__/helpers/lineaRoomRepositoryContract.ts holds both to one behaviour.
 * Change them together.
 */

import {
  LineaError,
  type LineaEndReason,
  type LineaGame,
  type LineaMove,
  type LineaRoomData,
  type LineaSide,
} from "./types";

export const LINEA_BOARDS: Record<LineaGame, { rows: number; cols: number; line: number; gravity: boolean }> = {
  TICTACTOE: { rows: 3, cols: 3, line: 3, gravity: false },
  FOUR: { rows: 6, cols: 7, line: 4, gravity: true },
};

export const LINEA_RULES = {
  /** Shown while the coin is tossed, before the first turn. */
  startDelayMs: 3_000,
  turnMs: 60_000,
  /** A move that left in time still counts. */
  graceMs: 1_000,
  /** Turns in a row let go by that lose the match. */
  missedToLose: 3,
  /** If by then the other one has let go this many in a row too, nobody was there: no winner. */
  missedToVoid: 2,
  idleMs: 24 * 60 * 60 * 1000,
} as const;

export interface LineaRoomState extends LineaRoomData {
  lastActivityAt: number;
}

export interface LineaRuleDeps {
  random: () => number;
}

export const otherSide = (side: LineaSide): LineaSide => (side === "HOME" ? "AWAY" : "HOME");

/** The cells of the line through `move` that wins the game, or [] if there is none. */
export function winningLine(game: LineaGame, moves: LineaMove[], move: LineaMove): Array<{ row: number; col: number }> {
  const mine = new Set(moves.filter((m) => m.side === move.side).map((m) => `${m.row},${m.col}`));
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const cells = [{ row: move.row, col: move.col }];
    for (const way of [1, -1]) {
      for (let step = 1; ; step++) {
        const row = move.row + dr * step * way;
        const col = move.col + dc * step * way;
        if (!mine.has(`${row},${col}`)) break;
        cells.push({ row, col });
      }
    }
    if (cells.length >= LINEA_BOARDS[game].line) return cells;
  }
  return [];
}

export function assertLive(state: LineaRoomState, now: number): void {
  if (state.lastActivityAt < now - LINEA_RULES.idleMs) throw new LineaError("ROOM_CLOSED");
}

export function createRoomState(input: {
  id: string;
  code: string;
  game: LineaGame;
  displayName: string;
  now: number;
}): LineaRoomState {
  return {
    id: input.id,
    code: input.code,
    game: input.game,
    status: "WAITING_OPPONENT",
    players: [{ side: "HOME", displayName: input.displayName, rematchRequested: false, seriesWins: 0 }],
    match: null,
    lastActivityAt: input.now,
  };
}

function openMatch(state: LineaRoomState, first: LineaSide, now: number): void {
  const opens = now + LINEA_RULES.startDelayMs;
  state.match = {
    number: (state.match?.number ?? 0) + 1,
    status: "PLAYING",
    first,
    turn: first,
    turnOpensAt: opens,
    turnClosesAt: opens + LINEA_RULES.turnMs,
    missed: { HOME: 0, AWAY: 0 },
    moves: [],
    winner: null,
    endReason: null,
  };
  state.status = "PLAYING";
  for (const player of state.players) player.rematchRequested = false;
}

export function joinRoomState(
  state: LineaRoomState,
  displayName: string,
  nameKey: (name: string) => string,
  now: number,
  deps: LineaRuleDeps
): void {
  assertLive(state, now);
  if (state.players.length > 1) throw new LineaError("ROOM_FULL");
  if (nameKey(state.players[0].displayName) === nameKey(displayName)) throw new LineaError("NAME_TAKEN");
  state.players.push({ side: "AWAY", displayName, rematchRequested: false, seriesWins: 0 });
  openMatch(state, deps.random() < 0.5 ? "HOME" : "AWAY", now);
  state.lastActivityAt = now;
}

function end(state: LineaRoomState, winner: LineaSide | null, reason: LineaEndReason): void {
  const match = state.match!;
  match.status = reason === "ABANDONED" ? "VOIDED" : "FINISHED";
  match.winner = winner;
  match.endReason = reason;
  match.turn = null;
  match.turnOpensAt = null;
  match.turnClosesAt = null;
  state.status = "FINISHED";
  if (winner) state.players.find((p) => p.side === winner)!.seriesWins += 1;
}

/** Brings a match up to the clock: turns that ran out pass to the other player, or end the match. */
export function advanceRoom(state: LineaRoomState, now: number): void {
  const match = state.match;
  while (match && match.status === "PLAYING" && now > match.turnClosesAt! + LINEA_RULES.graceMs) {
    const late = match.turn!;
    match.missed[late] += 1;
    if (match.missed[late] >= LINEA_RULES.missedToLose) {
      if (match.missed[otherSide(late)] >= LINEA_RULES.missedToVoid) end(state, null, "ABANDONED");
      else end(state, otherSide(late), "FORFEIT");
      return;
    }
    match.turn = otherSide(late);
    match.turnOpensAt = match.turnClosesAt;
    match.turnClosesAt = match.turnClosesAt! + LINEA_RULES.turnMs;
  }
}

/** One move. In 4 en línea only the column counts: the piece falls to the lowest free row. */
export function play(
  state: LineaRoomState,
  side: LineaSide,
  matchNumber: number,
  row: number,
  col: number,
  now: number
): void {
  const match = state.match;
  if (!match) throw new LineaError("NOT_READY");
  if (match.number !== matchNumber) throw new LineaError("STALE_MATCH");
  if (match.status !== "PLAYING") throw new LineaError("NOT_PLAYING");
  if (match.turn !== side || now < match.turnOpensAt!) throw new LineaError("NOT_YOUR_TURN");
  const board = LINEA_BOARDS[state.game];
  const within = (n: number, size: number) => Number.isInteger(n) && n >= 0 && n < size;
  if (!within(col, board.cols)) throw new LineaError("INVALID_CELL");
  let landing = row;
  if (board.gravity) {
    landing = board.rows - 1 - match.moves.filter((m) => m.col === col).length;
    if (landing < 0) throw new LineaError("CELL_TAKEN");
  } else {
    if (!within(row, board.rows)) throw new LineaError("INVALID_CELL");
    if (match.moves.some((m) => m.row === row && m.col === col)) throw new LineaError("CELL_TAKEN");
  }

  const move = { side, row: landing, col };
  match.moves.push(move);
  match.missed[side] = 0;
  state.lastActivityAt = now;

  if (winningLine(state.game, match.moves, move).length) return end(state, side, "LINE");
  if (match.moves.length === board.rows * board.cols) return end(state, null, "DRAW");
  match.turn = otherSide(side);
  match.turnOpensAt = now;
  match.turnClosesAt = now + LINEA_RULES.turnMs;
}

export function requestRematch(state: LineaRoomState, side: LineaSide, matchNumber: number, now: number): void {
  const match = state.match;
  if (!match) throw new LineaError("NOT_READY");
  if (match.number !== matchNumber) throw new LineaError("STALE_MATCH");
  if (state.status !== "FINISHED") throw new LineaError("MATCH_IN_PROGRESS");
  state.players.find((p) => p.side === side)!.rematchRequested = true;
  state.lastActivityAt = now;
  if (state.players.every((p) => p.rematchRequested)) openMatch(state, otherSide(match.first), now);
}

export function roomData(state: LineaRoomState): LineaRoomData {
  const { lastActivityAt: _ignored, ...room } = state;
  return JSON.parse(JSON.stringify(room)) as LineaRoomData;
}
