/**
 * The life of a chess room: seats, clocks and how a match ends. The migration
 * 20261228120000_chess_rooms.sql does the same in SQL, and
 * __tests__/helpers/chessRoomRepositoryContract.ts holds both to one behaviour.
 * Change them together. (How the pieces move is only in engine.ts.)
 */

import {
  START_FEN,
  START_KEY,
  applyMove,
  canMate,
  outcomeOf,
  parseFen,
  positionKey,
  toFen,
  uciOf,
  type Color,
} from "./engine";
import {
  ChessError,
  type ChessDrawAction,
  type ChessEndReason,
  type ChessMatch,
  type ChessRoomData,
  type ChessSide,
  type ComputedMove,
  type MoveInput,
} from "./types";

export const CHESS_RULES = {
  /** The choices for each player's time. */
  minutes: [5, 10, 15] as readonly number[],
  /** Shown while colours are drawn, before white may move. */
  startDelayMs: 3_000,
  /** Half moves played before the clocks run: each one's first move costs no time. */
  freePlies: 2,
  /** A move that left in time still counts. */
  graceMs: 1_000,
  idleMs: 24 * 60 * 60 * 1000,
} as const;

export interface ChessRoomState extends ChessRoomData {
  lastActivityAt: number;
}

export interface ChessRuleDeps {
  random: () => number;
}

export const otherSide = (side: ChessSide): ChessSide => (side === "HOME" ? "AWAY" : "HOME");
export const colorOfSide = (white: ChessSide, side: ChessSide): Color => (side === white ? "w" : "b");

/** What `side` doing `move` leads to. Throws ILLEGAL_MOVE; the storage checks whose turn it is. */
export function computeMove(match: ChessMatch, side: ChessSide, move: MoveInput): ComputedMove {
  const next = applyMove(parseFen(match.fen), move);
  if (!next) throw new ChessError("ILLEGAL_MOVE");
  const key = positionKey(next);
  const irreversible = next.halfmove === 0;
  const outcome = outcomeOf(next, irreversible ? [key] : [...match.seen, key]);
  const black = otherSide(match.white);
  return {
    uci: uciOf(move),
    fen: toFen(next),
    key,
    irreversible,
    winner: outcome === "CHECKMATE" ? side : null,
    endReason: outcome,
    canMate: { [match.white]: canMate(next, "w"), [black]: canMate(next, "b") } as Record<ChessSide, boolean>,
  };
}

/** Whether the side to move is on the clock: not until both have made their first move. */
export function clockRuns(match: ChessMatch): boolean {
  return match.status === "PLAYING" && match.moves.length >= CHESS_RULES.freePlies;
}

/** What the side to move has left at `now`. */
function timeLeft(match: ChessMatch, now: number): number {
  const left = match.clockMs[match.turn!];
  return clockRuns(match) ? Math.max(0, left - Math.max(0, now - match.turnOpensAt!)) : left;
}

export function assertLive(state: ChessRoomState, now: number): void {
  if (state.lastActivityAt < now - CHESS_RULES.idleMs) throw new ChessError("ROOM_CLOSED");
}

export function createRoomState(input: {
  id: string;
  code: string;
  minutes: number;
  displayName: string;
  now: number;
}): ChessRoomState {
  return {
    id: input.id,
    code: input.code,
    minutes: input.minutes,
    status: "WAITING_OPPONENT",
    players: [{ side: "HOME", displayName: input.displayName, rematchRequested: false, seriesWins: 0 }],
    match: null,
    lastActivityAt: input.now,
  };
}

function openMatch(state: ChessRoomState, white: ChessSide, now: number): void {
  const time = state.minutes * 60_000;
  state.match = {
    number: (state.match?.number ?? 0) + 1,
    status: "PLAYING",
    white,
    fen: START_FEN,
    moves: [],
    seen: [START_KEY],
    clockMs: { HOME: time, AWAY: time },
    turn: white,
    turnOpensAt: now + CHESS_RULES.startDelayMs,
    canMate: { HOME: true, AWAY: true },
    drawOfferedBy: null,
    winner: null,
    endReason: null,
  };
  state.status = "PLAYING";
  for (const player of state.players) player.rematchRequested = false;
}

export function joinRoomState(
  state: ChessRoomState,
  displayName: string,
  nameKey: (name: string) => string,
  now: number,
  deps: ChessRuleDeps
): void {
  assertLive(state, now);
  if (state.players.length > 1) throw new ChessError("ROOM_FULL");
  if (nameKey(state.players[0].displayName) === nameKey(displayName)) throw new ChessError("NAME_TAKEN");
  state.players.push({ side: "AWAY", displayName, rematchRequested: false, seriesWins: 0 });
  openMatch(state, deps.random() < 0.5 ? "HOME" : "AWAY", now);
  state.lastActivityAt = now;
}

function end(state: ChessRoomState, winner: ChessSide | null, reason: ChessEndReason, now: number): void {
  const match = state.match!;
  match.clockMs[match.turn!] = timeLeft(match, now);
  match.status = "FINISHED";
  match.winner = winner;
  match.endReason = reason;
  match.turn = null;
  match.turnOpensAt = null;
  match.drawOfferedBy = null;
  state.status = "FINISHED";
  if (winner) state.players.find((p) => p.side === winner)!.seriesWins += 1;
}

/** Brings a match up to the clock: whoever's time ran out loses, or draws if the other cannot mate. */
export function advanceRoom(state: ChessRoomState, now: number): void {
  const match = state.match;
  if (!match || !clockRuns(match)) return;
  if (now <= match.turnOpensAt! + match.clockMs[match.turn!] + CHESS_RULES.graceMs) return;
  const rival = otherSide(match.turn!);
  if (match.canMate[rival]) end(state, rival, "TIMEOUT", now);
  else end(state, null, "TIMEOUT_MATERIAL", now);
}

/** The latest match, if it is the one named and still going. */
function running(state: ChessRoomState, matchNumber: number): ChessMatch {
  const match = state.match;
  if (!match) throw new ChessError("NOT_READY");
  if (match.number !== matchNumber) throw new ChessError("STALE_MATCH");
  if (match.status !== "PLAYING") throw new ChessError("NOT_PLAYING");
  return match;
}

/** Stores a move worked out from the position after `ply` half moves. */
export function play(
  state: ChessRoomState,
  side: ChessSide,
  matchNumber: number,
  ply: number,
  move: ComputedMove,
  now: number
): void {
  const match = running(state, matchNumber);
  if (match.turn !== side || now < match.turnOpensAt!) throw new ChessError("NOT_YOUR_TURN");
  if (match.moves.length !== ply) throw new ChessError("STALE_POSITION");

  match.clockMs[side] = timeLeft(match, now);
  match.moves.push(move.uci);
  match.fen = move.fen;
  match.seen = move.irreversible ? [move.key] : [...match.seen, move.key];
  match.canMate = { HOME: move.canMate.HOME, AWAY: move.canMate.AWAY };
  // Moving turns the rival's offer down; one's own stays for the rival to answer.
  if (match.drawOfferedBy !== side) match.drawOfferedBy = null;
  match.turn = otherSide(side);
  match.turnOpensAt = now;
  state.lastActivityAt = now;
  if (move.endReason) end(state, move.winner, move.endReason, now);
}

export function resign(state: ChessRoomState, side: ChessSide, matchNumber: number, now: number): void {
  running(state, matchNumber);
  state.lastActivityAt = now;
  end(state, otherSide(side), "RESIGN", now);
}

/** Offering a draw to someone who offered one accepts it. */
export function answerDraw(
  state: ChessRoomState,
  side: ChessSide,
  matchNumber: number,
  action: ChessDrawAction,
  now: number
): void {
  const match = running(state, matchNumber);
  if (action !== "OFFER" && action !== "ACCEPT" && action !== "DECLINE") throw new ChessError("INVALID_DRAW_ACTION");
  const offered = match.drawOfferedBy === otherSide(side);
  if (action === "OFFER" && !offered) match.drawOfferedBy = side;
  else if (!offered) throw new ChessError("NO_DRAW_OFFER");
  else if (action === "DECLINE") match.drawOfferedBy = null;
  else end(state, null, "AGREEMENT", now);
  state.lastActivityAt = now;
}

export function requestRematch(state: ChessRoomState, side: ChessSide, matchNumber: number, now: number): void {
  const match = state.match;
  if (!match) throw new ChessError("NOT_READY");
  if (match.number !== matchNumber) throw new ChessError("STALE_MATCH");
  if (state.status !== "FINISHED") throw new ChessError("MATCH_IN_PROGRESS");
  state.players.find((p) => p.side === side)!.rematchRequested = true;
  state.lastActivityAt = now;
  if (state.players.every((p) => p.rematchRequested)) openMatch(state, otherSide(match.white), now);
}

export function roomData(state: ChessRoomState): ChessRoomData {
  const { lastActivityAt: _ignored, ...room } = state;
  return JSON.parse(JSON.stringify(room)) as ChessRoomData;
}
