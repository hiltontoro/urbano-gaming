import { cleanDrawing } from "./drawing";
import { drawQuestions, isChoice, rightChoice } from "./questions";
import { award, nextRound, pick, playerOf, present, shuffle } from "./core";
import { afterChallenge } from "./decrees";
import {
  CHALLENGE_ENTRY_MAX_LENGTH,
  CHALLENGE_MATCH_POINTS,
  CHALLENGE_MATH_QUESTIONS,
  CHALLENGE_PICK_SECONDS,
  CHALLENGE_PODIUM_POINTS,
  CHALLENGE_QUIZ_QUESTION_SECONDS,
  CHALLENGE_READY_SECONDS,
  CHALLENGE_SIDE_POINTS,
  CHALLENGE_TAP_SECONDS,
  CHALLENGE_TAP_TARGET_MS,
  CHALLENGE_TRUE_FALSE_QUESTIONS,
  CHALLENGE_VOTE_SECONDS,
  CHALLENGE_CAPTION_SECONDS,
  CHALLENGE_DRAW_SECONDS,
  CHALLENGE_PAINT_SECONDS,
  CHALLENGE_SELFIE_SECONDS,
  SELFIE_GAME_SPACING,
  CHALLENGE_MIN_TOOK_PART,
  SELFIE_MINIMUM,
  CHALLENGE_WRITE_SECONDS,
  IMPOSTOR_MIN_PLAYERS,
  LONELY_NUMBER_MAX,
  LONELY_NUMBER_POINTS,
  RISKY_LOSS_POINTS,
  RISKY_WIN_POINTS,
  ROULETTE_LATENCY_WINDOW_MS,
  SAFE_POINTS,
} from "./rules";
import { Level33Error } from "./types";
import type {
  Challenge,
  ChallengeDef,
  ChallengeFormat,
  Color,
  EntryInput,
  ChallengePrompt,
  ChallengeResult,
  Deps,
  Game,
  PickChallenge,
  QuizChallenge,
  QuizQuestion,
  TimedTapChallenge,
  WriteVoteChallenge,
} from "./types";

/**
 * URBANO Level 33 — round challenges («pruebas de ronda»)
 * (Product/Level_33_Experience.md section 11, Level_33_Pruebas_de_Ronda.md).
 *
 * After every round one challenge is drawn from a closed catalog and
 * everybody plays it at once. This file holds the four mechanics of the V1
 * starter set; each is its own code, written for this game (RC-7).
 *
 * Every function mutates the Game it is given; the public transitions in
 * `game.ts` clone first. As with events, whatever is hidden lives under
 * the challenge's `secret` key and the challenge is dropped when it closes.
 */

const SECOND = 1000;
const QUIZ_MS = CHALLENGE_QUIZ_QUESTION_SECONDS * SECOND;

// ---------------------------------------------------------------------------
// Scoring (RC-3)
// ---------------------------------------------------------------------------

function values(deps: Deps): { podium: readonly [number, number, number]; match: number } {
  return deps.challengePoints ?? { podium: CHALLENGE_PODIUM_POINTS, match: CHALLENGE_MATCH_POINTS };
}

/** Groups ids by score, best first; scores compare element by element, higher is better. */
function rank(scored: { id: string; score: number[] }[]): string[][] {
  const compare = (x: number[], y: number[]) => {
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return y[i] - x[i];
    return 0;
  };
  const sorted = [...scored].sort((x, y) => compare(x.score, y.score));
  const groups: string[][] = [];
  sorted.forEach((item, i) => {
    if (i > 0 && compare(sorted[i - 1].score, item.score) === 0) groups[groups.length - 1].push(item.id);
    else groups.push([item.id]);
  });
  return groups;
}

/**
 * RC-3: 1st, 2nd and 3rd. A tie shares the points of the place it occupies
 * and the next place is skipped. When 3 or fewer people took part only 1st
 * and 2nd score. `groups` holds only those who can place (somebody with no
 * vote or no right answer took part but does not).
 */
export function podiumPoints(groups: string[][], podium: readonly [number, number, number], tookPart: number): Record<string, number> {
  const places = tookPart <= 3 ? 2 : 3;
  const points: Record<string, number> = {};
  let place = 0;
  for (const group of groups) {
    if (place >= places) break;
    for (const id of group) points[id] = podium[place];
    place += group.length;
  }
  return points;
}

// ---------------------------------------------------------------------------
// Sides: the colours of the round
// ---------------------------------------------------------------------------

/** How the colours of the participants split them, and what that makes the round. */
export function sidesOf(game: Game, participants: string[]): { format: ChallengeFormat; sides: Record<Color, string[]> | null } {
  const sides: Record<Color, string[]> = {
    BLUE: participants.filter((id) => game.colors[id] === "BLUE"),
    RED: participants.filter((id) => game.colors[id] === "RED"),
  };
  const small = Math.min(sides.BLUE.length, sides.RED.length);
  if (small === 0) return { format: "ALL", sides: null };
  if (small === 1) return { format: "ONE_VS_ALL", sides };
  if (small === 2 && participants.length >= IMPOSTOR_MIN_PLAYERS) return { format: "IMPOSTOR", sides };
  return { format: "TEAMS", sides };
}

/** How well each player who took part did; compared element by element, higher is better. */
function performance(challenge: Challenge, result: Outcome): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  if (challenge.mechanic === "WRITE_VOTE") for (const e of result.entries ?? []) { if (!e.hidden) out[e.playerId] = [e.votes]; }
  else if (challenge.mechanic === "TIMED_TAP") for (const [id, ms] of Object.entries(result.offBy ?? {})) out[id] = [-ms];
  else if (challenge.mechanic === "QUIZ") for (const [id, q] of Object.entries(result.quiz ?? {})) out[id] = [q.correct, -q.ms];
  else for (const id of Object.keys(result.picks ?? {})) out[id] = [result.points[id] ?? 0];
  return out;
}

/**
 * With sides, nobody scores on their own: the side with the better average
 * wins, so a bigger side has no advantage, and each of its members who took
 * part gets the side points. An exact draw gives nothing.
 *
 * Founder, 2026-12-19: a side that is missing people loses by default, so that
 * those who did take part on the other side are not there for nothing. When
 * both sides are missing people, the one missing more loses; with as many
 * missing on each side, the averages decide as usual.
 */
function bySides(challenge: Challenge, result: Outcome, deps: Deps): Outcome {
  if (!challenge.sides || result.skipped) return { ...result, format: challenge.format };
  const did = performance(challenge, result);
  const playing = (color: Color) => challenge.sides![color].filter((id) => did[id] !== undefined);
  const average = (ids: string[]) => did[ids[0]].map((_, i) => ids.reduce((sum, id) => sum + did[id][i], 0) / ids.length);
  const blue = playing("BLUE");
  const red = playing("RED");
  let winner: Color | null = null;
  let forfeit = false;
  const missing = (color: Color) => challenge.sides![color].length - playing(color).length;
  if (blue.length === 0 || red.length === 0) winner = blue.length > 0 ? "BLUE" : red.length > 0 ? "RED" : null;
  else if (missing("BLUE") !== missing("RED")) {
    winner = missing("BLUE") < missing("RED") ? "BLUE" : "RED";
    forfeit = true;
  } else {
    const a = average(blue);
    const b = average(red);
    for (let i = 0; i < a.length && winner === null; i += 1) if (Math.abs(a[i] - b[i]) > 1e-9) winner = a[i] > b[i] ? "BLUE" : "RED";
  }
  const points: Record<string, number> = {};
  for (const id of winner ? playing(winner) : []) points[id] = deps.challengePoints?.podium[0] ?? CHALLENGE_SIDE_POINTS; // the simulation's what-if moves both
  return { ...result, points, format: challenge.format, sides: challenge.sides, winner, ...(forfeit ? { forfeit } : {}) };
}

// ---------------------------------------------------------------------------
// Choosing and opening (RC-2)
// ---------------------------------------------------------------------------

/**
 * RC-2: only challenges whose minimum of active players is met; none that
 * has been played until all have, then any but the last three; never two of
 * a category in a row; round 1 only from the easy ones.
 */
function chooseChallenge(game: Game, active: number, deps: Deps): ChallengeDef | null {
  let pool = deps.content.challenges.filter((def) => def.minPlayers <= active);
  if (pool.length === 0) return null;
  const asked = pool.find((def) => def.id === game.openingChallenges[game.round - 1]);
  if (asked && !game.usedChallenges.includes(asked.id)) return asked;
  if (game.round === 1) {
    const easy = pool.filter((def) => def.easy);
    if (easy.length > 0) pool = easy;
  }
  // founder, 2026-12-14: selfies came out too often; at most one selfie game in any SELFIE_GAME_SPACING challenges
  const justPlayed = game.usedChallenges.slice(-(SELFIE_GAME_SPACING - 1));
  if (deps.content.challenges.some((def) => justPlayed.includes(def.id) && asksSelfies(def.input ?? "TEXT"))) {
    const without = pool.filter((def) => !asksSelfies(def.input ?? "TEXT"));
    if (without.length > 0) pool = without;
  }
  let fresh = pool.filter((def) => !game.usedChallenges.includes(def.id));
  if (fresh.length === 0) {
    const recent = game.usedChallenges.slice(-3);
    game.usedChallenges = recent;
    fresh = pool.filter((def) => !recent.includes(def.id));
    if (fresh.length === 0) fresh = pool;
  }
  const lastId = game.usedChallenges[game.usedChallenges.length - 1];
  const lastCategory = deps.content.challenges.find((def) => def.id === lastId)?.category;
  const other = fresh.filter((def) => def.category !== lastCategory);
  return pick(other.length > 0 ? other : fresh, deps.rng);
}

function drawPrompts(game: Game, def: ChallengeDef, count: number, deps: Deps): ChallengePrompt[] {
  const drawn: ChallengePrompt[] = [];
  for (let i = 0; i < count && def.prompts.length > 0; i += 1) {
    const used = game.usedPrompts[def.id] ?? [];
    const allowed = def.prompts.filter((p) => !p.adult || game.adultMode);
    let unused = allowed.filter((p) => !used.includes(p.id) && !drawn.some((d) => d.id === p.id));
    if (unused.length === 0) {
      game.usedPrompts[def.id] = [];
      unused = allowed.filter((p) => !drawn.some((d) => d.id === p.id));
      if (unused.length === 0) break;
    }
    const prompt = pick(unused, deps.rng);
    game.usedPrompts[def.id] = [...(game.usedPrompts[def.id] ?? []), prompt.id];
    drawn.push(prompt);
  }
  return drawn;
}

function skipped(round: number): ChallengeResult {
  return { round, id: null, mechanic: null, promptId: null, skipped: true, points: {} };
}

/** A time in the future that never arrives: a clock that has not started. */
const NOT_STARTED = Number.MAX_SAFE_INTEGER;

const WRITE_SECONDS: Record<EntryInput, number> = {
  TEXT: CHALLENGE_WRITE_SECONDS,
  DRAWING: CHALLENGE_DRAW_SECONDS,
  PAINT: CHALLENGE_PAINT_SECONDS,
  CAPTION: CHALLENGE_CAPTION_SECONDS,
  POSE: CHALLENGE_VOTE_SECONDS, // never written: a pose goes from the selfies to the vote
};

const asksSelfies = (input: EntryInput) => input === "PAINT" || input === "CAPTION" || input === "POSE";

/** Sets the clocks of a challenge running. */
export function beginChallengeClock(challenge: Challenge, now: number): void {
  const ready = now + CHALLENGE_READY_SECONDS * SECOND;
  switch (challenge.mechanic) {
    case "WRITE_VOTE":
      challenge.deadline = now + (challenge.step === "SELFIE" ? CHALLENGE_SELFIE_SECONDS : WRITE_SECONDS[challenge.input]) * SECOND;
      return;
    case "TIMED_TAP":
      // each player starts their own clock: nothing to get ready for
      challenge.openedAt = now;
      challenge.deadline = now + CHALLENGE_TAP_SECONDS * SECOND;
      return;
    case "QUIZ":
      challenge.openedAt = ready;
      challenge.deadline = ready + QUIZ_MS;
      return;
    default:
      challenge.deadline = now + CHALLENGE_PICK_SECONDS * SECOND;
  }
}

/** RC-1: opens the challenge of the round that just ended, or goes on when none can be played. */
export function openChallenge(game: Game, now: number, deps: Deps): void {
  drawChallenge(game, now, deps);
  if (game.challenge && game.turnTimer) beginChallengeClock(game.challenge, now);
}

function drawChallenge(game: Game, now: number, deps: Deps): void {
  if (!game.roundChallenges) {
    nextRound(game, now);
    return;
  }
  const participants = game.players.filter((p) => !p.automatic).map((p) => p.id);
  const def = chooseChallenge(game, participants.length, deps);
  if (!def) {
    game.lastChallenge = skipped(game.round);
    afterChallenge(game, now, deps);
    return;
  }
  game.usedChallenges.push(def.id);
  let split = sidesOf(game, participants);
  // founder, 2026-12-14: where everyone makes something and everyone votes (selfie, drawing, words),
  // sides of different sizes make no sense; each player then scores alone
  if (def.mechanic === "WRITE_VOTE" && split.sides && split.sides.BLUE.length !== split.sides.RED.length) split = { format: "ALL", sides: null };
  const base = { round: game.round, id: def.id, category: def.category, participants, ...split };
  switch (def.mechanic) {
    case "WRITE_VOTE":
      game.challenge = {
        ...base,
        mechanic: "WRITE_VOTE",
        input: def.input ?? "TEXT",
        promptId: drawPrompts(game, def, 1, deps)[0]?.id ?? null,
        deadline: null,
        step: asksSelfies(def.input ?? "TEXT") ? "SELFIE" : "WRITE",
        selfies: [],
        subjects: {},
        submitted: [],
        entries: [],
        voted: [],
        secret: { texts: {}, authors: {}, votes: {} },
      };
      return;
    case "MATCH_PICK":
    case "LONELY_NUMBER":
    case "SAFE_RISKY": {
      const prompt = drawPrompts(game, def, 1, deps)[0];
      const overPlayers = def.mechanic === "MATCH_PICK" && def.pick === "PLAYERS";
      const options =
        def.mechanic === "LONELY_NUMBER" ? LONELY_NUMBER_MAX : def.mechanic === "SAFE_RISKY" ? 2 : overPlayers ? game.order.length : prompt?.options ?? 2;
      game.challenge = {
        ...base,
        mechanic: def.mechanic,
        promptId: prompt?.id ?? null,
        deadline: null,
        options,
        optionPlayers: overPlayers ? [...game.order] : null,
        picked: [],
        secret: { picks: {} },
      };
      return;
    }
    case "TIMED_TAP":
      game.challenge = {
        ...base,
        mechanic: "TIMED_TAP",
        promptId: drawPrompts(game, def, 1, deps)[0]?.id ?? null,
        deadline: null,
        openedAt: NOT_STARTED,
        targetMs: CHALLENGE_TAP_TARGET_MS,
        started: [],
        tapped: [],
        secret: { starts: {}, taps: {} },
      };
      return;
    case "QUIZ": {
      const questions: QuizQuestion[] = [];
      const keys: (number | boolean)[] = [];
      if (def.quiz === "TRUE_FALSE") {
        for (const prompt of drawPrompts(game, def, CHALLENGE_TRUE_FALSE_QUESTIONS, deps)) {
          questions.push({ kind: "TRUE_FALSE", promptId: prompt.id });
          keys.push(prompt.answer === true);
        }
      } else {
        for (const question of drawQuestions(game, CHALLENGE_MATH_QUESTIONS, deps)) {
          questions.push({ kind: "CHOICE", ...question });
          keys.push(rightChoice(question));
        }
      }
      game.challenge = {
        ...base,
        mechanic: "QUIZ",
        promptId: null,
        deadline: null,
        questions,
        index: 0,
        openedAt: NOT_STARTED,
        answered: Object.fromEntries(participants.map((id) => [id, 0])),
        secret: { keys, answers: Object.fromEntries(participants.map((id) => [id, []])) },
      };
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Closing
// ---------------------------------------------------------------------------

function minimumOf(challenge: Challenge, deps: Deps): number {
  return Math.min(deps.content.challenges.find((def) => def.id === challenge.id)?.minPlayers ?? CHALLENGE_MIN_TOOK_PART, CHALLENGE_MIN_TOOK_PART);
}

type Outcome = Omit<ChallengeResult, "round" | "id" | "mechanic" | "promptId">;

/** RC-9: gives the points through the ledger, publishes the result and starts the next round. */
function close(
  game: Game,
  challenge: Challenge,
  individual: Outcome,
  now: number,
  deps: Deps
): void {
  const result = bySides(challenge, individual, deps);
  const at = { round: challenge.round, seq: game.turnSeq };
  const applied: Record<string, number> = {};
  for (const [id, points] of Object.entries(result.points)) {
    applied[id] = award(game, at, playerOf(game, id), "CHALLENGE", points, null);
  }
  game.lastChallenge = {
    round: challenge.round,
    id: challenge.id,
    mechanic: challenge.mechanic,
    promptId: challenge.promptId,
    ...result,
    points: applied,
  };
  // SC-3: whoever scored most in it won the challenge
  const top = Math.max(0, ...Object.values(applied));
  if (top > 0) for (const [id, points] of Object.entries(applied)) if (points === top) playerOf(game, id).stats.challengesWon += 1;
  game.challenge = null;
  afterChallenge(game, now, deps);
}

// ---------------------------------------------------------------------------
// Write and vote (catalog M1; RC-5)
// ---------------------------------------------------------------------------

/** RC-5: plain text, one line, at most 140 characters. */
export function cleanEntry(text: unknown): string {
  if (typeof text !== "string") return "";
  const oneLine = text
    .normalize("NFC")
    .replace(new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202f\\u2060-\\u206f\\ufeff]", "g"), " ")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(oneLine).slice(0, CHALLENGE_ENTRY_MAX_LENGTH).join("").trim();
}

/** Deals the entries, anonymous and in a drawn order, and opens the vote. */
function openVote(challenge: WriteVoteChallenge, authors: string[], now: number): void {
  challenge.entries = authors.map((author, i) => {
    const subjectId = challenge.input === "POSE" ? author : challenge.subjects[author];
    return { entryId: i + 1, text: challenge.secret.texts[author] ?? "", hidden: false, ...(subjectId ? { subjectId } : {}) };
  });
  authors.forEach((author, i) => {
    challenge.secret.authors[String(i + 1)] = author;
  });
  challenge.step = "VOTE";
  challenge.deadline = now + CHALLENGE_VOTE_SECONDS * SECOND;
}

function closeWriting(game: Game, challenge: WriteVoteChallenge, now: number, deps: Deps): void {
  const authors = shuffle(challenge.submitted, deps.rng);
  if (authors.length < minimumOf(challenge, deps)) {
    close(game, challenge, { skipped: true, points: {} }, now, deps); // RC-6
    return;
  }
  openVote(challenge, authors, now);
}

/**
 * The selfies are in. A pose goes straight to the vote; otherwise each
 * player gets somebody else's selfie to work on. Those who handed none in
 * still play, on one of the others'.
 */
function closeSelfies(game: Game, challenge: WriteVoteChallenge, now: number, deps: Deps): void {
  if (challenge.selfies.length < SELFIE_MINIMUM) {
    close(game, challenge, { skipped: true, points: {} }, now, deps); // RC-6
    return;
  }
  const ring = shuffle(challenge.selfies, deps.rng);
  if (challenge.input === "POSE") {
    openVote(challenge, ring, now);
    return;
  }
  for (const id of challenge.participants) {
    const at = ring.indexOf(id);
    challenge.subjects[id] = at >= 0 ? ring[(at + 1) % ring.length] : pick(ring, deps.rng);
  }
  challenge.step = "WRITE";
  challenge.deadline = now + WRITE_SECONDS[challenge.input] * SECOND;
}

function selfieGame(challenge: Challenge, playerId: string): WriteVoteChallenge {
  if (challenge.mechanic !== "WRITE_VOTE" || !asksSelfies(challenge.input)) throw new Level33Error("WRONG_PHASE", "this challenge takes no selfie");
  if (!challenge.participants.includes(playerId)) throw new Level33Error("NOT_ALLOWED", "this player is not in the challenge");
  return challenge;
}

/** A player hands in a selfie; sending it again replaces the picture while the step lasts. */
export function applySelfie(game: Game, challenge: Challenge, playerId: string, now: number, deps: Deps): void {
  const selfie = selfieGame(challenge, playerId);
  if (selfie.step !== "SELFIE") throw new Level33Error("WRONG_PHASE", "the selfies are already in");
  present(playerOf(game, playerId));
  if (!selfie.selfies.includes(playerId)) selfie.selfies.push(playerId);
  if (selfie.selfies.length === selfie.participants.length) closeSelfies(game, selfie, now, deps);
}

/**
 * Whoever is in a selfie may take it back at any moment: what was made with
 * it no longer counts, and whoever was still working on it gets another.
 */
export function applySelfieRemove(game: Game, challenge: Challenge, playerId: string, now: number, deps: Deps): void {
  const selfie = selfieGame(challenge, playerId);
  if (!selfie.selfies.includes(playerId)) return;
  selfie.selfies = selfie.selfies.filter((id) => id !== playerId);
  if (selfie.step === "VOTE") {
    for (const entry of selfie.entries) if (entry.subjectId === playerId) applyEntryHide(selfie, entry.entryId);
    return;
  }
  if (selfie.step !== "WRITE") return;
  for (const [author, subject] of Object.entries(selfie.subjects)) {
    if (subject !== playerId) continue;
    delete selfie.secret.texts[author];
    selfie.submitted = selfie.submitted.filter((id) => id !== author);
    const others = selfie.selfies.filter((id) => id !== author);
    if (others.length > 0) selfie.subjects[author] = pick(others, deps.rng);
    else delete selfie.subjects[author];
  }
  if (selfie.selfies.length === 0) close(game, selfie, { skipped: true, points: {} }, now, deps);
}

function closeVoting(game: Game, challenge: WriteVoteChallenge, now: number, deps: Deps): void {
  const votes = Object.values(challenge.secret.votes);
  const entries = challenge.entries.map((entry) => ({
    playerId: challenge.secret.authors[String(entry.entryId)],
    text: entry.text,
    votes: votes.filter((v) => v === entry.entryId).length, // a hidden entry has none: hiding it returned them
    hidden: entry.hidden,
    ...(entry.subjectId ? { subjectId: entry.subjectId } : {}),
  }));
  const voted = entries.filter((entry) => entry.votes > 0);
  const tookPart = entries.filter((entry) => !entry.hidden).length;
  const points = podiumPoints(rank(voted.map((entry) => ({ id: entry.playerId, score: [entry.votes] }))), values(deps).podium, tookPart);
  close(game, challenge, { skipped: false, points, entries }, now, deps);
}

export function applyEntry(game: Game, challenge: Challenge, playerId: string, text: unknown, now: number, deps: Deps): void {
  if (challenge.mechanic !== "WRITE_VOTE") throw new Level33Error("WRONG_PHASE", "this challenge takes no text");
  if (!challenge.participants.includes(playerId)) throw new Level33Error("NOT_ALLOWED", "this player is not in the challenge");
  if (challenge.step !== "WRITE" || challenge.submitted.includes(playerId)) return; // the first entry counts
  if (challenge.input === "PAINT" || challenge.input === "CAPTION") {
    if (!challenge.subjects[playerId]) throw new Level33Error("NOT_ALLOWED", "there is no selfie left for this player");
  }
  const drawing = challenge.input === "DRAWING" || challenge.input === "PAINT";
  const clean = drawing ? cleanDrawing(text) : cleanEntry(text);
  if (clean.length === 0) throw new Level33Error("BAD_INPUT", drawing ? "draw something" : "write something");
  present(playerOf(game, playerId));
  challenge.secret.texts[playerId] = clean;
  challenge.submitted.push(playerId);
  if (challenge.submitted.length === challenge.participants.length) closeWriting(game, challenge, now, deps);
}

export function applyEntryVote(game: Game, challenge: Challenge, playerId: string, entryId: unknown, now: number, deps: Deps): void {
  if (challenge.mechanic !== "WRITE_VOTE" || challenge.step !== "VOTE") throw new Level33Error("WRONG_PHASE", "there is no vote now");
  if (!challenge.participants.includes(playerId)) throw new Level33Error("NOT_ALLOWED", "this player is not in the challenge");
  if (challenge.voted.includes(playerId)) return; // one vote each
  const entry = challenge.entries.find((e) => e.entryId === entryId);
  if (!entry || entry.hidden) throw new Level33Error("BAD_INPUT", "that entry cannot be voted");
  if (challenge.secret.authors[String(entry.entryId)] === playerId) {
    throw new Level33Error("NOT_ALLOWED", "nobody votes for their own entry");
  }
  present(playerOf(game, playerId));
  challenge.secret.votes[playerId] = entry.entryId;
  challenge.voted.push(playerId);
  if (challenge.voted.length === challenge.participants.length) closeVoting(game, challenge, now, deps);
}

/** RC-5: the host hides an entry; it no longer counts, and whoever voted for it may vote again. */
export function applyEntryHide(challenge: Challenge, entryId: unknown): void {
  if (challenge.mechanic !== "WRITE_VOTE" || challenge.step !== "VOTE") throw new Level33Error("WRONG_PHASE", "there is nothing to hide now");
  const entry = challenge.entries.find((e) => e.entryId === entryId);
  if (!entry) throw new Level33Error("BAD_INPUT", "no such entry");
  if (entry.hidden) return;
  entry.hidden = true;
  entry.text = "";
  for (const [voter, voted] of Object.entries(challenge.secret.votes)) {
    if (voted === entry.entryId) {
      delete challenge.secret.votes[voter];
      challenge.voted = challenge.voted.filter((id) => id !== voter);
    }
  }
}

// ---------------------------------------------------------------------------
// Secret pick (catalog M2): Majority, Most Likely, the Lonely Number, Safe or Risky
// ---------------------------------------------------------------------------

function closePick(game: Game, challenge: PickChallenge, now: number, deps: Deps): void {
  const picks = { ...challenge.secret.picks };
  const ids = Object.keys(picks);
  if (ids.length < minimumOf(challenge, deps)) {
    close(game, challenge, { skipped: true, points: {} }, now, deps); // RC-6
    return;
  }
  const count = (value: number) => ids.filter((id) => picks[id] === value).length;
  const points: Record<string, number> = {};
  if (challenge.mechanic === "MATCH_PICK") {
    const top = Math.max(...ids.map((id) => count(picks[id])));
    for (const id of ids) if (count(picks[id]) === top) points[id] = values(deps).match; // tied answers all win
  } else if (challenge.mechanic === "LONELY_NUMBER") {
    const lonely = ids.filter((id) => count(picks[id]) === 1).sort((x, y) => picks[x] - picks[y])[0];
    if (lonely !== undefined) points[lonely] = LONELY_NUMBER_POINTS;
  } else {
    const risky = ids.filter((id) => picks[id] === 1);
    const pays = risky.length <= Math.floor(ids.length / 3);
    for (const id of ids) points[id] = picks[id] === 1 ? (pays ? RISKY_WIN_POINTS : RISKY_LOSS_POINTS) : SAFE_POINTS;
  }
  close(game, challenge, { skipped: false, points, picks }, now, deps);
}

export function applyPick(game: Game, challenge: Challenge, playerId: string, value: unknown, now: number, deps: Deps): void {
  if (challenge.mechanic !== "MATCH_PICK" && challenge.mechanic !== "LONELY_NUMBER" && challenge.mechanic !== "SAFE_RISKY") {
    throw new Level33Error("WRONG_PHASE", "this challenge takes no pick");
  }
  if (!challenge.participants.includes(playerId)) throw new Level33Error("NOT_ALLOWED", "this player is not in the challenge");
  if (challenge.picked.includes(playerId)) return; // the first pick counts
  const low = challenge.mechanic === "LONELY_NUMBER" ? 1 : 0;
  const high = challenge.mechanic === "LONELY_NUMBER" ? challenge.options : challenge.options - 1;
  if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
    throw new Level33Error("BAD_INPUT", "that is not one of the options");
  }
  present(playerOf(game, playerId));
  challenge.secret.picks[playerId] = value;
  challenge.picked.push(playerId);
  if (challenge.picked.length === challenge.participants.length) closePick(game, challenge, now, deps);
}

// ---------------------------------------------------------------------------
// Timed tap (catalog M3): Stop the Clock
// ---------------------------------------------------------------------------

function closeTap(game: Game, challenge: TimedTapChallenge, now: number, deps: Deps): void {
  const offBy: Record<string, number> = {};
  for (const [id, ms] of Object.entries(challenge.secret.taps)) offBy[id] = Math.abs(ms - challenge.targetMs);
  const ids = Object.keys(offBy);
  if (ids.length < minimumOf(challenge, deps)) {
    close(game, challenge, { skipped: true, points: {} }, now, deps); // RC-6
    return;
  }
  const points = podiumPoints(rank(ids.map((id) => ({ id, score: [-offBy[id]] }))), values(deps).podium, ids.length);
  close(game, challenge, { skipped: false, points, offBy }, now, deps);
}

function tapperOf(challenge: Challenge, playerId: string): TimedTapChallenge {
  if (challenge.mechanic !== "TIMED_TAP") throw new Level33Error("WRONG_PHASE", "this challenge takes no tap");
  if (!challenge.participants.includes(playerId)) throw new Level33Error("NOT_ALLOWED", "this player is not in the challenge");
  return challenge;
}

/** Each player starts their own clock, when they are ready. */
export function applyTapStart(game: Game, challenge: Challenge, playerId: string, now: number): void {
  const clock = tapperOf(challenge, playerId);
  if (clock.started.includes(playerId)) return; // the first start counts
  present(playerOf(game, playerId));
  clock.secret.starts[playerId] = now;
  clock.started.push(playerId);
}

/**
 * One stop each. The phone measures its own time between the two taps; the
 * server accepts it only within the latency window of what it saw pass.
 */
export function applyTap(game: Game, challenge: Challenge, playerId: string, elapsedMs: unknown, now: number, deps: Deps): void {
  const clock = tapperOf(challenge, playerId);
  if (clock.tapped.includes(playerId)) return; // the first stop counts
  if (!clock.started.includes(playerId)) throw new Level33Error("WRONG_PHASE", "start your clock first");
  present(playerOf(game, playerId));
  const seen = now - clock.secret.starts[playerId];
  const claimed = typeof elapsedMs === "number" && Number.isFinite(elapsedMs) ? elapsedMs : seen;
  clock.secret.taps[playerId] = Math.max(0, Math.min(seen + ROULETTE_LATENCY_WINDOW_MS, Math.max(seen - ROULETTE_LATENCY_WINDOW_MS, claimed)));
  clock.tapped.push(playerId);
  if (clock.tapped.length === clock.participants.length) closeTap(game, clock, now, deps);
}

// ---------------------------------------------------------------------------
// Quiz (catalog M4): Lightning Math, True or False
// ---------------------------------------------------------------------------

function closeQuiz(game: Game, challenge: QuizChallenge, now: number, deps: Deps): void {
  const quiz: Record<string, { correct: number; ms: number }> = {};
  for (const [id, answers] of Object.entries(challenge.secret.answers)) {
    if (answers.every((answer) => answer.value === null)) continue; // RC-4: did not take part
    quiz[id] = {
      correct: answers.filter((answer, i) => answer.value !== null && answer.value === challenge.secret.keys[i]).length,
      ms: answers.reduce((sum, answer) => sum + answer.ms, 0),
    };
  }
  const ids = Object.keys(quiz);
  if (ids.length < minimumOf(challenge, deps)) {
    close(game, challenge, { skipped: true, points: {} }, now, deps); // RC-6
    return;
  }
  const scoring = ids.filter((id) => quiz[id].correct > 0);
  const points = podiumPoints(rank(scoring.map((id) => ({ id, score: [quiz[id].correct, -quiz[id].ms] }))), values(deps).podium, ids.length);
  close(game, challenge, { skipped: false, points, quiz }, now, deps);
}

function nextQuizQuestion(game: Game, challenge: QuizChallenge, now: number, deps: Deps): void {
  challenge.index += 1;
  if (challenge.index >= challenge.questions.length) {
    closeQuiz(game, challenge, now, deps);
    return;
  }
  challenge.openedAt = now;
  challenge.deadline = now + QUIZ_MS;
}

export function applyQuizAnswer(
  game: Game,
  challenge: Challenge,
  playerId: string,
  questionIndex: number,
  value: unknown,
  now: number,
  deps: Deps
): void {
  if (challenge.mechanic !== "QUIZ") throw new Level33Error("WRONG_PHASE", "this challenge has no questions");
  if (!challenge.participants.includes(playerId)) throw new Level33Error("NOT_ALLOWED", "this player is not in the challenge");
  if (questionIndex < challenge.index) return; // replay of an earlier question
  if (questionIndex !== challenge.index) throw new Level33Error("WRONG_PHASE", "that question is not open");
  if (now < challenge.openedAt) throw new Level33Error("WRONG_PHASE", "the question is not open yet");
  const answers = challenge.secret.answers[playerId];
  if (answers.length > challenge.index) return; // the first answer counts
  const question = challenge.questions[challenge.index];
  const valid = question.kind === "CHOICE" ? isChoice(value) : typeof value === "boolean";
  if (!valid) throw new Level33Error("BAD_INPUT", question.kind === "CHOICE" ? "choose one of the four options" : "answer true or false");
  present(playerOf(game, playerId));
  answers.push({ value: value as number | boolean, ms: Math.min(QUIZ_MS, Math.max(0, now - challenge.openedAt)) });
  challenge.answered[playerId] = answers.length;
  if (Object.values(challenge.secret.answers).every((list) => list.length > challenge.index)) nextQuizQuestion(game, challenge, now, deps);
}

// ---------------------------------------------------------------------------
// Waits that ran out
// ---------------------------------------------------------------------------

/** RC-1: nobody waits for a slow phone. Applies what is due when the current wait runs out. */
export function expireChallenge(game: Game, challenge: Challenge, now: number, deps: Deps): void {
  switch (challenge.mechanic) {
    case "WRITE_VOTE":
      if (challenge.step === "SELFIE") closeSelfies(game, challenge, now, deps);
      else if (challenge.step === "WRITE") closeWriting(game, challenge, now, deps);
      else closeVoting(game, challenge, now, deps);
      return;
    case "MATCH_PICK":
    case "LONELY_NUMBER":
    case "SAFE_RISKY":
      closePick(game, challenge, now, deps);
      return;
    case "TIMED_TAP":
      closeTap(game, challenge, now, deps);
      return;
    case "QUIZ":
      for (const [id, answers] of Object.entries(challenge.secret.answers)) {
        if (answers.length <= challenge.index) {
          answers.push({ value: null, ms: QUIZ_MS });
          challenge.answered[id] = answers.length;
        }
      }
      nextQuizQuestion(game, challenge, now, deps);
      return;
  }
}
