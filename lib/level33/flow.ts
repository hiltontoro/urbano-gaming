import { openChallenge } from "./challenges";
import { newTurn } from "./core";
import type { Deps, Game, Turn } from "./types";

/**
 * TN-9: passes the turn. When every player has had theirs, the round is
 * over and its challenge opens (or, when none can be played, the next
 * round starts at once).
 */
export function endTurn(game: Game, turn: Turn, now: number, deps: Deps): void {
  turn.event = null;
  game.turnIndex += 1;
  if (game.turnIndex < game.order.length) {
    game.turnSeq += 1;
    game.turn = newTurn(game, now);
    return;
  }
  game.turn = null;
  openChallenge(game, now, deps);
}
