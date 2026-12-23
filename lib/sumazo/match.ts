import { randomInt } from "crypto";

import { dealRound, replay } from "./board";
import {
  CELLS,
  COUNTDOWN_MS,
  EARLY_MS,
  GRACE_MS,
  hasKey,
  MAX_PLAYERS,
  MIN_PLAYERS,
  MOVES_PER_ROUND,
  ROUND_MS,
  ROUNDS,
  SumazoError,
  type Actor,
  type Deps,
  type EndReason,
  type Move,
  type PlayedRound,
  type Round,
  type SumazoMatch,
} from "./types";

/**
 * URBANO Sumazo rules engine (Product/Sumazo_Minigame.md).
 *
 * Every transition takes the current match and returns a new one; the input
 * is never mutated. Randomness and the time are injected. A repeated tap or a
 * retried request returns the state unchanged instead of acting twice:
 * commands that move the match name the round they were aimed at.
 */

export function defaultDeps(): Deps {
  return { rng: () => randomInt(0, 2 ** 32) / 2 ** 32 };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** SZ-7: a new board for everybody, opening after the countdown. */
function openRound(number: number, now: number, deps: Deps): Round {
  const { cells, incoming } = dealRound(deps);
  const startsAt = now + COUNTDOWN_MS;
  return { number, startsAt, endsAt: startsAt + ROUND_MS, cells, incoming, played: {} };
}

/** SZ-1: deals a new match and opens its first round. */
export function createSumazoMatch(
  input: {
    id: string;
    roomId: string;
    players: ReadonlyArray<{ memberId: string; displayName: string }>;
    now: number;
  },
  deps: Deps = defaultDeps()
): SumazoMatch {
  const ids = new Set(input.players.map((p) => p.memberId));
  if (ids.size !== input.players.length) throw new SumazoError("INVALID_PLAYERS", "someone is listed twice");
  if (input.players.length < MIN_PLAYERS || input.players.length > MAX_PLAYERS) {
    throw new SumazoError("INVALID_PLAYERS", `${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
  }
  return {
    id: input.id,
    roomId: input.roomId,
    status: "PLAYING",
    players: input.players.map((p) => ({ memberId: p.memberId, displayName: p.displayName, scores: [] })),
    round: openRound(1, input.now, deps),
    winnerIds: [],
    endReason: null,
    createdAt: input.now,
    finishedAt: null,
  };
}

function requireHost(actor: Actor): void {
  if (!actor.isHost) throw new SumazoError("NOT_HOST");
}

function requirePlaying(match: SumazoMatch): void {
  if (match.status !== "PLAYING") throw new SumazoError("MATCH_CLOSED");
}

/** Nothing more can be done with this board. */
export function isDone(played: PlayedRound | undefined): boolean {
  return !!played && (played.moves.length >= MOVES_PER_ROUND || played.stuck);
}

/** SZ-7, SZ-8: over once the time and its grace have passed, or everybody has nothing more to do. */
export function roundOver(match: SumazoMatch, now: number): boolean {
  const round = match.round;
  if (!round) return true;
  if (now > round.endsAt + GRACE_MS) return true;
  return match.players.every((p) => hasKey(round.played, p.memberId) && isDone(round.played[p.memberId]));
}

/** What a phone sent, as a list of moves. Only its shape is checked here; whether each one was possible is replay's job. */
function cleanMoves(raw: unknown): Move[] {
  const cell = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < CELLS;
  if (!Array.isArray(raw) || raw.length > MOVES_PER_ROUND) throw new SumazoError("INVALID_MOVE", "not a list of moves");
  return raw.map((move) => {
    if (!Array.isArray(move) || move.length !== 2 || !cell(move[0]) || !cell(move[1])) throw new SumazoError("INVALID_MOVE", "not a move");
    return [move[0] as number, move[1] as number];
  });
}

/**
 * SZ-8: a phone sends every move it has made in the round, not only the new
 * ones, so a lost or repeated request changes nothing. The list kept is only
 * ever extended: moves already counted cannot be taken back or replaced.
 */
export function playMoves(match: SumazoMatch, actor: Actor, input: { round: unknown; moves: unknown }, now: number): SumazoMatch {
  requirePlaying(match);
  if (!match.players.some((p) => p.memberId === actor.memberId)) throw new SumazoError("NOT_A_PLAYER");
  const round = match.round!;
  // Moves of a round that is already closed, or that arrive after the time: the result stands.
  if (input.round !== round.number) return match;
  const moves = cleanMoves(input.moves);
  if (now < round.startsAt - EARLY_MS) throw new SumazoError("ROUND_NOT_STARTED");
  if (now > round.endsAt + GRACE_MS) return match;
  const kept = hasKey(round.played, actor.memberId) ? round.played[actor.memberId].moves : [];
  for (let i = 0; i < Math.min(kept.length, moves.length); i++) {
    if (kept[i][0] !== moves[i][0] || kept[i][1] !== moves[i][1]) throw new SumazoError("MOVES_OUT_OF_SYNC");
  }
  if (moves.length <= kept.length) return match;
  const { score, stuck } = replay(round, moves);
  const m = clone(match);
  m.round!.played[actor.memberId] = { moves, score, stuck };
  return m;
}

/** On the copy `m`: the round's points go to each player. */
function closeRound(m: SumazoMatch): void {
  const round = m.round!;
  for (const player of m.players) {
    player.scores.push(hasKey(round.played, player.memberId) ? round.played[player.memberId].score : 0);
  }
}

export const totalOf = (scores: readonly number[]): number => scores.reduce((sum, s) => sum + s, 0);

/** SZ-11, SZ-12, on the copy `m`: the winners; the board and the moves are dropped. */
function finish(m: SumazoMatch, reason: EndReason, now: number): void {
  const most = Math.max(...m.players.map((p) => totalOf(p.scores)));
  m.status = "FINISHED";
  m.endReason = reason;
  m.winnerIds = m.players.filter((p) => totalOf(p.scores) === most).map((p) => p.memberId);
  m.round = null;
  m.finishedAt = now;
}

/** SZ-10: whoever runs the room moves on from a round's result: the next round, or the end after the last one. */
export function nextRound(match: SumazoMatch, actor: Actor, round: unknown, now: number, deps: Deps = defaultDeps()): SumazoMatch {
  requireHost(actor);
  requirePlaying(match);
  if (round !== match.round!.number || !roundOver(match, now)) return match;
  const m = clone(match);
  closeRound(m);
  if (match.round!.number >= ROUNDS) finish(m, "COMPLETED", now);
  else m.round = openRound(match.round!.number + 1, now, deps);
  return m;
}

/** SZ-10: the group may stop after any round's result. */
export function endNow(match: SumazoMatch, actor: Actor, round: unknown, now: number): SumazoMatch {
  requireHost(actor);
  if (match.status === "FINISHED") return match;
  requirePlaying(match);
  if (round !== match.round!.number || !roundOver(match, now)) return match;
  const m = clone(match);
  closeRound(m);
  finish(m, match.round!.number >= ROUNDS ? "COMPLETED" : "ENDED_EARLY", now);
  return m;
}

export function cancelSumazoMatch(match: SumazoMatch, actor: Actor, now: number): SumazoMatch {
  requireHost(actor);
  if (match.status === "CANCELLED") return match;
  requirePlaying(match);
  const m = clone(match);
  m.status = "CANCELLED";
  m.round = null;
  m.finishedAt = now;
  return m;
}
