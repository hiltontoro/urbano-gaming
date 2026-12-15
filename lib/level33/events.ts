import { normalizeAngle, sectorAt, wheelFor } from "./content";
import { drawMath, drawQuestions, isChoice, rightChoice } from "./questions";
import { award, countMiss, pick, playerOf, present } from "./core";
import { endTurn } from "./flow";
import {
  CHOICE_SECONDS,
  CHALLENGE_TAP_TARGET_MS,
  DUEL_CHOOSE_SECONDS,
  DUEL_CHUG_SECONDS,
  DUEL_CLOCK_SECONDS,
  DUEL_PICK_SECONDS,
  DUEL_COUNTDOWN_SECONDS,
  DUEL_LOSS_POINTS,
  DUEL_STEAL_POINTS,
  DUEL_BETWEEN_SECONDS,
  DUEL_QUESTIONS,
  DUEL_QUESTION_SECONDS,
  DUEL_READY_SECONDS,
  DUEL_WIN_POINTS,
  ROULETTE_LATENCY_WINDOW_MS,
  ROULETTE_MAX_SPEED,
  ROULETTE_MIN_SPEED,
  ROULETTE_SECONDS,
  SHOT_TAKE_POINTS,
  TRUTH_OR_DARE_CHOOSE_SECONDS,
  TRUTH_OR_DARE_FAILED_POINTS,
  TRUTH_OR_DARE_FULFILLED_POINTS,
  TRUTH_OR_DARE_PERFORM_SECONDS,
  TRUTH_OR_DARE_VOTE_SECONDS,
} from "./rules";
import { Level33Error } from "./types";
import type {
  CardKind,
  ChoiceCard,
  Color,
  ChoiceEvent,
  Deps,
  DuelChoice,
  DuelEvent,
  Game,
  PlayerState,
  RouletteEvent,
  ShotEvent,
  Space,
  TruthOrDareCard,
  TruthOrDareEvent,
  Turn,
  TurnEvent,
} from "./types";

/**
 * URBANO Level 33 — the events an interactive space opens
 * (Product/Level_33_Experience.md sections 8, 9, 10 and SP-5).
 *
 * A turn that lands on Truth or Dare, Duel, Roulette or Choice stays open
 * until its event closes. Every function here mutates the Game it is
 * given; the public transitions in `game.ts` clone first.
 *
 * Hidden material (votes, duel keys and answers) lives only under the
 * event's `secret` key, and the event object is dropped when it closes, so
 * a turn without an open event, and a finished game, hold no secrets.
 */

const SECOND = 1000;
const DUEL_QUESTION_MS = DUEL_QUESTION_SECONDS * SECOND;
/** A time that never arrives: a duel nobody has started. */
const NOT_STARTED = Number.MAX_SAFE_INTEGER;

function open(turn: Turn, event: TurnEvent, deadline: number | null): void {
  turn.phase = "EVENT";
  turn.event = event;
  turn.deadline = deadline;
}

/** A wait for the player in turn alone: timed only when the game has a turn timer. */
function own(game: Game, now: number, seconds: number): number | null {
  return game.turnTimer ? now + seconds * SECOND : null;
}

/** Does the open event wait for the player in turn, rather than for other people? */
export function eventWaitsForTurnPlayer(turn: Turn): boolean {
  const event = turn.event;
  if (!event) return false;
  if (event.kind === "TRUTH_OR_DARE") return event.step !== "VOTE";
  return event.kind === "ROULETTE" || event.kind === "CHOICE" || event.kind === "DUEL_CHOICE" || event.kind === "DUEL_PICK" || event.kind === "SHOT";
}

function truthOrDareOf(turn: Turn): TruthOrDareEvent {
  if (turn.phase !== "EVENT" || turn.event?.kind !== "TRUTH_OR_DARE") {
    throw new Level33Error("WRONG_PHASE", "there is no Truth or Dare now");
  }
  return turn.event;
}

function duelOf(turn: Turn): DuelEvent {
  if (turn.phase !== "EVENT" || turn.event?.kind !== "DUEL") {
    throw new Level33Error("WRONG_PHASE", "there is no Duel now");
  }
  return turn.event;
}

function rouletteOf(turn: Turn): RouletteEvent {
  if (turn.phase !== "EVENT" || turn.event?.kind !== "ROULETTE") {
    throw new Level33Error("WRONG_PHASE", "there is no Roulette now");
  }
  return turn.event;
}

function choiceOf(turn: Turn): ChoiceEvent {
  if (turn.phase !== "EVENT" || turn.event?.kind !== "CHOICE") {
    throw new Level33Error("WRONG_PHASE", "there is no Choice now");
  }
  return turn.event;
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

/**
 * Opens the event of the space the player landed on. Returns true when the
 * turn stays open, false when the space opens nothing (or nothing could be
 * opened) and the turn should end.
 */
export function beginEvent(game: Game, turn: Turn, player: PlayerState, space: Space, now: number, deps: Deps): boolean {
  switch (space.kind) {
    case "TRUTH_OR_DARE":
      open(
        turn,
        {
          kind: "TRUTH_OR_DARE",
          step: "CHOOSE",
          choice: null,
          cardId: null,
          adult: false,
          replaced: 0,
          substitute: false,
          voters: [],
          voted: [],
          secret: null,
        },
        own(game, now, TRUTH_OR_DARE_CHOOSE_SECONDS)
      );
      return true;
    case "DUEL":
      return beginDuel(game, turn, player, now, deps);
    case "ROULETTE":
      open(
        turn,
        {
          kind: "ROULETTE",
          wheel: space.wheel ?? "GOOD",
          openedAt: now,
          startAngle: deps.rng() * 360,
          speed: ROULETTE_MIN_SPEED + deps.rng() * (ROULETTE_MAX_SPEED - ROULETTE_MIN_SPEED),
        },
        own(game, now, ROULETTE_SECONDS)
      );
      return true;
    case "CHOICE":
      if (game.adultMode) {
        const candidates = game.players.filter((p) => p.id !== player.id && !p.automatic).map((p) => p.id);
        open(turn, { kind: "SHOT", candidates }, own(game, now, CHOICE_SECONDS));
        return true;
      }
      open(turn, { kind: "CHOICE", cardId: drawChoice(game, deps).id }, own(game, now, CHOICE_SECONDS));
      return true;
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Truth or Dare (section 9)
// ---------------------------------------------------------------------------

/**
 * TD-1: the next card of that kind, at random, without repeating in the
 * game until the deck is used up. AD-3: adult cards only in adult mode,
 * and never for a player who prefers not to drink.
 */
function drawCard(game: Game, player: PlayerState, kind: CardKind, deps: Deps): TruthOrDareCard | null {
  const adultAllowed = game.adultMode && player.private.noAlcohol !== true;
  const eligible = deps.content.truthOrDare.filter(
    (card) => card.kind === kind && (!card.adult || adultAllowed) && card.spice <= game.options.spice // CF-3
  );
  if (eligible.length === 0) return null;
  let unused = eligible.filter((card) => !game.usedCards[kind].includes(card.id));
  if (unused.length === 0) {
    const ids = new Set(eligible.map((card) => card.id));
    game.usedCards[kind] = game.usedCards[kind].filter((id) => !ids.has(id));
    unused = eligible;
  }
  // the chosen level of spice comes first; milder cards follow once those are used up
  const top = unused.filter((card) => card.spice === game.options.spice);
  const card = pick(top.length > 0 ? top : unused, deps.rng);
  game.usedCards[kind].push(card.id);
  return card;
}

function resolveTruthOrDare(
  game: Game,
  turn: Turn,
  player: PlayerState,
  event: TruthOrDareEvent,
  outcome: "FULFILLED" | "NOT_FULFILLED" | "PASSED" | "SKIPPED",
  votesFor: number,
  votesAgainst: number,
  now: number,
  deps: Deps
): void {
  const requested =
    outcome === "FULFILLED" ? TRUTH_OR_DARE_FULFILLED_POINTS : outcome === "SKIPPED" ? 0 : TRUTH_OR_DARE_FAILED_POINTS;
  const points = award(game, turn, player, "TRUTH_OR_DARE", requested, player.position);
  const stats = player.stats.truthOrDare;
  if (outcome === "FULFILLED") stats.fulfilled += 1;
  if (outcome === "NOT_FULFILLED") stats.notFulfilled += 1;
  if (outcome === "PASSED") stats.passed += 1;
  if (outcome === "SKIPPED") stats.skipped += 1;
  game.lastEvent = {
    kind: "TRUTH_OR_DARE",
    turnSeq: turn.seq,
    playerId: player.id,
    choice: event.choice,
    cardId: event.cardId,
    outcome,
    votesFor,
    votesAgainst,
    substitute: event.substitute,
    points,
  };
  endTurn(game, turn, now, deps);
}

/** TD-3: the majority of the votes cast decides; a tie, or nobody voting, counts as fulfilled. */
function closeVote(game: Game, turn: Turn, player: PlayerState, event: TruthOrDareEvent, now: number, deps: Deps): void {
  const votes = Object.values(event.secret?.votes ?? {});
  const votesFor = votes.filter((v) => v).length;
  const votesAgainst = votes.length - votesFor;
  resolveTruthOrDare(game, turn, player, event, votesFor >= votesAgainst ? "FULFILLED" : "NOT_FULFILLED", votesFor, votesAgainst, now, deps);
}

/** TD-1: the player in turn chooses Truth or Dare, and the card is drawn. */
export function applyTruthOrDareChoice(game: Game, turn: Turn, player: PlayerState, kind: unknown, now: number, deps: Deps): void {
  const event = truthOrDareOf(turn);
  if (event.step !== "CHOOSE") return; // replay of the choice
  if (kind !== "TRUTH" && kind !== "DARE") throw new Level33Error("BAD_INPUT", "choose TRUTH or DARE");
  present(player);
  const card = drawCard(game, player, kind, deps);
  if (!card) {
    resolveTruthOrDare(game, turn, player, event, "SKIPPED", 0, 0, now, deps);
    return;
  }
  if (kind === "TRUTH") player.stats.truthOrDare.truths += 1;
  else player.stats.truthOrDare.dares += 1;
  event.choice = kind;
  event.cardId = card.id;
  event.adult = card.adult;
  event.step = "PERFORM";
  turn.deadline = own(game, now, TRUTH_OR_DARE_PERFORM_SECONDS);
}

/**
 * TD-6: the host replaces the card for the group, without penalty.
 * `replaced` is the event's count of replacements, so a repeated tap
 * replaces once.
 */
export function applyCardReplacement(game: Game, turn: Turn, player: PlayerState, replaced: number, now: number, deps: Deps): void {
  const event = truthOrDareOf(turn);
  if (replaced < event.replaced) return; // replay
  if (event.step !== "PERFORM" || event.choice === null || replaced !== event.replaced) {
    throw new Level33Error("WRONG_PHASE", "there is no card to replace now");
  }
  const card = drawCard(game, player, event.choice, deps);
  if (!card) return;
  event.cardId = card.id;
  event.adult = card.adult;
  event.substitute = false;
  event.replaced += 1;
  turn.deadline = own(game, now, TRUTH_OR_DARE_PERFORM_SECONDS);
}

/** TD-2: Done opens the table's vote; Pass counts as not fulfilled. */
export function applyTruthOrDareFinish(
  game: Game,
  turn: Turn,
  player: PlayerState,
  outcome: unknown,
  substitute: boolean,
  now: number,
  deps: Deps
): void {
  const event = truthOrDareOf(turn);
  if (event.step === "VOTE") return; // replay of Done
  if (event.step !== "PERFORM") throw new Level33Error("WRONG_PHASE", "choose Truth or Dare first");
  if (outcome !== "DONE" && outcome !== "PASS") throw new Level33Error("BAD_INPUT", "DONE or PASS");
  present(player);
  if (outcome === "PASS") {
    resolveTruthOrDare(game, turn, player, event, "PASSED", 0, 0, now, deps);
    return;
  }
  event.substitute = substitute === true && event.adult; // AD-4
  const voters = game.players.filter((p) => p.id !== player.id && !p.automatic).map((p) => p.id);
  if (voters.length === 0) {
    resolveTruthOrDare(game, turn, player, event, "FULFILLED", 0, 0, now, deps);
    return;
  }
  event.step = "VOTE";
  event.voters = voters;
  event.voted = [];
  event.secret = { votes: {} };
  turn.deadline = now + TRUTH_OR_DARE_VOTE_SECONDS * SECOND;
}

/** TD-3: one secret vote per person; the vote closes when everybody has voted. */
export function applyTruthOrDareVote(
  game: Game,
  turn: Turn,
  player: PlayerState,
  voterId: string,
  fulfilled: unknown,
  now: number,
  deps: Deps
): void {
  const event = truthOrDareOf(turn);
  if (event.step !== "VOTE" || !event.secret) throw new Level33Error("WRONG_PHASE", "there is no vote now");
  if (!event.voters.includes(voterId)) throw new Level33Error("NOT_ALLOWED", "this player does not vote here");
  if (event.voted.includes(voterId)) return; // each person votes once
  if (typeof fulfilled !== "boolean") throw new Level33Error("BAD_INPUT", "vote true or false");
  present(playerOf(game, voterId));
  event.secret.votes[voterId] = fulfilled;
  event.voted.push(voterId);
  if (event.voted.length === event.voters.length) closeVote(game, turn, player, event, now, deps);
}

// ---------------------------------------------------------------------------
// Duel (section 10)
// ---------------------------------------------------------------------------

function noDuel(game: Game, turn: Turn, player: PlayerState): boolean {
  game.lastEvent = {
    kind: "DUEL",
    turnSeq: turn.seq,
    playerId: player.id,
    opponentId: null,
    outcome: "NO_OPPONENT",
    steal: false,
    correct: { player: 0, opponent: 0 },
    ms: { player: 0, opponent: 0 },
    points: { player: 0, opponent: 0 },
  };
  return false;
}

/**
 * DU-1: a random other player who is not automatic, never the same one
 * twice in a row for this player when three or more play. An automatic
 * player who lands here duels nobody. If nobody qualifies the space gives
 * nothing.
 */
function beginDuel(game: Game, turn: Turn, player: PlayerState, now: number, deps: Deps): boolean {
  if (player.automatic) return noDuel(game, turn, player);
  const others = game.players.filter((p) => p.id !== player.id && !p.automatic);
  const candidates = game.players.length >= 3 ? others.filter((p) => p.id !== player.lastDuelOpponentId) : others;
  if (candidates.length === 0) return noDuel(game, turn, player);
  if (game.options.stealDuels) {
    // CF-5: the player chooses who to duel
    open(turn, { kind: "DUEL_CHOICE", candidates: candidates.map((p) => p.id) }, own(game, now, DUEL_CHOOSE_SECONDS));
    return true;
  }
  offerDuel(game, turn, player, pick(candidates, deps.rng).id, false, now, deps);
  return true;
}

/** With the menu the player in turn says what to duel at; without it the duel is plain questions. */
function offerDuel(game: Game, turn: Turn, player: PlayerState, opponentId: string, steal: boolean, now: number, deps: Deps): void {
  if (!game.duelMenu) return startDuel(game, turn, player, opponentId, steal, now, deps);
  const topics = (Object.keys(deps.content.duelTopics) as DuelChoice[]).filter((topic) => (deps.content.duelTopics[topic]?.length ?? 0) >= DUEL_QUESTIONS);
  const choices: DuelChoice[] = [...topics, "MATH", "CLOCK"];
  if (game.adultMode) choices.push("CHUG"); // offered whoever plays: a missing button would tell who does not drink
  open(turn, { kind: "DUEL_PICK", opponentId, steal, choices }, own(game, now, DUEL_PICK_SECONDS));
}

export function applyDuelPick(game: Game, turn: Turn, player: PlayerState, choice: unknown, now: number, deps: Deps): void {
  if (turn.phase === "EVENT" && turn.event?.kind === "DUEL") return; // replay of the pick
  if (turn.phase !== "EVENT" || turn.event?.kind !== "DUEL_PICK") throw new Level33Error("WRONG_PHASE", "there is no duel to pick now");
  const event = turn.event;
  if (!event.choices.includes(choice as DuelChoice)) throw new Level33Error("BAD_INPUT", "that duel is not on offer");
  present(player);
  startDuel(game, turn, player, event.opponentId, event.steal, now, deps, choice as DuelChoice);
}

function startDuel(game: Game, turn: Turn, player: PlayerState, opponentId: string, steal: boolean, now: number, deps: Deps, topic?: DuelChoice): void {
  const opponent = playerOf(game, opponentId);
  player.lastDuelOpponentId = opponent.id;
  if (topic === "CLOCK" || topic === "CHUG") return startContest(game, turn, player, opponent.id, steal, now, topic);
  const questions =
    topic === "MATH" ? drawMath(DUEL_QUESTIONS, deps) : drawQuestions(game, DUEL_QUESTIONS, deps, topic ? deps.content.duelTopics[topic] : undefined);
  const keys = questions.map(rightChoice);
  // with a turn timer the duel starts by itself; otherwise when both say so
  const openedAt = game.turnTimer ? now + DUEL_READY_SECONDS * SECOND : NOT_STARTED;
  open(
    turn,
    {
      kind: "DUEL",
      ...(topic ? { topic } : {}),
      steal,
      opponentId: opponent.id,
      ready: [],
      questions,
      index: 0,
      openedAt,
      answered: { [player.id]: 0, [opponent.id]: 0 },
      last: null,
      secret: { keys, answers: { [player.id]: [], [opponent.id]: [] } },
    },
    game.turnTimer ? openedAt + DUEL_QUESTION_MS : null
  );
}

/** The duels without questions: the stopwatch, and who drinks fastest. */
function startContest(game: Game, turn: Turn, player: PlayerState, opponentId: string, steal: boolean, now: number, topic: "CLOCK" | "CHUG"): void {
  const others = game.players.filter((p) => p.id !== player.id && p.id !== opponentId && !p.automatic).map((p) => p.id);
  // with nobody else at the table, the two of them have to agree
  const judges = others.length > 0 ? others : [player.id, opponentId];
  open(
    turn,
    {
      kind: "DUEL",
      topic,
      steal,
      opponentId,
      ready: [],
      questions: [],
      index: 0,
      openedAt: now,
      answered: { [player.id]: 0, [opponentId]: 0 },
      last: null,
      ...(topic === "CLOCK" ? { clock: { started: [], tapped: [] } } : { chug: { judges, voted: [] } }),
      secret: { keys: [], answers: { [player.id]: [], [opponentId]: [] }, starts: {}, taps: {}, votes: {} },
    },
    own(game, now, topic === "CLOCK" ? DUEL_CLOCK_SECONDS : DUEL_CHUG_SECONDS)
  );
}

function duelist(turn: Turn, event: DuelEvent, actorId: string): void {
  if (actorId !== turn.playerId && actorId !== event.opponentId) throw new Level33Error("NOT_ALLOWED", "this player is not in the duel");
}

export function applyDuelClockStart(game: Game, turn: Turn, actorId: string, now: number): void {
  const event = duelOf(turn);
  if (!event.clock) throw new Level33Error("WRONG_PHASE", "this duel has no clock");
  duelist(turn, event, actorId);
  if (event.clock.started.includes(actorId)) return; // the first start counts
  present(playerOf(game, actorId));
  event.secret.starts![actorId] = now;
  event.clock.started.push(actorId);
}

/** As in the round's clock game: the phone's own measure, accepted only near what the server saw pass. */
export function applyDuelClockStop(game: Game, turn: Turn, player: PlayerState, actorId: string, elapsedMs: unknown, now: number, deps: Deps): void {
  const event = duelOf(turn);
  if (!event.clock) throw new Level33Error("WRONG_PHASE", "this duel has no clock");
  duelist(turn, event, actorId);
  if (event.clock.tapped.includes(actorId)) return;
  if (!event.clock.started.includes(actorId)) throw new Level33Error("WRONG_PHASE", "start your clock first");
  present(playerOf(game, actorId));
  const seen = now - event.secret.starts![actorId];
  const claimed = typeof elapsedMs === "number" && Number.isFinite(elapsedMs) ? elapsedMs : seen;
  event.secret.taps![actorId] = Math.max(0, Math.min(seen + ROULETTE_LATENCY_WINDOW_MS, Math.max(seen - ROULETTE_LATENCY_WINDOW_MS, claimed)));
  event.clock.tapped.push(actorId);
  if (event.clock.tapped.length === 2) closeClock(game, turn, player, event, now, deps);
}

function closeClock(game: Game, turn: Turn, player: PlayerState, event: DuelEvent, now: number, deps: Deps): void {
  const off = (id: string) => (event.secret.taps![id] === undefined ? null : Math.abs(event.secret.taps![id] - CHALLENGE_TAP_TARGET_MS));
  const mine = off(player.id);
  const theirs = off(event.opponentId);
  const verdict = mine === null ? (theirs === null ? 0 : -1) : theirs === null ? 1 : theirs - mine;
  settleDuel(game, turn, player, event, verdict, { offBy: { player: mine, opponent: theirs } }, now, deps);
}

/** Whoever watched says who finished the drink first. */
export function applyDuelVote(game: Game, turn: Turn, player: PlayerState, voterId: string, winnerId: unknown, now: number, deps: Deps): void {
  const event = duelOf(turn);
  if (!event.chug) throw new Level33Error("WRONG_PHASE", "this duel is not voted");
  if (!event.chug.judges.includes(voterId)) throw new Level33Error("NOT_ALLOWED", "this player does not judge this duel");
  if (winnerId !== player.id && winnerId !== event.opponentId) throw new Level33Error("BAD_INPUT", "vote for one of the two");
  if (event.chug.voted.includes(voterId)) return; // one vote
  present(playerOf(game, voterId));
  event.secret.votes![voterId] = winnerId as string;
  event.chug.voted.push(voterId);
  if (event.chug.voted.length === event.chug.judges.length) closeChug(game, turn, player, event, now, deps);
}

function closeChug(game: Game, turn: Turn, player: PlayerState, event: DuelEvent, now: number, deps: Deps): void {
  const votes = Object.values(event.secret.votes!);
  const verdict = votes.filter((id) => id === player.id).length - votes.filter((id) => id === event.opponentId).length;
  settleDuel(game, turn, player, event, verdict, {}, now, deps);
}

/** Starts the countdown of a duel that was waiting for its duelists. */
export function beginDuelClock(turn: Turn, event: DuelEvent, now: number): void {
  event.openedAt = now + DUEL_COUNTDOWN_SECONDS * SECOND;
  turn.deadline = event.openedAt + DUEL_QUESTION_MS;
}

/** Each duelist says when the phone is on the table; the second one starts it. */
export function applyDuelReady(turn: Turn, actorId: string, now: number): void {
  const event = duelOf(turn);
  const duelists = [turn.playerId, event.opponentId];
  if (!duelists.includes(actorId)) throw new Level33Error("NOT_ALLOWED", "this player is not in the duel");
  if (turn.deadline !== null || event.ready.includes(actorId)) return;
  event.ready.push(actorId);
  if (event.ready.length === duelists.length) beginDuelClock(turn, event, now);
}

/** CF-5: the player in turn names the opponent of a stealing duel. */
export function applyDuelOpponent(game: Game, turn: Turn, player: PlayerState, opponentId: unknown, now: number, deps: Deps): void {
  if (turn.phase === "EVENT" && turn.event?.kind === "DUEL") return; // replay of the choice
  if (turn.phase !== "EVENT" || turn.event?.kind !== "DUEL_CHOICE") {
    throw new Level33Error("WRONG_PHASE", "there is no opponent to choose now");
  }
  if (typeof opponentId !== "string" || !turn.event.candidates.includes(opponentId)) {
    throw new Level33Error("BAD_INPUT", "that player cannot be chosen");
  }
  present(player);
  offerDuel(game, turn, player, opponentId, true, now, deps);
}

/** DU-3, DU-4: more correct answers wins, then less time; winner and loser score. */
function closeDuel(game: Game, turn: Turn, player: PlayerState, event: DuelEvent, now: number, deps: Deps): void {
  const opponent = playerOf(game, event.opponentId);
  const tally = (id: string) => {
    const answers = event.secret.answers[id];
    const right = answers.filter((answer, i) => answer.value !== null && answer.value === event.secret.keys[i]);
    return {
      correct: right.length,
      ms: right.reduce((sum, answer) => sum + answer.ms, 0), // only the time of what they got right
      silent: answers.every((answer) => answer.value === null && !answer.beaten),
    };
  };
  const mine = tally(player.id);
  const theirs = tally(opponent.id);
  // Missing a duel loses it and nothing more: nobody is marked absent for it (founder, 2026-12-13).
  const forfeit = (mine.silent ? -1 : 0) - (theirs.silent ? -1 : 0);
  const verdict = forfeit !== 0 ? forfeit : mine.correct !== theirs.correct ? mine.correct - theirs.correct : theirs.ms - mine.ms;
  settleDuel(game, turn, player, event, verdict, { correct: { player: mine.correct, opponent: theirs.correct }, ms: { player: mine.ms, opponent: theirs.ms } }, now, deps);
}

/** Positive: the player in turn won. Pays it, records it and ends the turn. */
function settleDuel(
  game: Game,
  turn: Turn,
  player: PlayerState,
  event: DuelEvent,
  verdict: number,
  detail: { correct?: { player: number; opponent: number }; ms?: { player: number; opponent: number }; offBy?: { player: number | null; opponent: number | null } },
  now: number,
  deps: Deps
): void {
  const opponent = playerOf(game, event.opponentId);
  const outcome = verdict > 0 ? "WON" : verdict < 0 ? "LOST" : "DRAW";
  const space = player.position;
  let points: { player: number; opponent: number };
  if (event.steal && outcome !== "DRAW") {
    // CF-5: the winner takes up to DUEL_STEAL_POINTS from the loser, never more than the loser has
    const [winner, loser] = outcome === "WON" ? [player, opponent] : [opponent, player];
    const taken = -award(game, turn, loser, "DUEL", -DUEL_STEAL_POINTS, space);
    const gained = award(game, turn, winner, "DUEL", taken, space);
    points = outcome === "WON" ? { player: gained, opponent: -taken } : { player: -taken, opponent: gained };
  } else {
    // an ordinary duel, or a draw (which moves nothing either way)
    const playerPoints = outcome === "WON" ? DUEL_WIN_POINTS : outcome === "LOST" ? DUEL_LOSS_POINTS : 0;
    const opponentPoints = outcome === "LOST" ? DUEL_WIN_POINTS : outcome === "WON" ? DUEL_LOSS_POINTS : 0;
    points = {
      player: award(game, turn, player, "DUEL", playerPoints, space),
      opponent: award(game, turn, opponent, "DUEL", opponentPoints, space),
    };
  }
  if (outcome === "WON") {
    player.stats.duels.won += 1;
    opponent.stats.duels.lost += 1;
  } else if (outcome === "LOST") {
    player.stats.duels.lost += 1;
    opponent.stats.duels.won += 1;
  } else {
    player.stats.duels.drawn += 1;
    opponent.stats.duels.drawn += 1;
  }
  game.lastEvent = {
    kind: "DUEL",
    turnSeq: turn.seq,
    playerId: player.id,
    opponentId: opponent.id,
    outcome,
    steal: event.steal,
    ...(event.topic ? { topic: event.topic } : {}),
    correct: detail.correct ?? { player: 0, opponent: 0 },
    ms: detail.ms ?? { player: 0, opponent: 0 },
    ...(detail.offBy ? { offBy: detail.offBy } : {}),
    points,
  };
  endTurn(game, turn, now, deps);
}

function nextQuestion(game: Game, turn: Turn, player: PlayerState, event: DuelEvent, winnerId: string | null, now: number, deps: Deps): void {
  event.last = { index: event.index, winnerId };
  event.index += 1;
  if (event.index >= event.questions.length) {
    closeDuel(game, turn, player, event, now, deps);
    return;
  }
  event.openedAt = now + DUEL_BETWEEN_SECONDS * SECOND;
  turn.deadline = event.openedAt + DUEL_QUESTION_MS;
}

/**
 * DU-2, as a buzzer: one try each per question. The first right answer takes
 * it and the question closes at once; after a wrong one the rival may still
 * answer. It also closes when both have missed it.
 */
export function applyDuelAnswer(
  game: Game,
  turn: Turn,
  player: PlayerState,
  actorId: string,
  questionIndex: number,
  value: unknown,
  now: number,
  deps: Deps
): void {
  const event = duelOf(turn);
  if (actorId !== player.id && actorId !== event.opponentId) {
    throw new Level33Error("NOT_ALLOWED", "this player is not in the duel");
  }
  if (questionIndex < event.index) return; // replay, or the rival got there first
  if (questionIndex !== event.index) throw new Level33Error("WRONG_PHASE", "that question is not open");
  if (now < event.openedAt) throw new Level33Error("WRONG_PHASE", "the question is not open yet");
  const answers = event.secret.answers[actorId];
  if (answers.length > event.index) return; // one try
  if (!isChoice(value)) throw new Level33Error("BAD_INPUT", "choose one of the four options");
  present(playerOf(game, actorId));
  const ms = Math.min(DUEL_QUESTION_MS, Math.max(0, now - event.openedAt));
  answers.push({ value, ms });
  event.answered[actorId] = answers.length;
  if (value === event.secret.keys[event.index]) {
    for (const [id, theirs] of Object.entries(event.secret.answers)) {
      if (theirs.length <= event.index) {
        theirs.push({ value: null, ms: 0, beaten: true });
        event.answered[id] = theirs.length;
      }
    }
    nextQuestion(game, turn, player, event, actorId, now, deps);
    return;
  }
  const both = Object.values(event.secret.answers).every((list) => list.length > event.index);
  if (both) nextQuestion(game, turn, player, event, null, now, deps);
}

/** DU-4: a question not answered in time is wrong. */
function timeoutDuelQuestion(game: Game, turn: Turn, player: PlayerState, event: DuelEvent, now: number, deps: Deps): void {
  for (const [id, answers] of Object.entries(event.secret.answers)) {
    if (answers.length <= event.index) {
      answers.push({ value: null, ms: DUEL_QUESTION_MS });
      event.answered[id] = answers.length;
    }
  }
  nextQuestion(game, turn, player, event, null, now, deps);
}

// ---------------------------------------------------------------------------
// Roulette (section 8)
// ---------------------------------------------------------------------------

function resolveRoulette(
  game: Game,
  turn: Turn,
  player: PlayerState,
  event: RouletteEvent,
  stoppedAt: number,
  automatic: boolean,
  now: number,
  deps: Deps
): void {
  const angle = normalizeAngle(stoppedAt);
  const sector = sectorAt(wheelFor(deps.content.roulette[event.wheel], game.adultMode), angle);
  const points = award(game, turn, player, "ROULETTE", sector.points, player.position);
  player.stats.roulette.spins += 1;
  game.lastEvent = {
    kind: "ROULETTE",
    wheel: event.wheel,
    turnSeq: turn.seq,
    playerId: player.id,
    sectorId: sector.id,
    angle: Math.round(angle * 100) / 100,
    automatic,
    points,
  };
  endTurn(game, turn, now, deps);
}

/** RL-3: the player spins it; where it stops is the server's draw, so no timing can aim it. */
export function applyRouletteStop(game: Game, turn: Turn, player: PlayerState, now: number, deps: Deps): void {
  const event = rouletteOf(turn);
  present(player);
  resolveRoulette(game, turn, player, event, deps.rng() * 360, false, now, deps);
}

// ---------------------------------------------------------------------------
// Choice (SP-5)
// ---------------------------------------------------------------------------

function drawChoice(game: Game, deps: Deps): ChoiceCard {
  const all = deps.content.choices;
  let unused = all.filter((card) => !game.usedCards.CHOICE.includes(card.id));
  if (unused.length === 0) {
    game.usedCards.CHOICE = [];
    unused = [...all];
  }
  const card = pick(unused, deps.rng);
  game.usedCards.CHOICE.push(card.id);
  return card;
}

/** What a player chose on their space can change the colour the landing left. */
function paint(game: Game, turn: Turn, player: PlayerState, color: Color): void {
  game.colors[player.id] = color;
  if (game.lastMove?.turnSeq === turn.seq) game.lastMove.color = color;
}

function resolveChoice(
  game: Game,
  turn: Turn,
  player: PlayerState,
  event: ChoiceEvent,
  option: 0 | 1,
  automatic: boolean,
  now: number,
  deps: Deps
): void {
  const card = deps.content.choices.find((c) => c.id === event.cardId);
  const effect = card?.options[option];
  let requested = 0;
  if (effect?.kind === "POINTS") requested = effect.points;
  if (effect?.kind === "GAMBLE") requested = deps.rng() < effect.chance ? effect.win : effect.lose;
  const points = award(game, turn, player, "CHOICE", requested, player.position);
  if (automatic) player.stats.choices.defaulted += 1;
  else player.stats.choices.chosen += 1;
  if (!automatic && points > 0) paint(game, turn, player, "BLUE");
  game.lastEvent = { kind: "CHOICE", turnSeq: turn.seq, playerId: player.id, cardId: event.cardId, option, automatic, points };
  endTurn(game, turn, now, deps);
}

/** SP-5: the player in turn chooses one of the two options. */
export function applyChoice(game: Game, turn: Turn, player: PlayerState, option: unknown, now: number, deps: Deps): void {
  const event = choiceOf(turn);
  if (option !== 0 && option !== 1) throw new Level33Error("BAD_INPUT", "choose option 0 or 1");
  present(player);
  resolveChoice(game, turn, player, event, option, false, now, deps);
}

// ---------------------------------------------------------------------------
// The shot (adult mode)
// ---------------------------------------------------------------------------

function resolveShot(game: Game, turn: Turn, player: PlayerState, targetId: string | null, automatic: boolean, now: number, deps: Deps): void {
  const requested = !automatic && targetId === null ? SHOT_TAKE_POINTS : 0;
  const points = award(game, turn, player, "CHOICE", requested, player.position);
  if (automatic) player.stats.choices.defaulted += 1;
  else player.stats.choices.chosen += 1;
  if (!automatic && targetId === null) paint(game, turn, player, "BLUE");
  game.lastEvent = { kind: "SHOT", turnSeq: turn.seq, playerId: player.id, targetId, automatic, points };
  endTurn(game, turn, now, deps);
}

/** The player takes the shot (null) for points, or sends it to somebody else for none. */
export function applyShot(game: Game, turn: Turn, player: PlayerState, targetId: unknown, now: number, deps: Deps): void {
  if (turn.phase !== "EVENT" || turn.event?.kind !== "SHOT") throw new Level33Error("WRONG_PHASE", "there is no shot now");
  const event: ShotEvent = turn.event;
  if (targetId !== null && (typeof targetId !== "string" || !event.candidates.includes(targetId))) {
    throw new Level33Error("BAD_INPUT", "that player cannot be chosen");
  }
  present(player);
  resolveShot(game, turn, player, targetId, false, now, deps);
}

// ---------------------------------------------------------------------------
// Waits that ran out, and automatic players
// ---------------------------------------------------------------------------

/**
 * Applies the default of the open event: because its wait ran out
 * (`DEADLINE`), or at once because the player in turn is automatic
 * (`AUTOMATIC`, TN-8). Only a run-out wait counts as a miss.
 */
export function expireEvent(
  game: Game,
  turn: Turn,
  player: PlayerState,
  now: number,
  deps: Deps,
  reason: "DEADLINE" | "AUTOMATIC"
): void {
  const event = turn.event;
  if (!event) return;
  switch (event.kind) {
    case "TRUTH_OR_DARE":
      if (event.step === "VOTE") {
        closeVote(game, turn, player, event, now, deps);
        return;
      }
      if (reason === "DEADLINE") countMiss(player);
      resolveTruthOrDare(game, turn, player, event, "SKIPPED", 0, 0, now, deps); // TD-6
      return;
    case "DUEL_CHOICE":
      // CF-5: no choice in time, or an automatic player: the opponent is drawn
      if (reason === "DEADLINE") countMiss(player);
      offerDuel(game, turn, player, pick(event.candidates, deps.rng), true, now, deps);
      return;
    case "DUEL_PICK":
      // nobody drinks because a clock ran out, and missing a duel marks nobody absent (founder, 2026-12-13)
      startDuel(game, turn, player, event.opponentId, event.steal, now, deps, pick(event.choices.filter((c) => c !== "CHUG"), deps.rng));
      return;
    case "DUEL":
      if (event.clock) closeClock(game, turn, player, event, now, deps);
      else if (event.chug) closeChug(game, turn, player, event, now, deps);
      else timeoutDuelQuestion(game, turn, player, event, now, deps);
      return;
    case "ROULETTE":
      if (reason === "DEADLINE") countMiss(player);
      // RL-3: the wheel spins on its own, to a place nobody chose.
      resolveRoulette(game, turn, player, event, deps.rng() * 360, true, now, deps);
      return;
    case "SHOT":
      // nobody drinks because a clock ran out
      if (reason === "DEADLINE") countMiss(player);
      resolveShot(game, turn, player, null, true, now, deps);
      return;
    case "CHOICE": {
      if (reason === "DEADLINE") countMiss(player);
      const card = deps.content.choices.find((c) => c.id === event.cardId);
      resolveChoice(game, turn, player, event, card?.defaultOption ?? 0, true, now, deps);
      return;
    }
  }
}
