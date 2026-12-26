/**
 * The rules of URBANO Radar, written once for the in-memory repository. The
 * migration 20261223120000_radar_rooms.sql writes them again in SQL, and
 * __tests__/helpers/radarRoomRepositoryContract.ts holds both to one behaviour.
 * Change them together.
 */

import { pulseFormsAreValid } from "../session/pulseFormValidation";
import {
  RadarError,
  type RadarForm,
  type RadarRoomData,
  type RadarShotResult,
  type RadarSide,
} from "./types";

export const RADAR_RULES = {
  boardSize: 8,
  /** Cells of the four figures: 2 + 2 + 3 + 4. */
  totalCells: 11,
  /** Shown while the coin is tossed, before the first turn. */
  startDelayMs: 3_000,
  turnMs: 60_000,
  /** A shot that left in time still counts. */
  graceMs: 1_000,
  /** Turns in a row let go by that lose the match. */
  missedToLose: 3,
  /** If by then the other one has let go this many in a row too, nobody was there: no winner. */
  missedToVoid: 2,
  idleMs: 24 * 60 * 60 * 1000,
} as const;

export interface RadarRoomState extends RadarRoomData {
  lastActivityAt: number;
}

export interface RadarRuleDeps {
  random: () => number;
}

export const otherSide = (side: RadarSide): RadarSide => (side === "HOME" ? "AWAY" : "HOME");

/**
 * The layout rules of the hosted Pulse, on a clean copy: whatever else came with
 * the request is left behind.
 */
export function cleanForms(raw: unknown): RadarForm[] {
  if (!Array.isArray(raw) || raw.length !== 4) throw new RadarError("INVALID_SETUP");
  const forms = raw.map((form, index) => {
    const cells = (form as { cells?: unknown } | null)?.cells;
    if (!Array.isArray(cells) || cells.length > 4) throw new RadarError("INVALID_SETUP");
    return {
      formId: `f${index + 1}`,
      cells: cells.map((cell) => {
        const { row, col } = (cell ?? {}) as { row?: unknown; col?: unknown };
        if (typeof row !== "number" || typeof col !== "number") throw new RadarError("INVALID_SETUP");
        return { row, col };
      }),
    };
  });
  if (!pulseFormsAreValid(forms)) throw new RadarError("INVALID_SETUP");
  return forms;
}

export function assertLive(state: RadarRoomState, now: number): void {
  if (state.lastActivityAt < now - RADAR_RULES.idleMs) throw new RadarError("ROOM_CLOSED");
}

export function createRoomState(input: { id: string; code: string; displayName: string; now: number }): RadarRoomState {
  return {
    id: input.id,
    code: input.code,
    status: "WAITING_OPPONENT",
    players: [{ side: "HOME", displayName: input.displayName, rematchRequested: false, seriesWins: 0 }],
    match: null,
    lastActivityAt: input.now,
  };
}

function openSetup(state: RadarRoomState): void {
  state.match = {
    number: (state.match?.number ?? 0) + 1,
    status: "SETUP",
    forms: { HOME: null, AWAY: null },
    turn: null,
    turnOpensAt: null,
    turnClosesAt: null,
    missed: { HOME: 0, AWAY: 0 },
    shots: [],
    winner: null,
    endReason: null,
  };
  state.status = "SETUP";
  for (const player of state.players) player.rematchRequested = false;
}

export function joinRoomState(
  state: RadarRoomState,
  displayName: string,
  nameKey: (name: string) => string,
  now: number
): void {
  assertLive(state, now);
  if (state.players.length > 1) throw new RadarError("ROOM_FULL");
  if (nameKey(state.players[0].displayName) === nameKey(displayName)) throw new RadarError("NAME_TAKEN");
  state.players.push({ side: "AWAY", displayName, rematchRequested: false, seriesWins: 0 });
  openSetup(state);
  state.lastActivityAt = now;
}

function end(
  state: RadarRoomState,
  winner: RadarSide | null,
  reason: "CLEARED" | "FORFEIT" | "ABANDONED"
): void {
  const match = state.match!;
  match.status = winner ? "FINISHED" : "VOIDED";
  match.winner = winner;
  match.endReason = reason;
  match.turn = null;
  match.turnOpensAt = null;
  match.turnClosesAt = null;
  state.status = "FINISHED";
  if (winner) state.players.find((p) => p.side === winner)!.seriesWins += 1;
}

/** Brings a match up to the clock: turns that ran out pass to the other player, or end the match. */
export function advanceRoom(state: RadarRoomState, now: number): void {
  const match = state.match;
  while (match && match.status === "PLAYING" && now > match.turnClosesAt! + RADAR_RULES.graceMs) {
    const late = match.turn!;
    match.missed[late] += 1;
    if (match.missed[late] >= RADAR_RULES.missedToLose) {
      if (match.missed[otherSide(late)] >= RADAR_RULES.missedToVoid) end(state, null, "ABANDONED");
      else end(state, otherSide(late), "FORFEIT");
      return;
    }
    match.turn = otherSide(late);
    match.turnOpensAt = match.turnClosesAt;
    match.turnClosesAt = match.turnClosesAt! + RADAR_RULES.turnMs;
  }
}

export function commitForms(
  state: RadarRoomState,
  side: RadarSide,
  matchNumber: number,
  raw: unknown,
  now: number,
  deps: RadarRuleDeps
): void {
  const match = state.match;
  if (!match) throw new RadarError("NOT_READY");
  if (match.number !== matchNumber) throw new RadarError("STALE_MATCH");
  const forms = cleanForms(raw);
  const committed = match.forms[side];
  if (committed) {
    // A repeat of the same layout is harmless; a different one is a second attempt.
    if (layoutKey(committed) === layoutKey(forms)) return;
    throw new RadarError("SETUP_ALREADY_COMMITTED");
  }
  if (match.status !== "SETUP") throw new RadarError("NOT_READY");
  match.forms[side] = forms;
  state.lastActivityAt = now;
  if (match.forms[otherSide(side)]) {
    match.status = "PLAYING";
    state.status = "PLAYING";
    match.turn = deps.random() < 0.5 ? "HOME" : "AWAY";
    match.turnOpensAt = now + RADAR_RULES.startDelayMs;
    match.turnClosesAt = match.turnOpensAt + RADAR_RULES.turnMs;
  }
}

/** Which cells are taken, in an order that does not depend on how they were listed. */
function layoutKey(forms: RadarForm[]): string {
  return forms
    .map((f) => f.cells.map((c) => c.row * RADAR_RULES.boardSize + c.col).sort((a, b) => a - b).join(","))
    .sort()
    .join(";");
}

export function fire(
  state: RadarRoomState,
  side: RadarSide,
  matchNumber: number,
  row: number,
  col: number,
  now: number
): void {
  const match = state.match;
  if (!match) throw new RadarError("NOT_READY");
  if (match.number !== matchNumber) throw new RadarError("STALE_MATCH");
  if (match.status !== "PLAYING") throw new RadarError("NOT_PLAYING");
  if (match.turn !== side || now < match.turnOpensAt!) throw new RadarError("NOT_YOUR_TURN");
  const onBoard = (n: number) => Number.isInteger(n) && n >= 0 && n < RADAR_RULES.boardSize;
  if (!onBoard(row) || !onBoard(col)) throw new RadarError("INVALID_CELL");
  const mine = match.shots.filter((s) => s.side === side);
  if (mine.some((s) => s.row === row && s.col === col)) throw new RadarError("ALREADY_FIRED");

  const form = match.forms[otherSide(side)]!.find((f) => f.cells.some((c) => c.row === row && c.col === col));
  let result: RadarShotResult = "MISS";
  if (form) {
    const found = form.cells.every(
      (c) => (c.row === row && c.col === col) || mine.some((s) => s.row === c.row && s.col === c.col)
    );
    result = found ? "SUNK" : "HIT";
  }
  match.shots.push({ side, row, col, result });
  match.missed[side] = 0;
  state.lastActivityAt = now;

  const hits = match.shots.filter((s) => s.side === side && s.result !== "MISS").length;
  if (hits === RADAR_RULES.totalCells) {
    end(state, side, "CLEARED");
    return;
  }
  match.turn = otherSide(side);
  match.turnOpensAt = now;
  match.turnClosesAt = now + RADAR_RULES.turnMs;
}

export function requestRematch(state: RadarRoomState, side: RadarSide, matchNumber: number, now: number): void {
  const match = state.match;
  if (!match) throw new RadarError("NOT_READY");
  if (match.number !== matchNumber) throw new RadarError("STALE_MATCH");
  if (state.status !== "FINISHED") throw new RadarError("MATCH_IN_PROGRESS");
  state.players.find((p) => p.side === side)!.rematchRequested = true;
  state.lastActivityAt = now;
  if (state.players.every((p) => p.rematchRequested)) openSetup(state);
}

export function roomData(state: RadarRoomState): RadarRoomData {
  const { lastActivityAt: _ignored, ...room } = state;
  return JSON.parse(JSON.stringify(room)) as RadarRoomData;
}
