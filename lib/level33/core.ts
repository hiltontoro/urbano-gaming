import { randomInt } from "crypto";
import { STANDARD_BOARD } from "./board";
import { STANDARD_CONTENT } from "./content";
import { AWARD_POINTS, MISSED_ACTIONS_TO_AUTOMATIC, ROLL_SECONDS, SCORE_FLOOR } from "./rules";
import { Level33Error } from "./types";
import type { AwardId, Deps, Game, GameResult, PlayerState, PointSource, Turn } from "./types";

export type { Deps };

/**
 * Internals shared by the turn engine (`game.ts`) and the event engine
 * (`events.ts`). Everything here mutates the Game it is given: the public
 * transitions clone first and hand that copy down.
 */

export function defaultDeps(): Deps {
  return {
    rng: () => randomInt(0, 2 ** 32) / 2 ** 32,
    board: STANDARD_BOARD,
    content: STANDARD_CONTENT,
  };
}

export function withDeps(deps?: Partial<Deps>): Deps {
  return { ...defaultDeps(), ...deps };
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A uniform pick; the rng never returns 1, the clamp is for doubles used in tests. */
export function pick<T>(items: readonly T[], rng: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))];
}

export function playerOf(game: Game, playerId: string): PlayerState {
  const player = game.players.find((p) => p.id === playerId);
  if (!player) {
    throw new Level33Error("NOT_YOUR_TURN", "unknown player");
  }
  return player;
}

/** TN-8: any action by a player brings them back from automatic. */
export function present(player: PlayerState): void {
  player.missedActions = 0;
  player.automatic = false;
}

/** TN-8: a wait that ran out counts against the player it was waiting for. */
export function countMiss(player: PlayerState): void {
  if (player.automatic) return;
  player.missedActions += 1;
  if (player.missedActions >= MISSED_ACTIONS_TO_AUTOMATIC) player.automatic = true;
}

/** SC-1, SP-7: every change is a ledger entry; a score never goes below the floor. */
export function award(
  game: Game,
  turn: Pick<Turn, "round" | "seq">,
  player: PlayerState,
  source: PointSource,
  requested: number,
  spaceId: number | null
): number {
  if (requested === 0) return 0;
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
  return applied;
}

export function newTurn(game: Game, now: number): Turn {
  return {
    seq: game.turnSeq,
    round: game.round,
    playerId: game.order[game.turnIndex],
    phase: "AWAITING_ROLL",
    deadline: game.turnTimer ? now + ROLL_SECONDS * 1000 : null,
    path: [],
    die: null,
    stepsLeft: 0,
    choice: null,
    forksDecided: 0,
    event: null,
  };
}

/**
 * SC-3: the final awards, computed from the statistics. Each adds its
 * points to every player who earned it (a tie is not broken); an award
 * nobody earned is not given. They are applied in the order they are
 * revealed, before the winner is decided.
 */
function giveAwards(game: Game): GameResult["awards"] {
  const measures: [AwardId, (p: PlayerState) => number][] = [
    ["MOST_STEPS", (p) => p.stats.totalSteps],
    ["MOST_CHALLENGES", (p) => p.stats.challengesWon],
    ["MOST_TRUTH_OR_DARE", (p) => p.stats.truthOrDare.fulfilled],
    ["MOST_DUELS", (p) => p.stats.duels.won],
  ];
  const given: GameResult["awards"] = [];
  for (const [id, measure] of measures) {
    const top = Math.max(...game.players.map(measure));
    if (top <= 0) continue;
    const winners = game.players.filter((p) => measure(p) === top);
    for (const player of winners) award(game, { round: game.rounds, seq: game.turnSeq }, player, "AWARD", AWARD_POINTS, null);
    given.push({ id, winners: winners.map((p) => p.id), points: AWARD_POINTS });
  }
  return given;
}

/** SC-3, SC-4: the awards, then most points wins; several on top is a tie and names nobody. */
export function finish(game: Game, now: number): void {
  const awards = game.options.finalAwards ? giveAwards(game) : []; // CF-4
  const top = Math.max(...game.players.map((p) => p.score));
  const winners = game.players.filter((p) => p.score === top).map((p) => p.id);
  const result: GameResult = {
    awards,
    winners,
    tie: winners.length > 1,
    scores: game.players.map((p) => ({ playerId: p.id, score: p.score })),
  };
  game.status = "FINISHED";
  game.round = game.rounds;
  game.turn = null;
  game.challenge = null;
  game.finishedAt = now;
  game.result = result;
  // VI-5: a finished game keeps nothing that was private or hidden.
  for (const player of game.players) player.private = {};
}

/** TN-9, TN-10: the next round starts, or the game ends after the last one. */
export function nextRound(game: Game, now: number): void {
  game.turnIndex = 0;
  game.round += 1;
  if (game.round > game.rounds) {
    finish(game, now);
    return;
  }
  game.colors = {};
  game.turnSeq += 1;
  game.turn = newTurn(game, now);
}
