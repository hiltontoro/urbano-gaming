import { randomInt } from "crypto";

import { slipKey } from "../papelitos/text";
import { hasUnsafeCharacters, visibleText } from "../party/safeText";
import {
  hasKey,
  MAX_PLAYERS,
  MAX_STATEMENT_LENGTH,
  MIN_PLAYERS,
  MIN_WRITERS,
  PuraPajaError,
  STATEMENT_COUNT,
  type Actor,
  type Deps,
  type EndReason,
  type PuraPajaMatch,
  type Submission,
} from "./types";

/**
 * URBANO Pura Paja rules engine (Product/Pura_Paja_Minigame.md).
 *
 * Every transition takes the current match and returns a new one; the input
 * is never mutated. Randomness is injected. A repeated tap or a retried
 * request returns the state unchanged instead of acting twice: commands that
 * move the match name the turn they were aimed at.
 */

export function defaultDeps(): Deps {
  return { rng: () => randomInt(0, 2 ** 32) / 2 ** 32 };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function shuffle<T>(items: readonly T[], deps: Deps): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(deps.rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** PP-5: one statement as it will be stored and shown. */
function cleanStatement(raw: unknown): string {
  if (typeof raw !== "string") throw new PuraPajaError("INVALID_STATEMENT", "not text");
  const text = visibleText(raw);
  if (text.length === 0) throw new PuraPajaError("INVALID_STATEMENT", "empty");
  if (Array.from(text).length > MAX_STATEMENT_LENGTH) throw new PuraPajaError("INVALID_STATEMENT", "too long");
  if (hasUnsafeCharacters(text)) throw new PuraPajaError("INVALID_STATEMENT", "control characters");
  return text;
}

/** PP-1, PP-2: deals a new match; everybody starts by writing (PP-3). */
export function createPuraPajaMatch(input: {
  id: string;
  roomId: string;
  players: ReadonlyArray<{ memberId: string; displayName: string }>;
  now: number;
}): PuraPajaMatch {
  const ids = new Set(input.players.map((p) => p.memberId));
  if (ids.size !== input.players.length) throw new PuraPajaError("INVALID_PLAYERS", "someone is listed twice");
  if (input.players.length < MIN_PLAYERS || input.players.length > MAX_PLAYERS) {
    throw new PuraPajaError("INVALID_PLAYERS", `${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
  }
  return {
    id: input.id,
    roomId: input.roomId,
    status: "PLAYING",
    phase: "WRITE",
    players: input.players.map((p) => ({ memberId: p.memberId, displayName: p.displayName, points: 0, fooled: 0, spotted: 0 })),
    submissions: {},
    order: [],
    open: null,
    last: null,
    winnerIds: [],
    endReason: null,
    createdAt: input.now,
    finishedAt: null,
  };
}

function requireHost(actor: Actor): void {
  if (!actor.isHost) throw new PuraPajaError("NOT_HOST");
}

function requirePlaying(match: PuraPajaMatch): void {
  if (match.status !== "PLAYING") throw new PuraPajaError("MATCH_CLOSED");
}

function requirePlayer(match: PuraPajaMatch, memberId: string): void {
  if (!match.players.some((p) => p.memberId === memberId)) throw new PuraPajaError("NOT_A_PLAYER");
}

/** PP-3 to PP-6: a player's two truths and one lie; they may be changed until the turns start. */
export function writeStatements(
  match: PuraPajaMatch,
  actor: Actor,
  input: { truth1: unknown; truth2: unknown; lie: unknown }
): PuraPajaMatch {
  requirePlaying(match);
  requirePlayer(match, actor.memberId);
  if (match.phase !== "WRITE") throw new PuraPajaError("WRITING_CLOSED");
  const written: Submission = {
    truth1: cleanStatement(input.truth1),
    truth2: cleanStatement(input.truth2),
    lie: cleanStatement(input.lie),
  };
  // Two of the same would make the vote meaningless (and capitals or accents do not make them different).
  if (new Set([written.truth1, written.truth2, written.lie].map(slipKey)).size !== STATEMENT_COUNT) {
    throw new PuraPajaError("REPEATED_STATEMENT");
  }
  const m = clone(match);
  m.submissions[actor.memberId] = written;
  return m;
}

/** PP-7, PP-8, on the copy `m`: puts the next writer's three on the table. */
function openTurn(m: PuraPajaMatch, seq: number, deps: Deps): void {
  const authorId = m.order[seq - 1];
  const { truth1, truth2, lie } = m.submissions[authorId];
  const mixed = shuffle(
    [
      { text: truth1, lie: false },
      { text: truth2, lie: false },
      { text: lie, lie: true },
    ],
    deps
  );
  m.phase = "VOTE";
  m.last = null;
  m.open = { seq, authorId, statements: mixed.map((s) => s.text), lieIndex: mixed.findIndex((s) => s.lie), votes: {} };
}

/** PP-6: whoever runs the room starts the turns. Someone who has not written gets no turn, but still plays. */
export function startTurns(match: PuraPajaMatch, actor: Actor, deps: Deps = defaultDeps()): PuraPajaMatch {
  requireHost(actor);
  requirePlaying(match);
  if (match.phase !== "WRITE") return match;
  const writers = match.players.map((p) => p.memberId).filter((id) => hasKey(match.submissions, id));
  if (writers.length < MIN_WRITERS) throw new PuraPajaError("NOT_ENOUGH_WRITERS");
  const m = clone(match);
  m.order = shuffle(writers, deps);
  openTurn(m, 1, deps);
  return m;
}

/** PP-9: everybody but the author votes in secret, and may change it until the voting is closed. */
export function castVote(match: PuraPajaMatch, actor: Actor, input: { seq: unknown; choice: unknown }): PuraPajaMatch {
  requirePlaying(match);
  // A tap that belongs to a turn that is already closed.
  if (match.phase !== "VOTE" || !match.open || input.seq !== match.open.seq) return match;
  requirePlayer(match, actor.memberId);
  if (actor.memberId === match.open.authorId) throw new PuraPajaError("OWN_TURN");
  const choice = input.choice;
  if (typeof choice !== "number" || !Number.isInteger(choice) || choice < 0 || choice >= STATEMENT_COUNT) {
    throw new PuraPajaError("INVALID_VOTE");
  }
  if (hasKey(match.open.votes, actor.memberId) && match.open.votes[actor.memberId] === choice) return match;
  const m = clone(match);
  m.open!.votes[actor.memberId] = choice;
  return m;
}

/** PP-10, PP-11, PP-13: whoever runs the room closes the voting, and the points are given. */
export function closeVoting(match: PuraPajaMatch, actor: Actor, seq: unknown): PuraPajaMatch {
  requireHost(actor);
  requirePlaying(match);
  if (match.phase !== "VOTE" || !match.open || seq !== match.open.seq) return match;
  const m = clone(match);
  const open = m.open!;
  const author = m.players.find((p) => p.memberId === open.authorId)!;
  const spottedIds: string[] = [];
  const fooledIds: string[] = [];
  for (const player of m.players) {
    // Someone who did not vote gives and gets nothing.
    if (player.memberId === open.authorId || !hasKey(open.votes, player.memberId)) continue;
    if (open.votes[player.memberId] === open.lieIndex) {
      spottedIds.push(player.memberId);
      player.points += 1;
      player.spotted += 1;
    } else {
      fooledIds.push(player.memberId);
      author.points += 1;
      author.fooled += 1;
    }
  }
  m.last = { seq: open.seq, authorId: open.authorId, statements: open.statements, lieIndex: open.lieIndex, spottedIds, fooledIds };
  m.open = null;
  m.phase = "REVEAL";
  return m;
}

/** PP-15, on the copy `m`: the winners, and everything anybody wrote is erased (PP-17). */
function finish(m: PuraPajaMatch, reason: EndReason, now: number): void {
  const most = Math.max(...m.players.map((p) => p.points));
  m.status = "FINISHED";
  m.phase = "REVEAL";
  m.endReason = reason;
  m.winnerIds = m.players.filter((p) => p.points === most).map((p) => p.memberId);
  m.submissions = {};
  m.open = null;
  m.last = null;
  m.finishedAt = now;
}

/** On the copy `m`: the turn after `seq`, or the end when nobody is left (PP-14). */
function advance(m: PuraPajaMatch, seq: number, now: number, deps: Deps): void {
  if (seq >= m.order.length) finish(m, "COMPLETED", now);
  else openTurn(m, seq + 1, deps);
}

/** PP-11: on to the next person, or to the result after the last one. */
export function nextTurn(match: PuraPajaMatch, actor: Actor, seq: unknown, now: number, deps: Deps = defaultDeps()): PuraPajaMatch {
  requireHost(actor);
  requirePlaying(match);
  if (match.phase !== "REVEAL" || !match.last || seq !== match.last.seq) return match;
  const m = clone(match);
  advance(m, match.last.seq, now, deps);
  return m;
}

/** PP-12: the person whose turn it is is not there. Nobody gets points for it. */
export function skipTurn(match: PuraPajaMatch, actor: Actor, seq: unknown, now: number, deps: Deps = defaultDeps()): PuraPajaMatch {
  requireHost(actor);
  requirePlaying(match);
  if (match.phase !== "VOTE" || !match.open || seq !== match.open.seq) return match;
  const m = clone(match);
  advance(m, match.open.seq, now, deps);
  return m;
}

/** PP-14: with a big group, the match may be ended after any reveal. */
export function endNow(match: PuraPajaMatch, actor: Actor, seq: unknown, now: number): PuraPajaMatch {
  requireHost(actor);
  if (match.status === "FINISHED") return match;
  requirePlaying(match);
  if (match.phase !== "REVEAL" || !match.last || seq !== match.last.seq) return match;
  const m = clone(match);
  finish(m, match.last.seq >= match.order.length ? "COMPLETED" : "ENDED_EARLY", now);
  return m;
}

export function cancelPuraPajaMatch(match: PuraPajaMatch, actor: Actor, now: number): PuraPajaMatch {
  requireHost(actor);
  if (match.status === "CANCELLED") return match;
  requirePlaying(match);
  const m = clone(match);
  m.status = "CANCELLED";
  m.submissions = {};
  m.open = null;
  m.last = null;
  m.finishedAt = now;
  return m;
}
