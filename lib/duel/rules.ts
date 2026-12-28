/**
 * The duel's rules, pure: no clock, no randomness and no storage of its own.
 * Time, ids and chance come in as arguments, and every transition returns a
 * new room and leaves the one it was given untouched.
 *
 * The in-memory repository runs on these. Postgres runs the same rules in the
 * functions of the duel_rooms_without_host migration, because a command there
 * has to be one locked transaction. Both are held to one contract suite
 * (__tests__/helpers/duelRoomRepositoryContract.ts): change them together.
 */

import { hasBlockedWord } from "../gaming/nameRules";
import { MATH_CATEGORY_KEY, MIN_ACTIVE_QUESTIONS, MIX_CATEGORY_KEY } from "./categories";
import { drawFixtureChallenge, generateSuddenDeathChallenge } from "./mathRounds";
import {
  DuelError,
  type DuelAnswer,
  type DuelAnswerType,
  type DuelMatch,
  type DuelPlayer,
  type DuelRound,
  type DuelRoomData,
  type DuelRoomStatus,
  type DuelSide,
} from "./types";

export const DUEL_RULES = {
  /** After both confirm, before round 1 opens. */
  countdownMs: 3_000,
  roundMs: 15_000,
  /** An answer that arrives this late still counts. */
  graceMs: 1_000,
  /** Time to see the answer before the next round opens. */
  revealMs: 4_000,
  /** The questions per match the creator may choose, before sudden death. The first is the default. */
  questionCounts: [5, 10, 15, 20],
  idleRoomMs: 24 * 60 * 60 * 1000,
  maxNameLength: 40,
  /** A written answer must fit the 32-bit integer the database keeps it in. */
  maxAnswer: 2_147_483_647,
} as const;

export const DEFAULT_QUESTION_COUNT: number = DUEL_RULES.questionCounts[0];

/** Nothing but one of the offered numbers: not a string that looks like one, not a number in between. */
export function assertQuestionCount(value: unknown): asserts value is number {
  if (!(DUEL_RULES.questionCounts as readonly unknown[]).includes(value)) {
    throw new DuelError("INVALID_QUESTION_COUNT");
  }
}

export interface BankQuestion {
  id: string;
  category: string;
  prompt: string;
  options: string[];
  correctIndex: number;
  active: boolean;
  /** File name of its picture, if it has one. */
  image?: string | null;
}

/** What a room needs from the outside world to open a round. */
export interface RuleDeps {
  bank(): readonly BankQuestion[];
  newId(): string;
  /** In [0, 1). */
  random(): number;
}

/** An answer as stored: when it arrived decides when the round was resolved. */
export interface StoredAnswer extends DuelAnswer {
  answeredAt: number;
}
export interface StoredRound extends Omit<DuelRound, "answers"> {
  answers: StoredAnswer[];
}
export interface StoredMatch extends Omit<DuelMatch, "rounds"> {
  rounds: StoredRound[];
}

export interface RoomState {
  id: string;
  code: string;
  category: string;
  questionCount: number;
  status: DuelRoomStatus | "CLOSED";
  lastActivityAt: number;
  players: DuelPlayer[];
  /** Every match of the series, oldest first. */
  matches: StoredMatch[];
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
// A lone surrogate half cannot be stored as JSON text in Postgres.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export function hasUnsafeCharacters(text: string): boolean {
  return CONTROL_CHARACTERS.test(text) || LONE_SURROGATE.test(text);
}

/** 1 to 40 characters after trimming and collapsing whitespace. */
export function cleanPlayerName(raw: unknown): string {
  if (typeof raw !== "string") throw new DuelError("INVALID_NAME", "not text");
  const text = raw.replace(/\s+/g, " ").trim().normalize("NFC");
  if (text.length === 0) throw new DuelError("INVALID_NAME", "empty");
  if (Array.from(text).length > DUEL_RULES.maxNameLength) throw new DuelError("INVALID_NAME", "too long");
  if (hasUnsafeCharacters(text)) throw new DuelError("INVALID_NAME", "control characters");
  if (hasBlockedWord(text)) throw new DuelError("NAME_NOT_ALLOWED");
  return text;
}

/**
 * What "the same name" means: equal ignoring case. The database stores this
 * exact key, so the two implementations cannot disagree.
 */
export function playerNameKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

function inCategory(question: BankQuestion, category: string): boolean {
  return question.active && (category === MIX_CATEGORY_KEY || question.category === category);
}

export function isCategoryOffered(bank: readonly BankQuestion[], category: string): boolean {
  if (category === MATH_CATEGORY_KEY) return true; // generated: it needs nothing from the bank
  return bank.filter((q) => inCategory(q, category)).length >= MIN_ACTIVE_QUESTIONS;
}

/**
 * A question the room has not seen, chosen at random; once all have been seen,
 * the one used longest ago. `lastUsed` maps question id to when its latest
 * round opened.
 */
export function drawQuestion(
  bank: readonly BankQuestion[],
  category: string,
  lastUsed: ReadonlyMap<string, number>,
  random: () => number
): BankQuestion | null {
  const pool = bank.filter((q) => inCategory(q, category));
  if (pool.length === 0) return null;
  const unseen = pool.filter((q) => !lastUsed.has(q.id));
  if (unseen.length > 0) return unseen[Math.floor(random() * unseen.length)];
  return pool.reduce((oldest, q) => (lastUsed.get(q.id)! < lastUsed.get(oldest.id)! ? q : oldest));
}

/** Fisher-Yates, remembering where the correct option ends up. */
export function shuffleOptions(
  options: readonly string[],
  correctIndex: number,
  random: () => number
): { options: string[]; correctIndex: number } {
  const order = options.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { options: order.map((i) => options[i]), correctIndex: order.indexOf(correctIndex) };
}

function lastUsedByQuestion(state: RoomState): Map<string, number> {
  const lastUsed = new Map<string, number>();
  for (const match of state.matches) {
    for (const round of match.rounds) {
      if (round.questionId === null) continue;
      lastUsed.set(round.questionId, Math.max(round.opensAt, lastUsed.get(round.questionId) ?? 0));
    }
  }
  return lastUsed;
}

/** When each arithmetic operation of the room last opened a round, by its text. */
function lastUsedByOperation(state: RoomState): Map<string, number> {
  const lastUsed = new Map<string, number>();
  for (const match of state.matches) {
    for (const round of match.rounds) {
      if (round.answerType !== "NUMBER") continue;
      lastUsed.set(round.prompt, Math.max(round.opensAt, lastUsed.get(round.prompt) ?? 0));
    }
  }
  return lastUsed;
}

/** An arithmetic round: written answer, no options, no question of the bank. */
function openMathRound(state: RoomState, match: StoredMatch, number: number, opensAt: number, deps: RuleDeps): void {
  const phase = number <= state.questionCount ? "STANDARD" : "SUDDEN_DEATH";
  const challenge =
    phase === "STANDARD"
      ? drawFixtureChallenge(lastUsedByOperation(state), () => deps.random())
      : generateSuddenDeathChallenge(() => deps.random(), new Set(match.rounds.map((r) => r.prompt)));
  match.rounds.push({
    id: deps.newId(),
    number,
    phase,
    answerType: "NUMBER",
    questionId: null,
    prompt: challenge.prompt,
    options: null,
    image: null,
    correctAnswer: challenge.answer,
    opensAt,
    closesAt: opensAt + DUEL_RULES.roundMs,
    resolvedAt: null,
    answers: [],
  });
}

/** Appends the next round to `match` (a part of the draft `state`). False when nothing can be asked. */
function openRound(state: RoomState, match: StoredMatch, number: number, opensAt: number, deps: RuleDeps): boolean {
  if (match.category === MATH_CATEGORY_KEY) {
    openMathRound(state, match, number, opensAt, deps);
    return true;
  }
  const question = drawQuestion(deps.bank(), match.category, lastUsedByQuestion(state), () => deps.random());
  if (!question) return false;
  const shuffled = shuffleOptions(question.options, question.correctIndex, () => deps.random());
  const answerType: DuelAnswerType = "CHOICE";
  match.rounds.push({
    id: deps.newId(),
    number,
    phase: number <= state.questionCount ? "STANDARD" : "SUDDEN_DEATH",
    answerType,
    questionId: question.id,
    prompt: question.prompt,
    options: shuffled.options,
    image: question.image ?? null,
    correctAnswer: shuffled.correctIndex,
    opensAt,
    closesAt: opensAt + DUEL_RULES.roundMs,
    resolvedAt: null,
    answers: [],
  });
  return true;
}

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

function copy(state: RoomState): RoomState {
  return JSON.parse(JSON.stringify(state)) as RoomState;
}

export function createRoomState(input: {
  id: string;
  code: string;
  category: string;
  questionCount: number;
  displayName: string;
  now: number;
}): RoomState {
  assertQuestionCount(input.questionCount);
  return {
    id: input.id,
    code: input.code,
    category: input.category,
    questionCount: input.questionCount,
    status: "WAITING_OPPONENT",
    lastActivityAt: input.now,
    players: [newPlayer("HOME", input.displayName)],
    matches: [],
  };
}

function newPlayer(side: DuelSide, displayName: string): DuelPlayer {
  return { side, displayName, confirmed: false, rematchRequested: false, seriesWins: 0 };
}

/** A room that was erased, or that nobody has used for a day, takes no command and shows nothing. */
export function assertLive(state: RoomState, now: number): void {
  if (state.status === "CLOSED" || state.lastActivityAt < now - DUEL_RULES.idleRoomMs) {
    throw new DuelError("ROOM_CLOSED");
  }
}

function playerOf(state: RoomState, side: DuelSide): DuelPlayer {
  const player = state.players.find((p) => p.side === side);
  if (!player) throw new DuelError("PLAYER_NOT_FOUND");
  return player;
}

export function joinRoomState(state: RoomState, displayName: string, now: number): RoomState {
  assertLive(state, now);
  if (state.players.some((p) => p.side === "AWAY")) throw new DuelError("ROOM_FULL");
  if (state.players.some((p) => playerNameKey(p.displayName) === playerNameKey(displayName))) {
    throw new DuelError("NAME_TAKEN");
  }
  const next = copy(state);
  next.players.push(newPlayer("AWAY", displayName));
  next.status = "CONFIRMING";
  next.lastActivityAt = now;
  return next;
}

/** Resolves, in place, every round that is over by `now`, opening the next one. */
function advanceDraft(state: RoomState, now: number, deps: RuleDeps): void {
  for (;;) {
    const match = state.matches.find((m) => m.status === "PLAYING");
    if (!match) return;
    const round = match.rounds.find((r) => r.resolvedAt === null);
    if (!round) return;

    const home = round.answers.find((a) => a.side === "HOME");
    const away = round.answers.find((a) => a.side === "AWAY");
    let resolvedAt: number;
    if (home && away) {
      resolvedAt = Math.max(home.answeredAt, away.answeredAt);
    } else if (now > round.closesAt + DUEL_RULES.graceMs) {
      resolvedAt = round.closesAt + DUEL_RULES.graceMs;
    } else {
      return;
    }
    round.resolvedAt = resolvedAt;

    const homeRight = home?.correct === true;
    const awayRight = away?.correct === true;
    match.score.HOME += homeRight ? 1 : 0;
    match.score.AWAY += awayRight ? 1 : 0;

    // Neither player answered in two rounds in a row: no result.
    const previous = match.rounds.find((r) => r.number === round.number - 1);
    let voided = round.answers.length === 0 && previous !== undefined && previous.answers.length === 0;
    let winner: DuelSide | null = null;

    if (!voided) {
      const decidedAfterStandard =
        round.phase === "STANDARD" &&
        round.number >= state.questionCount &&
        match.score.HOME !== match.score.AWAY;
      const decidedInSuddenDeath = round.phase === "SUDDEN_DEATH" && homeRight !== awayRight;
      if (decidedAfterStandard || decidedInSuddenDeath) {
        winner = match.score.HOME > match.score.AWAY ? "HOME" : "AWAY";
      } else if (openRound(state, match, round.number + 1, resolvedAt + DUEL_RULES.revealMs, deps)) {
        continue;
      } else {
        voided = true;
      }
    }

    match.status = winner ? "FINISHED" : "VOIDED";
    match.winner = winner;
    for (const player of state.players) {
      if (player.side === winner) player.seriesWins += 1;
      player.rematchRequested = false;
    }
    state.status = "FINISHED";
  }
}

export function advanceRoom(state: RoomState, now: number, deps: RuleDeps): RoomState {
  const next = copy(state);
  advanceDraft(next, now, deps);
  return next;
}

function startMatchDraft(state: RoomState, now: number, deps: RuleDeps): void {
  const match: StoredMatch = {
    number: state.matches.length + 1,
    category: state.category,
    status: "PLAYING",
    score: { HOME: 0, AWAY: 0 },
    winner: null,
    rounds: [],
  };
  if (!openRound(state, match, 1, now + DUEL_RULES.countdownMs, deps)) {
    throw new DuelError("CATEGORY_UNAVAILABLE");
  }
  state.matches.push(match);
  state.status = "PLAYING";
  for (const player of state.players) player.rematchRequested = false;
}

export function confirmPlayer(state: RoomState, side: DuelSide, now: number, deps: RuleDeps): RoomState {
  assertLive(state, now);
  const next = advanceRoom(state, now, deps);
  const player = playerOf(next, side);
  if (player.confirmed) return next;
  if (next.status !== "CONFIRMING") throw new DuelError("NOT_READY");
  player.confirmed = true;
  next.lastActivityAt = now;
  if (next.players.filter((p) => p.confirmed).length === 2) startMatchDraft(next, now, deps);
  return next;
}

export function submitAnswer(
  state: RoomState,
  side: DuelSide,
  roundId: string,
  value: number,
  now: number,
  deps: RuleDeps
): RoomState {
  assertLive(state, now);
  const next = advanceRoom(state, now, deps);
  playerOf(next, side);
  const round = next.matches.flatMap((m) => m.rounds).find((r) => r.id === roundId);
  if (!round) throw new DuelError("ROUND_NOT_FOUND");
  if (round.answers.some((a) => a.side === side)) throw new DuelError("ALREADY_ANSWERED");
  if (round.resolvedAt !== null || now > round.closesAt + DUEL_RULES.graceMs) {
    throw new DuelError("ROUND_CLOSED");
  }
  if (now < round.opensAt) throw new DuelError("ROUND_NOT_OPEN");
  if (
    !Number.isInteger(value) ||
    value < -DUEL_RULES.maxAnswer - 1 ||
    value > DUEL_RULES.maxAnswer ||
    (round.answerType === "CHOICE" && (value < 0 || value >= round.options!.length))
  ) {
    throw new DuelError("INVALID_ANSWER");
  }

  round.answers.push({ side, value, correct: value === round.correctAnswer, answeredAt: now });
  round.answers.sort((a, b) => (a.side === b.side ? 0 : a.side === "HOME" ? -1 : 1));
  next.lastActivityAt = now;
  advanceDraft(next, now, deps);
  return next;
}

/**
 * Only HOME chooses a different category, and doing so withdraws a request AWAY
 * had already made: AWAY agrees again, to what AWAY can now see. AWAY's request
 * therefore names the category it agrees to (null means the one of the match
 * just played) and is refused when that is no longer the room's.
 */
export function requestRematch(
  state: RoomState,
  side: DuelSide,
  matchNumber: number,
  category: string | null,
  now: number,
  deps: RuleDeps
): RoomState {
  assertLive(state, now);
  const next = advanceRoom(state, now, deps);
  const player = playerOf(next, side);
  const latest = next.matches[next.matches.length - 1];
  if (!latest) throw new DuelError("NOT_READY");
  if (latest.number !== matchNumber) throw new DuelError("STALE_MATCH");
  if (latest.status === "PLAYING") throw new DuelError("MATCH_IN_PROGRESS");
  if (side === "HOME") {
    if (category !== null && category !== next.category) {
      if (!isCategoryOffered(deps.bank(), category)) throw new DuelError("CATEGORY_UNAVAILABLE");
      next.category = category;
      for (const other of next.players) {
        if (other.side === "AWAY") other.rematchRequested = false;
      }
    }
  } else if ((category ?? latest.category) !== next.category) {
    throw new DuelError("CATEGORY_CHANGED");
  }
  player.rematchRequested = true;
  next.lastActivityAt = now;
  if (next.players.filter((p) => p.rematchRequested).length === 2) startMatchDraft(next, now, deps);
  return next;
}

/** The round a player wants to report, only if they have already been shown it. */
export function reportableRound(state: RoomState, side: DuelSide, roundId: string, now: number): StoredRound {
  playerOf(state, side);
  const round = state.matches.flatMap((m) => m.rounds).find((r) => r.id === roundId);
  if (!round || now < round.opensAt) throw new DuelError("ROUND_NOT_FOUND");
  if (round.questionId === null) throw new DuelError("NOT_REPORTABLE");
  return round;
}

/** What a repository hands out: the room and its latest match, as a copy. */
export function roomData(state: RoomState): DuelRoomData {
  if (state.status === "CLOSED") throw new DuelError("ROOM_CLOSED");
  const latest = state.matches[state.matches.length - 1];
  const match: DuelMatch | null = latest
    ? {
        ...latest,
        score: { ...latest.score },
        rounds: latest.rounds.map((round) => ({
          ...round,
          options: round.options ? [...round.options] : null,
          answers: round.answers.map(({ side, value, correct }) => ({ side, value, correct })),
        })),
      }
    : null;
  return {
    id: state.id,
    code: state.code,
    category: state.category,
    questionCount: state.questionCount,
    status: state.status,
    players: state.players.map((player) => ({ ...player })),
    match,
  };
}
