import { randomInt } from "crypto";

import { PHRASE_BANK } from "./phrases";
import {
  ANSWER_SECONDS,
  ConfesionesError,
  hasKey,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PENALTY_WORD,
  PHRASES_PER_MATCH,
  SPICE_LEVELS,
  type Actor,
  type Answer,
  type ConfesionesMatch,
  type ConfesionesPlayer,
  type Deps,
  type EndReason,
  type SpiceLevel,
} from "./types";

/**
 * URBANO Confesiones rules engine (Product/Confesiones_Minigame.md).
 *
 * Every transition takes the current match and returns a new one; the input
 * is never mutated. Time and randomness are injected. A repeated tap or a
 * retried request returns the state unchanged instead of acting twice.
 *
 * Time (CF-7): a phrase whose `closesAt` has passed is treated as revealed by
 * whatever reads or changes the match (`tick`), so the rules never depend on a
 * phone being there to say that time is up.
 */

export function defaultDeps(): Deps {
  return { rng: () => randomInt(0, 2 ** 32) / 2 ** 32 };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const pick = <T>(items: readonly T[], deps: Deps): T => items[Math.floor(deps.rng() * items.length)];

/** The players still in (CF-8). */
export const alivePlayers = (match: ConfesionesMatch): ConfesionesPlayer[] => match.players.filter((p) => p.outAtPhrase === null);

function cleanLevel(raw: unknown, fallback: SpiceLevel): SpiceLevel {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "number" || !SPICE_LEVELS.includes(raw as SpiceLevel)) {
    throw new ConfesionesError("INVALID_CONFIG", "the spice level is 1, 2 or 3");
  }
  return raw as SpiceLevel;
}

/** CF-4: deals the next phrase from the match's current level, none twice (CF-13 avoids the last match's too). */
function openPhrase(m: ConfesionesMatch, now: number, deps: Deps): void {
  const bank = PHRASE_BANK[m.level];
  const fresh = bank.filter((p) => !m.usedPhraseIds.includes(p.id));
  const preferred = fresh.filter((p) => !m.previousPhraseIds.includes(p.id));
  const phrase = pick(preferred.length > 0 ? preferred : fresh, deps);
  m.usedPhraseIds.push(phrase.id);
  m.phase = "ANSWER";
  m.open = {
    seq: m.usedPhraseIds.length,
    phraseId: phrase.id,
    level: m.level,
    closesAt: now + ANSWER_SECONDS * 1000,
    answers: {},
  };
}

/** CF-2 to CF-4: deals a new match and its first phrase. */
export function createConfesionesMatch(input: {
  id: string;
  roomId: string;
  players: ReadonlyArray<{ memberId: string; displayName: string }>;
  level?: unknown;
  /** The phrases of the room's previous match, not to be dealt again while others are left (CF-13). */
  avoidPhraseIds?: readonly string[] | null;
  now: number;
  deps?: Deps;
}): ConfesionesMatch {
  const deps = input.deps ?? defaultDeps();
  const ids = new Set(input.players.map((p) => p.memberId));
  if (ids.size !== input.players.length) throw new ConfesionesError("INVALID_PLAYERS", "someone is listed twice");
  if (input.players.length < MIN_PLAYERS || input.players.length > MAX_PLAYERS) {
    throw new ConfesionesError("INVALID_PLAYERS", `${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
  }
  const level = cleanLevel(input.level, 1);
  const m: ConfesionesMatch = {
    id: input.id,
    roomId: input.roomId,
    status: "PLAYING",
    phase: "ANSWER",
    players: input.players.map((p) => ({ memberId: p.memberId, displayName: p.displayName, letters: 0, outAtPhrase: null })),
    level,
    open: null,
    last: null,
    usedPhraseIds: [],
    previousPhraseIds: [...(input.avoidPhraseIds ?? [])],
    confessed: [],
    winnerIds: [],
    endReason: null,
    startLevel: level,
    createdAt: input.now,
    finishedAt: null,
  };
  openPhrase(m, input.now, deps);
  return m;
}

function requireHost(actor: Actor): void {
  if (!actor.isHost) throw new ConfesionesError("NOT_HOST");
}

function requirePlaying(match: ConfesionesMatch): void {
  if (match.status !== "PLAYING") throw new ConfesionesError("MATCH_CLOSED");
}

/** CF-10: whoever has the fewest letters; if that is everybody, the screen says only «¡Empate!». */
function finish(m: ConfesionesMatch, reason: EndReason, now: number): void {
  const fewest = Math.min(...m.players.map((p) => p.letters));
  m.status = "FINISHED";
  m.phase = "REVEAL";
  m.endReason = reason;
  m.winnerIds = m.players.filter((p) => p.letters === fewest).map((p) => p.memberId);
  m.finishedAt = now;
}

/** CF-6 to CF-9, on the copy `m`: who got a letter for the open phrase, who is out, whether the match is over. */
function resolveOpen(m: ConfesionesMatch, now: number): void {
  const open = m.open!;
  const yesIds: string[] = [];
  const lateIds: string[] = [];
  const outIds: string[] = [];
  for (const player of alivePlayers(m)) {
    const given = hasKey(open.answers, player.memberId) ? open.answers[player.memberId] : null;
    if (given === "NO") continue;
    (given === "YES" ? yesIds : lateIds).push(player.memberId);
    player.letters += 1;
    if (player.letters >= PENALTY_WORD.length) {
      player.outAtPhrase = open.seq;
      outIds.push(player.memberId);
    }
  }
  m.confessed.push({ phraseId: open.phraseId, count: yesIds.length });
  m.last = { seq: open.seq, phraseId: open.phraseId, level: open.level, yesIds, lateIds, outIds };
  m.open = null;
  if (open.seq >= PHRASES_PER_MATCH) return finish(m, "COMPLETED", now);
  const left = alivePlayers(m).length;
  if (left <= 1) return finish(m, left === 1 ? "ONE_LEFT" : "NONE_LEFT", now);
  m.phase = "REVEAL";
}

/** The match as of `now`: a phrase whose time ran out is revealed (CF-7). Returns the same object when nothing is due. */
export function tick(match: ConfesionesMatch, now: number): ConfesionesMatch {
  if (match.status !== "PLAYING" || match.phase !== "ANSWER" || !match.open || now < match.open.closesAt) return match;
  const m = clone(match);
  resolveOpen(m, now);
  return m;
}

/** CF-5: one secret, final answer for the phrase on the table. The last one to arrive reveals it. */
export function submitAnswer(
  match: ConfesionesMatch,
  actor: Actor,
  input: { seq: unknown; answer: unknown },
  now: number
): ConfesionesMatch {
  requirePlaying(match);
  const ticked = tick(match, now);
  // A tap that belongs to a phrase that is already over.
  if (ticked.status !== "PLAYING" || ticked.phase !== "ANSWER" || !ticked.open || input.seq !== ticked.open.seq) return ticked;
  const player = ticked.players.find((p) => p.memberId === actor.memberId);
  if (!player) throw new ConfesionesError("NOT_A_PLAYER");
  if (player.outAtPhrase !== null) throw new ConfesionesError("PLAYER_OUT");
  if (input.answer !== "YES" && input.answer !== "NO") throw new ConfesionesError("INVALID_ANSWER");
  const answer: Answer = input.answer;
  const earlier = hasKey(ticked.open.answers, actor.memberId) ? ticked.open.answers[actor.memberId] : null;
  if (earlier === answer) return ticked;
  if (earlier !== null) throw new ConfesionesError("ALREADY_ANSWERED");

  const m = clone(ticked);
  m.open!.answers[actor.memberId] = answer;
  if (alivePlayers(m).every((p) => hasKey(m.open!.answers, p.memberId))) resolveOpen(m, now);
  return m;
}

/** CF-7: anybody's phone says time is up. Nothing happens unless the server's own clock agrees. */
export function timeUp(match: ConfesionesMatch, now: number): ConfesionesMatch {
  return tick(match, now);
}

/** CF-7: whoever runs the room reveals before the time is up; whoever has not answered counts as «sí». */
export function revealNow(match: ConfesionesMatch, actor: Actor, seq: unknown, now: number): ConfesionesMatch {
  requireHost(actor);
  requirePlaying(match);
  const ticked = tick(match, now);
  if (ticked.status !== "PLAYING" || ticked.phase !== "ANSWER" || !ticked.open || seq !== ticked.open.seq) return ticked;
  const m = clone(ticked);
  resolveOpen(m, now);
  return m;
}

/** CF-4: the next phrase, from the level chosen now (it may differ from the last one). */
export function nextPhrase(
  match: ConfesionesMatch,
  actor: Actor,
  input: { seq: unknown; level?: unknown },
  now: number,
  deps: Deps = defaultDeps()
): ConfesionesMatch {
  requireHost(actor);
  requirePlaying(match);
  const ticked = tick(match, now);
  // A second tap for a phrase that already moved on, or one still being answered.
  if (ticked.status !== "PLAYING" || ticked.phase !== "REVEAL" || !ticked.last || input.seq !== ticked.last.seq) return ticked;
  const level = cleanLevel(input.level, ticked.level);
  const m = clone(ticked);
  m.level = level;
  openPhrase(m, now, deps);
  return m;
}

export function cancelConfesionesMatch(match: ConfesionesMatch, actor: Actor, now: number): ConfesionesMatch {
  requireHost(actor);
  if (match.status === "CANCELLED") return match;
  requirePlaying(match);
  const m = clone(match);
  m.status = "CANCELLED";
  m.open = null;
  m.last = null;
  m.finishedAt = now;
  return m;
}
