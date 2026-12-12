import { randomInt } from "crypto";
import { STANDARD_BOARD } from "./board";
import {
  DEFAULT_ROUNDS,
  DIE_SIDES,
  MAX_PLAYERS,
  MIN_PLAYERS,
  MISSED_ACTIONS_TO_AUTOMATIC,
  ROLL_SECONDS,
  ROUND_OPTIONS,
  ROUTE_SECONDS,
  SCORE_FLOOR,
} from "./rules";
import { Level33Error } from "./types";
import type {
  Deps,
  Game,
  GameInput,
  GameResult,
  PlayerState,
  PointSource,
  Space,
  Turn,
} from "./types";

/**
 * URBANO Level 33 rules engine (Product/Level_33_Experience.md).
 *
 * Slice S1: board, turns, the die, routes, the Center, points, rounds and
 * the result. Truth or Dare, Duel, Roulette, Choice, round challenges,
 * decrees and awards arrive in later slices (two temporary seams in `Deps`
 * let the balance simulation model the first five).
 *
 * Every exported transition takes the current Game and returns a new one;
 * the input is never mutated. Time (`now`, epoch milliseconds, server
 * clock) and randomness (`deps.rng`) are always injected.
 *
 * Expiry is derived, not scheduled: an overdue wait is applied the next
 * time any transition (or `tick`) sees it, so a persistence layer must save
 * whatever Game those return.
 *
 * Replays: every command names the turn it belongs to (and, for routes,
 * the fork), so a double tap returns the state unchanged and a late tap
 * can never act on a later turn (TN-3).
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function defaultDeps(): Deps {
  return {
    rng: () => randomInt(0, 2 ** 32) / 2 ** 32,
    board: STANDARD_BOARD,
  };
}

function withDeps(deps?: Partial<Deps>): Deps {
  return { ...defaultDeps(), ...deps };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function playerOf(game: Game, playerId: string): PlayerState {
  const player = game.players.find((p) => p.id === playerId);
  if (!player) {
    throw new Level33Error("NOT_YOUR_TURN", "unknown player");
  }
  return player;
}

function newPlayer(id: string, startId: number): PlayerState {
  return {
    id,
    position: startId,
    score: 0,
    automatic: false,
    missedActions: 0,
    stats: {
      rolls: 0,
      totalSteps: 0,
      centerVisits: 0,
      centerPasses: 0,
      landed: {},
      forks: [],
      pointsBySource: { SPACE: 0, CENTER: 0, SPECIAL: 0, CHALLENGE: 0 },
    },
  };
}

function newTurn(game: Game, now: number): Turn {
  return {
    seq: game.turnSeq,
    round: game.round,
    playerId: game.order[game.turnIndex],
    phase: "AWAITING_ROLL",
    deadline: now + ROLL_SECONDS * 1000,
    die: null,
    stepsLeft: 0,
    choice: null,
    forksDecided: 0,
  };
}

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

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
  const order = shuffle(ids, rng);
  const game: Game = {
    schema: 1,
    status: "PLAYING",
    rounds,
    round: 1,
    order,
    players: order.map((id) => newPlayer(id, board.startId)),
    turnIndex: 0,
    turn: null,
    turnSeq: 1,
    ledger: [],
    createdAt: now,
    finishedAt: null,
    result: null,
  };
  game.turn = newTurn(game, now);
  return game;
}

// ---------------------------------------------------------------------------
// Points
// ---------------------------------------------------------------------------

/** SC-1, SP-7: every change is a ledger entry; a score never goes below the floor. */
function award(
  game: Game,
  turn: Turn,
  player: PlayerState,
  source: PointSource,
  requested: number,
  spaceId: number | null
): void {
  if (requested === 0) return;
  const applied = Math.max(requested, SCORE_FLOOR - player.score);
  player.score += applied;
  player.stats.pointsBySource[source] += applied;
  game.ledger.push({
    n: game.ledger.length + 1,
    round: turn.round,
    turnSeq: turn.seq,
    playerId: player.id,
    source,
    spaceId,
    requested,
    applied,
    scoreAfter: player.score,
  });
}

// ---------------------------------------------------------------------------
// Movement
// ---------------------------------------------------------------------------

function landOn(
  game: Game,
  turn: Turn,
  player: PlayerState,
  space: Space,
  endedOnCenter: boolean,
  deps: Deps
): void {
  const kind = endedOnCenter ? "CENTER" : space.kind;
  player.stats.landed[kind] = (player.stats.landed[kind] ?? 0) + 1;
  if (endedOnCenter) return;
  if (space.kind === "POINTS" || space.kind === "TRAP") {
    award(game, turn, player, "SPACE", space.points, space.id);
    return;
  }
  if (
    deps.specialPoints &&
    (space.kind === "TRUTH_OR_DARE" || space.kind === "DUEL" || space.kind === "ROULETTE" || space.kind === "CHOICE")
  ) {
    award(game, turn, player, "SPECIAL", deps.specialPoints(space.kind, deps.rng), space.id);
  }
}

/**
 * TN-5, TN-6: walks the remaining steps. At a Crossroads with steps left the
 * walk pauses until a route is chosen. Only a move that ends exactly on the
 * Center cashes its bonus, and it sends the player back to Start; a move
 * that walks through the Center gets nothing and goes on through Start.
 */
function walk(game: Game, turn: Turn, player: PlayerState, now: number, deps: Deps): void {
  const { board } = deps;
  while (turn.stepsLeft > 0) {
    const here = board.spaces[player.position];
    let nextId: number;
    if (here.next.length > 1) {
      if (turn.choice === null) {
        turn.phase = "AWAITING_ROUTE";
        turn.deadline = now + ROUTE_SECONDS * 1000;
        return;
      }
      nextId = here.next[turn.choice];
      turn.choice = null;
    } else {
      nextId = here.next[0];
    }
    player.position = nextId;
    turn.stepsLeft -= 1;
    if (nextId === board.centerId && turn.stepsLeft > 0) {
      player.stats.centerPasses += 1;
    }
  }
  const endedOnCenter = player.position === board.centerId;
  if (endedOnCenter) {
    award(game, turn, player, "CENTER", board.centerBonus, board.centerId);
    player.stats.centerVisits += 1;
    player.position = board.startId;
  }
  landOn(game, turn, player, board.spaces[player.position], endedOnCenter, deps);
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
// Turn flow
// ---------------------------------------------------------------------------

function endTurn(game: Game, turn: Turn, now: number, deps: Deps): void {
  game.turnIndex += 1;
  if (game.turnIndex >= game.order.length) {
    if (deps.roundPoints) {
      const points = deps.roundPoints(game, game.round, deps.rng);
      for (const player of game.players) {
        award(game, turn, player, "CHALLENGE", points[player.id] ?? 0, null);
      }
    }
    game.turnIndex = 0;
    game.round += 1;
  }
  if (game.round > game.rounds) {
    finish(game, now);
    return;
  }
  game.turnSeq += 1;
  game.turn = newTurn(game, now);
}

/** SC-4: most points wins; several on top is a tie and names nobody. */
function finish(game: Game, now: number): void {
  const top = Math.max(...game.players.map((p) => p.score));
  const winners = game.players.filter((p) => p.score === top).map((p) => p.id);
  const result: GameResult = {
    winners,
    tie: winners.length > 1,
    scores: game.players.map((p) => ({ playerId: p.id, score: p.score })),
  };
  game.status = "FINISHED";
  game.round = game.rounds;
  game.turn = null;
  game.finishedAt = now;
  game.result = result;
}

/**
 * TN-4, TN-5, TN-8: applies every overdue wait, and plays at once for
 * automatic players (while at least one person is still playing).
 */
function settle(game: Game, now: number, deps: Deps): void {
  let guard = game.rounds * game.players.length * 4 + 16;
  while (game.status === "PLAYING" && game.turn && guard > 0) {
    guard -= 1;
    const turn = game.turn;
    const player = playerOf(game, turn.playerId);
    const someonePlays = game.players.some((p) => !p.automatic);
    const overdue = now >= turn.deadline;
    if (!overdue && !(player.automatic && someonePlays)) break;
    if (overdue && !player.automatic) {
      player.missedActions += 1;
      if (player.missedActions >= MISSED_ACTIONS_TO_AUTOMATIC) player.automatic = true;
    }
    if (turn.phase === "AWAITING_ROLL") {
      performRoll(game, turn, player, now, deps);
    } else {
      performRoute(game, turn, player, 0, true, now, deps);
    }
  }
}

function present(player: PlayerState): void {
  player.missedActions = 0;
  player.automatic = false;
}

function prepare(game: Game, now: number, deps: Deps): Game {
  const m = clone(game);
  settle(m, now, deps);
  return m;
}

// ---------------------------------------------------------------------------
// Commands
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

function requireTurn(m: Game, actorId: string, turnSeq: number): Turn {
  if (m.status === "FINISHED" || !m.turn) throw new Level33Error("GAME_FINISHED");
  if (turnSeq !== m.turn.seq) throw new Level33Error("STALE_TURN");
  if (actorId !== m.turn.playerId) throw new Level33Error("NOT_YOUR_TURN");
  return m.turn;
}

/** TN-1, TN-2, TN-3: the player in turn rolls; the die is drawn now, by the server. */
export function roll(
  game: Game,
  actorId: string,
  turnSeq: number,
  now: number,
  deps?: Partial<Deps>
): Game {
  const d = withDeps(deps);
  const m = prepare(game, now, d);
  if (m.status === "FINISHED" && turnSeq === m.turnSeq && m.players.some((p) => p.id === actorId)) {
    return m; // replay of the roll that ended the game
  }
  const turn = requireTurn(m, actorId, turnSeq);
  if (turn.phase !== "AWAITING_ROLL") return m; // replay of Roll
  const player = playerOf(m, actorId);
  present(player);
  performRoll(m, turn, player, now, d);
  settle(m, now, d);
  return m;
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
  const d = withDeps(deps);
  const m = prepare(game, now, d);
  if (m.status === "FINISHED" && turnSeq === m.turnSeq && m.players.some((p) => p.id === actorId)) {
    return m;
  }
  const turn = requireTurn(m, actorId, turnSeq);
  if (forkNumber < turn.forksDecided) return m; // replay of a choice already taken
  if (turn.phase !== "AWAITING_ROUTE" || forkNumber !== turn.forksDecided) {
    throw new Level33Error("WRONG_PHASE", "there is no route to choose now");
  }
  const player = playerOf(m, actorId);
  const here = d.board.spaces[player.position];
  if (!Number.isInteger(routeIndex) || routeIndex < 0 || routeIndex >= here.next.length) {
    throw new Level33Error("BAD_ROUTE");
  }
  present(player);
  performRoute(m, turn, player, routeIndex, false, now, d);
  settle(m, now, d);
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
