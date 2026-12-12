import { randomInt } from "crypto";
import { STANDARD_BOARD } from "./board";
import { STANDARD_CONTENT } from "./content";
import { MISSED_ACTIONS_TO_AUTOMATIC, ROLL_SECONDS, SCORE_FLOOR } from "./rules";
import { Level33Error } from "./types";
import type { Deps, Game, GameResult, PlayerState, PointSource, Turn } from "./types";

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
  turn: Turn,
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
    deadline: now + ROLL_SECONDS * 1000,
    die: null,
    stepsLeft: 0,
    choice: null,
    forksDecided: 0,
    event: null,
  };
}

/** SC-4: most points wins; several on top is a tie and names nobody. */
export function finish(game: Game, now: number): void {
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
  // VI-5: a finished game keeps nothing that was private or hidden.
  for (const player of game.players) player.private = {};
}

/** TN-9, TN-10: passes the turn; closes the round and the game when due. */
export function endTurn(game: Game, turn: Turn, now: number, deps: Deps): void {
  turn.event = null;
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
