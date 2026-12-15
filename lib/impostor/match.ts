import { randomInt } from "crypto";

import { WORD_BANK } from "./words";
import {
  CATEGORY_IDS,
  GUESS_OPTION_COUNT,
  ImpostorError,
  hasKey,
  MAX_PLAYERS,
  MIN_PLAYERS,
  type Actor,
  type CategoryId,
  type Deps,
  type ImpostorMatch,
  type ImpostorPlayer,
  type Vote,
} from "./types";

/**
 * URBANO Impostor rules engine (Product/Impostor_Minigame.md).
 *
 * Every transition takes the current match and returns a new one; the input
 * is never mutated. Time and randomness are injected. A repeated tap or a
 * retried request returns the state unchanged instead of acting twice.
 */

export function defaultDeps(): Deps {
  return { rng: () => randomInt(0, 2 ** 32) / 2 ** 32 };
}

/** IR-4: up to 20% of the players, and always at least one. */
export function maxImpostors(playerCount: number): number {
  return Math.max(1, Math.floor(playerCount / 5));
}

/** IR-5: one life for every five players, rounded up. */
export function groupLives(playerCount: number): number {
  return Math.ceil(playerCount / 5);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function shuffle<T>(items: readonly T[], deps: Deps): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(deps.rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const pick = <T>(items: readonly T[], deps: Deps): T => items[Math.floor(deps.rng() * items.length)];

export const alivePlayers = (match: ImpostorMatch): ImpostorPlayer[] => match.players.filter((p) => p.outAtVote === null);

export const impostorsLeft = (match: ImpostorMatch): number => alivePlayers(match).filter((p) => p.impostor).length;

function cleanCategories(raw: unknown): CategoryId[] {
  if (raw === undefined || raw === null) return [...CATEGORY_IDS];
  if (!Array.isArray(raw)) throw new ImpostorError("INVALID_CONFIG", "categories must be a list");
  const chosen = CATEGORY_IDS.filter((id) => raw.includes(id));
  if (chosen.length === 0 || raw.some((id) => !CATEGORY_IDS.includes(id as CategoryId))) {
    throw new ImpostorError("INVALID_CONFIG", "unknown or empty categories");
  }
  return chosen;
}

/** IR-2 to IR-8: deals a new match. */
export function createImpostorMatch(input: {
  id: string;
  roomId: string;
  players: ReadonlyArray<{ memberId: string; displayName: string }>;
  impostorCount?: unknown;
  categories?: unknown;
  /** The word of the room's previous match, not to be dealt again (IR-16). */
  avoidWordId?: string | null;
  now: number;
  deps?: Deps;
}): ImpostorMatch {
  const deps = input.deps ?? defaultDeps();
  const ids = new Set(input.players.map((p) => p.memberId));
  if (ids.size !== input.players.length) throw new ImpostorError("INVALID_PLAYERS", "someone is listed twice");
  if (input.players.length < MIN_PLAYERS || input.players.length > MAX_PLAYERS) {
    throw new ImpostorError("INVALID_PLAYERS", `${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
  }
  const impostorCount = input.impostorCount === undefined ? 1 : input.impostorCount;
  if (
    typeof impostorCount !== "number" ||
    !Number.isInteger(impostorCount) ||
    impostorCount < 1 ||
    impostorCount > maxImpostors(input.players.length)
  ) {
    throw new ImpostorError("INVALID_CONFIG", "too many or too few impostors");
  }
  const categoryIds = cleanCategories(input.categories);
  const categoryId = pick(categoryIds, deps);
  const words = WORD_BANK[categoryId];
  const word = pick(words.filter((w) => w.id !== input.avoidWordId), deps);
  const others = shuffle(words.filter((w) => w.id !== word.id), deps).slice(0, GUESS_OPTION_COUNT - 1);
  const impostorIds = new Set(shuffle([...ids], deps).slice(0, impostorCount));
  const lives = groupLives(input.players.length);

  return {
    id: input.id,
    roomId: input.roomId,
    status: "PLAYING",
    categoryId,
    wordId: word.id,
    guessOptionIds: shuffle([word, ...others], deps).map((w) => w.id),
    players: input.players.map((p) => ({
      memberId: p.memberId,
      displayName: p.displayName,
      impostor: impostorIds.has(p.memberId),
      outAtVote: null,
    })),
    livesTotal: lives,
    livesLeft: lives,
    round: 1,
    starterId: pick(input.players, deps).memberId,
    phase: "CLUES",
    vote: null,
    voteCount: 0,
    last: null,
    guesserId: null,
    guessedWordId: null,
    winner: null,
    endReason: null,
    impostorCount,
    categoryIds,
    createdAt: input.now,
    finishedAt: null,
  };
}

function requireHost(actor: Actor): void {
  if (!actor.isHost) throw new ImpostorError("NOT_HOST");
}

function requirePlaying(match: ImpostorMatch): void {
  if (match.status !== "PLAYING") throw new ImpostorError("MATCH_CLOSED");
}

function newVote(match: ImpostorMatch, candidateIds: string[], runoff: boolean): Vote {
  match.voteCount += 1;
  return { seq: match.voteCount, runoff, candidateIds, ballots: {} };
}

/** IR-9: whoever runs the room opens the vote for the round of words just said. */
export function openVote(match: ImpostorMatch, actor: Actor, round: unknown): ImpostorMatch {
  requireHost(actor);
  requirePlaying(match);
  // A second tap for a round whose vote is already open, or already over.
  if (typeof round !== "number" || round !== match.round || match.phase !== "CLUES") return match;
  const m = clone(match);
  m.phase = "VOTE";
  m.vote = newVote(m, alivePlayers(m).map((p) => p.memberId), false);
  return m;
}

function finish(m: ImpostorMatch, winner: "GROUP" | "IMPOSTORS", reason: ImpostorMatch["endReason"], now: number): void {
  m.status = "FINISHED";
  m.winner = winner;
  m.endReason = reason;
  m.vote = null;
  m.finishedAt = now;
}

/** Starts the next round of words with somebody else, when there is somebody else. */
function nextRound(m: ImpostorMatch, deps: Deps): void {
  const alive = alivePlayers(m).map((p) => p.memberId);
  const others = alive.filter((id) => id !== m.starterId);
  m.starterId = pick(others.length > 0 ? others : alive, deps);
  m.round += 1;
  m.phase = "CLUES";
  m.vote = null;
}

/** IR-10 to IR-14, on the copy `m`. */
function resolveVote(m: ImpostorMatch, now: number, deps: Deps): void {
  const vote = m.vote!;
  const tally = new Map<string, number>();
  for (const target of Object.values(vote.ballots)) tally.set(target, (tally.get(target) ?? 0) + 1);
  const most = Math.max(...tally.values());
  const topIds = vote.candidateIds.filter((id) => tally.get(id) === most);
  const result = { seq: vote.seq, ballots: { ...vote.ballots }, topIds };

  if (topIds.length > 1) {
    if (!vote.runoff) {
      m.last = { ...result, outId: null, wasImpostor: null, lifeLost: false, runoffNext: true };
      m.vote = newVote(m, topIds, true);
      return;
    }
    m.last = { ...result, outId: null, wasImpostor: null, lifeLost: true, runoffNext: false };
    m.livesLeft -= 1;
    if (m.livesLeft <= 0) return finish(m, "IMPOSTORS", "NO_LIVES", now);
    return nextRound(m, deps);
  }

  const out = m.players.find((p) => p.memberId === topIds[0])!;
  out.outAtVote = vote.seq;
  m.last = { ...result, outId: out.memberId, wasImpostor: out.impostor, lifeLost: !out.impostor, runoffNext: false };
  if (!out.impostor) {
    m.livesLeft -= 1;
    if (m.livesLeft <= 0) return finish(m, "IMPOSTORS", "NO_LIVES", now);
    return nextRound(m, deps);
  }
  if (impostorsLeft(m) > 0) return nextRound(m, deps);
  m.phase = "GUESS";
  m.vote = null;
  m.guesserId = out.memberId;
}

/** IR-9: one secret, final vote for somebody else. The last one to arrive resolves it. */
export function castVote(
  match: ImpostorMatch,
  actor: Actor,
  input: { voteSeq: unknown; targetId: unknown },
  now: number,
  deps: Deps = defaultDeps()
): ImpostorMatch {
  requirePlaying(match);
  const vote = match.vote;
  // A tap that belongs to a vote that is already over.
  if (match.phase !== "VOTE" || !vote || input.voteSeq !== vote.seq) return match;
  const voter = match.players.find((p) => p.memberId === actor.memberId);
  if (!voter) throw new ImpostorError("NOT_A_PLAYER");
  if (voter.outAtVote !== null) throw new ImpostorError("PLAYER_OUT");
  const targetId = input.targetId;
  if (typeof targetId !== "string" || !vote.candidateIds.includes(targetId) || targetId === actor.memberId) {
    throw new ImpostorError("INVALID_VOTE");
  }
  const earlier = hasKey(vote.ballots, actor.memberId) ? vote.ballots[actor.memberId] : null;
  if (earlier === targetId) return match;
  if (earlier !== null) throw new ImpostorError("ALREADY_VOTED");

  const m = clone(match);
  m.vote!.ballots[actor.memberId] = targetId;
  if (alivePlayers(m).every((p) => hasKey(m.vote!.ballots, p.memberId))) resolveVote(m, now, deps);
  return m;
}

/** IR-9: closes a vote somebody is not going to answer. */
export function closeVote(
  match: ImpostorMatch,
  actor: Actor,
  voteSeq: unknown,
  now: number,
  deps: Deps = defaultDeps()
): ImpostorMatch {
  requireHost(actor);
  requirePlaying(match);
  if (match.phase !== "VOTE" || !match.vote || voteSeq !== match.vote.seq) return match;
  if (Object.keys(match.vote.ballots).length === 0) throw new ImpostorError("NO_VOTES");
  const m = clone(match);
  resolveVote(m, now, deps);
  return m;
}

/** IR-13: the last impostor's one guess. */
export function guessWord(match: ImpostorMatch, actor: Actor, wordId: unknown, now: number): ImpostorMatch {
  // The same guess arriving again after it ended the match.
  if (match.status === "FINISHED" && match.guesserId === actor.memberId && match.guessedWordId === wordId) return match;
  requirePlaying(match);
  if (match.phase !== "GUESS") throw new ImpostorError("WRONG_PHASE");
  if (match.guesserId !== actor.memberId) throw new ImpostorError("NOT_YOUR_GUESS");
  if (typeof wordId !== "string" || !match.guessOptionIds.includes(wordId)) throw new ImpostorError("INVALID_GUESS");
  const m = clone(match);
  m.guessedWordId = wordId;
  if (wordId === m.wordId) finish(m, "IMPOSTORS", "GUESSED", now);
  else finish(m, "GROUP", "WRONG_GUESS", now);
  return m;
}

/** IR-13: the guess cannot be made (a dead phone, somebody who left). */
export function skipGuess(match: ImpostorMatch, actor: Actor, now: number): ImpostorMatch {
  requireHost(actor);
  if (match.status === "FINISHED" && match.endReason === "GUESS_SKIPPED") return match;
  requirePlaying(match);
  if (match.phase !== "GUESS") throw new ImpostorError("WRONG_PHASE");
  const m = clone(match);
  finish(m, "GROUP", "GUESS_SKIPPED", now);
  return m;
}

export function cancelImpostorMatch(match: ImpostorMatch, actor: Actor, now: number): ImpostorMatch {
  requireHost(actor);
  if (match.status === "CANCELLED") return match;
  requirePlaying(match);
  const m = clone(match);
  m.status = "CANCELLED";
  m.vote = null;
  m.last = null;
  m.finishedAt = now;
  return m;
}
