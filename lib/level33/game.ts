import { applyDecreeReplacement } from "./decrees";
import { applySelfie, applySelfieRemove, applyEntry, applyEntryHide, applyEntryVote, applyPick, applyQuizAnswer, applyTap,
  applyTapStart, expireChallenge, beginChallengeClock } from "./challenges";
import { award, clone, countMiss, newTurn, playerOf, present, shuffle, withDeps } from "./core";
import {
  applyCardReplacement,
  applyChoice,
  applyDuelAnswer,
  applyDuelReady,
  applyDuelPick,
  applyDuelClockStart,
  applyDuelClockStop,
  applyDuelVote,
  beginDuelClock,
  applyDuelOpponent,
  applyRouletteStop,
  applyShot,
  applyTruthOrDareChoice,
  applyTruthOrDareFinish,
  applyTruthOrDareVote,
  beginEvent,
  eventWaitsForTurnPlayer,
  expireEvent,
} from "./events";
import { endTurn } from "./flow";
import { DEFAULT_SPICE } from "./rules";
import { DEFAULT_ROUNDS, DIE_SIDES, MAX_PLAYERS, MIN_PLAYERS, ROUND_OPTIONS, ROUTE_SECONDS } from "./rules";
import { Level33Error } from "./types";
import type { Challenge, Color, Deps, Game, GameInput, PlayerState, Turn } from "./types";

export { defaultDeps } from "./core";

/**
 * URBANO Level 33 rules engine (Product/Level_33_Experience.md).
 *
 * Slices S1, S5 and S6: board, turns, the die, routes, the Center, traps,
 * points, rounds and the result; the four interactive spaces (Truth or
 * Dare, Duel, the two wheels, Choice or the shot; `events.ts`); and the round challenge
 * played after every round (`challenges.ts`). Decrees and awards arrive in
 * later slices.
 *
 * Every exported transition takes the current Game and returns a new one;
 * the input is never mutated. Time (`now`, epoch milliseconds, server
 * clock) and randomness (`deps.rng`) are always injected.
 *
 * Expiry is derived, not scheduled: an overdue wait is applied the next
 * time any transition (or `tick`) sees it, so a persistence layer must save
 * whatever Game those return.
 *
 * Replays: every command names the turn it belongs to (and, where a turn
 * can ask the same thing twice, which one it answers), so a double tap
 * returns the state unchanged and a late tap can never act on a later
 * turn (TN-3).
 *
 * This file does not decide who may see what. While an event is open its
 * hidden material is under `turn.event.secret`, a challenge's under
 * `challenge.secret`, and each player's `private` object is theirs alone.
 * A phone never receives the Game: it receives `projectGame` (see
 * `projection.ts`), which leaves those out.
 */

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

function newPlayer(id: string, startId: number, noAlcohol: boolean): PlayerState {
  return {
    id,
    position: startId,
    score: 0,
    automatic: false,
    missedActions: 0,
    lastDuelOpponentId: null,
    private: noAlcohol ? { noAlcohol: true } : {},
    stats: {
      rolls: 0,
      totalSteps: 0,
      centerVisits: 0,
      centerPasses: 0,
      landed: {},
      forks: [],
      pointsBySource: { SPACE: 0, CENTER: 0, TRUTH_OR_DARE: 0, DUEL: 0, ROULETTE: 0, CHOICE: 0, CHALLENGE: 0, DECREE: 0, AWARD: 0 },
      truthOrDare: { truths: 0, dares: 0, fulfilled: 0, notFulfilled: 0, passed: 0, skipped: 0 },
      duels: { won: 0, lost: 0, drawn: 0 },
      roulette: { spins: 0 },
      choices: { chosen: 0, defaulted: 0 },
      challengesWon: 0,
    },
  };
}

/** CF-2: the order is drawn at random and fixed; everybody starts at Start with 0. */
export function createGame(input: GameInput, now: number, deps?: Partial<Deps>): Game {
  const { rng, board } = withDeps(deps);
  const rounds = input.rounds ?? DEFAULT_ROUNDS;
  if (!(ROUND_OPTIONS as readonly number[]).includes(rounds)) {
    throw new Level33Error("BAD_CONFIG", `rounds must be one of ${ROUND_OPTIONS.join(", ")}`);
  }
  const ids = [...input.playerIds];
  if (ids.length < MIN_PLAYERS || ids.length > MAX_PLAYERS) {
    throw new Level33Error("BAD_CONFIG", `${MIN_PLAYERS} to ${MAX_PLAYERS} players`);
  }
  if (ids.some((id) => typeof id !== "string" || id.length === 0) || new Set(ids).size !== ids.length) {
    throw new Level33Error("BAD_CONFIG", "player ids must be unique, non-empty strings");
  }
  const noAlcohol = new Set(input.noAlcohol ?? []);
  if ([...noAlcohol].some((id) => !ids.includes(id))) {
    throw new Level33Error("BAD_CONFIG", "a drinking preference names somebody who is not playing");
  }
  const spice = input.spice ?? DEFAULT_SPICE;
  if (spice !== 1 && spice !== 2 && spice !== 3) throw new Level33Error("BAD_CONFIG", "spice goes from 1 to 3");
  const order = shuffle(ids, rng);
  const game: Game = {
    schema: 1,
    status: "PLAYING",
    rounds,
    adultMode: input.adultMode === true,
    options: { spice, finalAwards: input.finalAwards !== false, stealDuels: input.stealDuels !== false },
    round: 1,
    order,
    players: order.map((id) => newPlayer(id, board.startId, noAlcohol.has(id))),
    turnIndex: 0,
    turn: null,
    challenge: null,
    lastChallenge: null,
    lastDecree: null,
    usedDecrees: [],
    usedChallenges: [],
    usedPrompts: {},
    roundChallenges: input.roundChallenges !== false,
    turnSeq: 1,
    usedCards: { TRUTH: [], DARE: [], CHOICE: [] },
    lastEvent: null,
    usedQuestions: [],
    openingChallenges: input.openingChallenges ?? [],
    ...(input.duelMenu ? { duelMenu: true } : {}),
    lastMove: null,
    turnTimer: input.turnTimer === true,
    colors: {},
    ledger: [],
    createdAt: now,
    finishedAt: null,
    result: null,
  };
  game.turn = newTurn(game, now);
  return game;
}

// ---------------------------------------------------------------------------
// Movement
// ---------------------------------------------------------------------------

/**
 * TN-5, TN-6: walks the remaining steps. At a Crossroads with steps left the
 * walk pauses until a route is chosen. Only a move that ends exactly on the
 * Center cashes its bonus, and it sends the player back to Start; a move
 * that walks through the Center gets nothing and goes on through Start.
 * TN-7: then the space the move ended on resolves; an interactive space
 * keeps the turn open until its event closes.
 */
function walk(game: Game, turn: Turn, player: PlayerState, now: number, deps: Deps): void {
  const { board } = deps;
  while (turn.stepsLeft > 0) {
    const here = board.spaces[player.position];
    let nextId: number;
    if (here.next.length > 1) {
      if (turn.choice === null) {
        turn.phase = "AWAITING_ROUTE";
        turn.deadline = game.turnTimer ? now + ROUTE_SECONDS * 1000 : null;
        return;
      }
      nextId = here.next[turn.choice];
      turn.choice = null;
    } else {
      nextId = here.next[0];
    }
    player.position = nextId;
    turn.path.push(nextId);
    turn.stepsLeft -= 1;
    if (nextId === board.centerId && turn.stepsLeft > 0) {
      player.stats.centerPasses += 1;
    }
  }
  const endedOnCenter = player.position === board.centerId;
  let points = 0;
  if (endedOnCenter) {
    points = award(game, turn, player, "CENTER", board.centerBonus, board.centerId);
    player.stats.centerVisits += 1;
    player.position = board.startId;
  }
  const space = board.spaces[player.position];
  const kind = endedOnCenter ? "CENTER" : space.kind;
  player.stats.landed[kind] = (player.stats.landed[kind] ?? 0) + 1;
  const record = (color: Color) => {
    game.colors[player.id] = color;
    game.lastMove = { turnSeq: turn.seq, playerId: player.id, die: turn.die ?? 0, path: [...turn.path], points, color };
  };
  if (!endedOnCenter) {
    if (space.kind === "POINTS" || space.kind === "TRAP") {
      points = award(game, turn, player, "SPACE", space.points, space.id);
      record(space.points > 0 ? "BLUE" : "RED");
    } else {
      const opened = beginEvent(game, turn, player, space, now, deps);
      // blue for Salida, a Crossroads and the lucky wheel; red for whatever else opens something, until a choice earns blue
      record(space.kind === "START" || space.kind === "CROSSROADS" || (space.kind === "ROULETTE" && space.wheel !== "BAD") ? "BLUE" : "RED");
      if (opened) return;
    }
  } else {
    record("BLUE");
  }
  endTurn(game, turn, now, deps);
}

function performRoll(game: Game, turn: Turn, player: PlayerState, now: number, deps: Deps): void {
  const die = 1 + Math.min(DIE_SIDES - 1, Math.floor(deps.rng() * DIE_SIDES));
  turn.die = die;
  turn.stepsLeft = die;
  player.stats.rolls += 1;
  player.stats.totalSteps += die;
  walk(game, turn, player, now, deps);
}

function performRoute(
  game: Game,
  turn: Turn,
  player: PlayerState,
  routeIndex: number,
  automatic: boolean,
  now: number,
  deps: Deps
): void {
  const here = deps.board.spaces[player.position];
  player.stats.forks.push({ turnSeq: turn.seq, spaceId: here.id, choice: routeIndex, automatic });
  turn.choice = routeIndex;
  turn.forksDecided += 1;
  walk(game, turn, player, now, deps);
}

// ---------------------------------------------------------------------------
// Waits that ran out, and automatic players
// ---------------------------------------------------------------------------

/**
 * TN-4, TN-5, TN-8: applies every overdue wait, and plays at once for an
 * automatic player in turn (while at least one person is still playing).
 * A wait for other people (a vote, a duel) only ends by itself or by its
 * deadline.
 */
function settle(game: Game, now: number, deps: Deps): void {
  let guard = game.rounds * game.players.length * 8 + game.rounds * 12 + 32;
  while (game.status === "PLAYING" && guard > 0) {
    guard -= 1;
    if (!game.turn) {
      // between rounds: the challenge only moves by itself when its wait runs out (RC-1)
      if (!game.challenge || game.challenge.deadline === null || now < game.challenge.deadline) break;
      expireChallenge(game, game.challenge, now, deps);
      continue;
    }
    const turn = game.turn;
    const player = playerOf(game, turn.playerId);
    const someonePlays = game.players.some((p) => !p.automatic);
    const overdue = turn.deadline !== null && now >= turn.deadline;
    const turnPlayersMove = turn.phase !== "EVENT" || eventWaitsForTurnPlayer(turn);
    const automaticNow = player.automatic && someonePlays && turnPlayersMove;
    if (!overdue && !automaticNow) break;
    if (turn.phase === "EVENT") {
      expireEvent(game, turn, player, now, deps, overdue ? "DEADLINE" : "AUTOMATIC");
      continue;
    }
    if (overdue) countMiss(player);
    if (turn.phase === "AWAITING_ROLL") {
      performRoll(game, turn, player, now, deps);
    } else {
      performRoute(game, turn, player, 0, true, now, deps);
    }
  }
}

function prepare(game: Game, now: number, deps: Deps): Game {
  const m = deps.inPlace === true ? game : clone(game);
  settle(m, now, deps);
  return m;
}

/**
 * The frame of every command: applies overdue waits, checks the turn the
 * command names, runs it and applies whatever became due. A repeat of the
 * action that ended the game returns that final state.
 */
function act(
  game: Game,
  turnSeq: number,
  /** The player who must be in turn, or null when the command belongs to somebody else. */
  actorInTurn: string | null,
  now: number,
  deps: Partial<Deps> | undefined,
  body: (m: Game, turn: Turn, player: PlayerState, d: Deps) => void
): Game {
  const d = withDeps(deps);
  const m = prepare(game, now, d);
  if (m.status === "FINISHED" || !m.turn) {
    if (turnSeq === m.turnSeq) return m; // a repeat of the tap that ended the turn, the round or the game
    throw new Level33Error(m.status === "FINISHED" ? "GAME_FINISHED" : "STALE_TURN");
  }
  if (turnSeq !== m.turn.seq) throw new Level33Error("STALE_TURN");
  if (actorInTurn !== null && actorInTurn !== m.turn.playerId) throw new Level33Error("NOT_YOUR_TURN");
  body(m, m.turn, playerOf(m, m.turn.playerId), d);
  settle(m, now, d);
  return m;
}

// ---------------------------------------------------------------------------
// Commands: the turn
// ---------------------------------------------------------------------------

/** Materializes overdue waits; call it before saving a read. */
export function tick(game: Game, now: number, deps?: Partial<Deps>): Game {
  return prepare(game, now, withDeps(deps));
}

/** TN-8: any tap by a player brings them back from automatic. */
export function markPresent(game: Game, playerId: string): Game {
  const m = clone(game);
  present(playerOf(m, playerId));
  return m;
}

/** AD-3: a player says, for themselves and privately, whether they prefer not to drink. */
export function setNoAlcohol(game: Game, playerId: string, noAlcohol: boolean): Game {
  const m = clone(game);
  if (m.status === "FINISHED") throw new Level33Error("GAME_FINISHED");
  const player = playerOf(m, playerId);
  present(player);
  player.private = noAlcohol === true ? { noAlcohol: true } : {};
  return m;
}

/**
 * AD-6: adult mode is turned off for the rest of the game; adult cards
 * leave the deck from the next card. It cannot be turned on during a game
 * (AD-1). Whether the caller is the host is the room's business.
 */
export function turnAdultModeOff(game: Game): Game {
  const m = clone(game);
  m.adultMode = false;
  return m;
}

/** TN-1, TN-2, TN-3: the player in turn rolls; the die is drawn now, by the server. */
export function roll(game: Game, actorId: string, turnSeq: number, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) => {
    if (turn.phase !== "AWAITING_ROLL") return; // replay of Roll
    present(player);
    performRoll(m, turn, player, now, d);
  });
}

/**
 * TN-5: the player in turn chooses a route at a Crossroads with steps left.
 * `forkNumber` is the fork being decided (the turn's `forksDecided`), so a
 * repeated tap can never answer the next fork.
 */
export function chooseRoute(
  game: Game,
  actorId: string,
  turnSeq: number,
  forkNumber: number,
  routeIndex: number,
  now: number,
  deps?: Partial<Deps>
): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) => {
    if (forkNumber < turn.forksDecided) return; // replay of a choice already taken
    if (turn.phase !== "AWAITING_ROUTE" || forkNumber !== turn.forksDecided) {
      throw new Level33Error("WRONG_PHASE", "there is no route to choose now");
    }
    const here = d.board.spaces[player.position];
    if (!Number.isInteger(routeIndex) || routeIndex < 0 || routeIndex >= here.next.length) {
      throw new Level33Error("BAD_ROUTE");
    }
    present(player);
    performRoute(m, turn, player, routeIndex, false, now, d);
  });
}

/**
 * With no turn timer nothing hurries the player in turn, so whoever runs the
 * room may move on for somebody who is away: the wait ends now, with the
 * same default and the same missed action as if its time had run out.
 */
export function skipWait(game: Game, turnSeq: number, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, null, now, deps, (_m, turn) => {
    if (turn.phase === "EVENT" && turn.event?.kind === "DUEL" && turn.deadline === null) {
      if (turn.event.clock || turn.event.chug) turn.deadline = now; // close it with what there is
      else beginDuelClock(turn, turn.event, now); // the table is ready even if a phone has not said so
      return;
    }
    if (turn.phase === "EVENT" && !eventWaitsForTurnPlayer(turn)) throw new Level33Error("WRONG_PHASE", "this wait is not for one player");
    turn.deadline = now;
  });
}

/**
 * The host closes the step of a game that is waiting for somebody (founder, 2026-12-19): it goes on with what has been handed in,
 * exactly as if its wait had run out.
 */
export function closeChallengeStep(game: Game, round: number, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (_m, challenge) => {
    challenge.deadline = now;
  });
}

/** Starts the round's game once the table is ready for it. */
export function startChallenge(game: Game, round: number, now: number, deps?: Partial<Deps>): Game {
  const m = prepare(game, now, withDeps(deps));
  if (m.challenge && m.challenge.round === round && m.challenge.deadline === null) beginChallengeClock(m.challenge, now);
  return m;
}

// ---------------------------------------------------------------------------
// Commands: interactive spaces
// ---------------------------------------------------------------------------

/** TD-1: the player in turn chooses Truth or Dare; the card is drawn now. */
export function chooseTruthOrDare(
  game: Game,
  actorId: string,
  turnSeq: number,
  kind: "TRUTH" | "DARE",
  now: number,
  deps?: Partial<Deps>
): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) => applyTruthOrDareChoice(m, turn, player, kind, now, d));
}

/** TD-2: Done (the table votes) or Pass (not fulfilled). AD-4: `substitute` marks the non-alcoholic alternative. */
export function finishTruthOrDare(
  game: Game,
  actorId: string,
  turnSeq: number,
  outcome: "DONE" | "PASS",
  now: number,
  deps?: Partial<Deps>,
  options?: { substitute?: boolean }
): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) =>
    applyTruthOrDareFinish(m, turn, player, outcome, options?.substitute === true, now, d)
  );
}

/**
 * TD-6: the card is replaced for the group, without penalty. `replaced` is
 * the event's count of replacements. Whether the caller is the host is the
 * room's business.
 */
export function replaceTruthOrDareCard(game: Game, turnSeq: number, replaced: number, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, null, now, deps, (m, turn, player, d) => applyCardReplacement(m, turn, player, replaced, now, d));
}

/** TD-3: a secret vote by one of the other players. */
export function voteTruthOrDare(
  game: Game,
  voterId: string,
  turnSeq: number,
  fulfilled: boolean,
  now: number,
  deps?: Partial<Deps>
): Game {
  return act(game, turnSeq, null, now, deps, (m, turn, player, d) => applyTruthOrDareVote(m, turn, player, voterId, fulfilled, now, d));
}

/** CF-5: in a stealing duel the player in turn chooses the opponent. */
export function chooseDuelOpponent(game: Game, actorId: string, turnSeq: number, opponentId: string, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) => applyDuelOpponent(m, turn, player, opponentId, now, d));
}

export function pickDuel(game: Game, actorId: string, turnSeq: number, choice: string, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) => applyDuelPick(m, turn, player, choice, now, d));
}

export function startDuelClock(game: Game, actorId: string, turnSeq: number, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, null, now, deps, (m, turn) => applyDuelClockStart(m, turn, actorId, now));
}

export function stopDuelClock(game: Game, actorId: string, turnSeq: number, elapsedMs: unknown, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, null, now, deps, (m, turn, player, d) => applyDuelClockStop(m, turn, player, actorId, elapsedMs, now, d));
}

export function voteDuel(game: Game, voterId: string, turnSeq: number, winnerId: string, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, null, now, deps, (m, turn, player, d) => applyDuelVote(m, turn, player, voterId, winnerId, now, d));
}

/** DU-2: a duelist answers the question now open. */
export function readyDuel(game: Game, actorId: string, turnSeq: number, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, null, now, deps, (_m, turn) => applyDuelReady(turn, actorId, now));
}

export function answerDuel(
  game: Game,
  actorId: string,
  turnSeq: number,
  questionIndex: number,
  value: number,
  now: number,
  deps?: Partial<Deps>
): Game {
  return act(game, turnSeq, null, now, deps, (m, turn, player, d) =>
    applyDuelAnswer(m, turn, player, actorId, questionIndex, value, now, d)
  );
}

/** RL-3: the player in turn stops the wheel; `claimedAt` is the phone's estimate of the server's time at the tap. */
export function stopRoulette(game: Game, actorId: string, turnSeq: number, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) => applyRouletteStop(m, turn, player, now, d));
}

/** SP-5: the player in turn chooses one of the two options of a Choice space. */
export function chooseOption(game: Game, actorId: string, turnSeq: number, option: 0 | 1, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) => applyChoice(m, turn, player, option, now, d));
}

/** Adult mode: the player takes the shot (`targetId` null) or sends it to somebody else. */
export function takeShot(game: Game, actorId: string, turnSeq: number, targetId: string | null, now: number, deps?: Partial<Deps>): Game {
  return act(game, turnSeq, actorId, now, deps, (m, turn, player, d) => applyShot(m, turn, player, targetId, now, d));
}

// ---------------------------------------------------------------------------
// Commands: the round challenge
// ---------------------------------------------------------------------------

/**
 * The frame of a challenge command. It names the round of the challenge it
 * answers, so a tap that arrives after the challenge closed changes nothing
 * and can never land on the next one.
 */
function actOnChallenge(
  game: Game,
  round: number,
  now: number,
  deps: Partial<Deps> | undefined,
  body: (m: Game, challenge: Challenge, d: Deps) => void
): Game {
  const d = withDeps(deps);
  const m = prepare(game, now, d);
  const open = m.challenge;
  if (!open || open.round !== round) {
    const closed = m.lastChallenge !== null && round <= m.lastChallenge.round;
    if (closed) return m; // a late or repeated tap
    throw new Level33Error("WRONG_PHASE", "that challenge is not open");
  }
  if (open.deadline === null) throw new Level33Error("WRONG_PHASE", "that challenge has not started");
  body(m, open, d);
  settle(m, now, d);
  return m;
}

/** Catalog M1: a player hands in their text (RC-5). */
export function submitEntry(game: Game, playerId: string, round: number, text: string, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (m, challenge, d) => applyEntry(m, challenge, playerId, text, now, d));
}

/** A player hands in a selfie. The picture stays with the room; the engine only learns that it exists. */
export function submitSelfie(game: Game, playerId: string, round: number, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (m, challenge, d) => applySelfie(m, challenge, playerId, now, d));
}

export function removeSelfie(game: Game, playerId: string, round: number, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (m, challenge, d) => applySelfieRemove(m, challenge, playerId, now, d));
}

/** Catalog M1: a player votes for an entry that is not their own. */
export function voteEntry(game: Game, playerId: string, round: number, entryId: number, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (m, challenge, d) => applyEntryVote(m, challenge, playerId, entryId, now, d));
}

/** RC-5: an entry is hidden and no longer counts. Whether the caller is the host is the room's business. */
export function hideEntry(game: Game, round: number, entryId: number, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (_m, challenge) => applyEntryHide(challenge, entryId));
}

/** Catalog M2: a player's secret pick. */
export function pickOption(game: Game, playerId: string, round: number, value: number, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (m, challenge, d) => applyPick(m, challenge, playerId, value, now, d));
}

/** Catalog M3: a player stops the clock; `claimedAt` is the phone's estimate of the server's time at the tap. */
export function startClock(game: Game, playerId: string, round: number, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (m, challenge) => applyTapStart(m, challenge, playerId, now));
}

export function tapClock(game: Game, playerId: string, round: number, elapsedMs: number, now: number, deps?: Partial<Deps>): Game {
  return actOnChallenge(game, round, now, deps, (m, challenge, d) => applyTap(m, challenge, playerId, elapsedMs, now, d));
}

/** Catalog M4: a player answers the question now open. */
export function answerQuiz(
  game: Game,
  playerId: string,
  round: number,
  questionIndex: number,
  value: number | boolean,
  now: number,
  deps?: Partial<Deps>
): Game {
  return actOnChallenge(game, round, now, deps, (m, challenge, d) => applyQuizAnswer(m, challenge, playerId, questionIndex, value, now, d));
}

/**
 * AI-6: the decree of `round` is replaced by another. `replaced` is the
 * decree's own count of replacements. Whether the caller is the host is the
 * room's business.
 */
export function replaceDecree(game: Game, round: number, replaced: number, now: number, deps?: Partial<Deps>): Game {
  const d = withDeps(deps);
  const m = prepare(game, now, d);
  applyDecreeReplacement(m, round, replaced, d);
  return m;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface Standing {
  playerId: string;
  score: number;
  /** Competition ranking: ties share a rank and the next rank is skipped. */
  rank: number;
}

/** SC-2 */
export function scoreboard(game: Game): Standing[] {
  const sorted = [...game.players].sort((a, b) => b.score - a.score);
  return sorted.map((p) => ({
    playerId: p.id,
    score: p.score,
    rank: sorted.findIndex((q) => q.score === p.score) + 1,
  }));
}
