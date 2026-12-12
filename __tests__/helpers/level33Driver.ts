import { duelKey } from "../../lib/level33/events";
import {
  answerDuel,
  chooseOption,
  chooseRoute,
  chooseTruthOrDare,
  finishTruthOrDare,
  roll,
  stopRoulette,
  voteTruthOrDare,
} from "../../lib/level33/game";
import type { Deps, Game } from "../../lib/level33/types";

/**
 * Test driver for Level 33: closes whatever is open with plain, fixed
 * decisions, so a test about something else can play through any space.
 *
 * Truth or Dare: Truth, Done, everybody votes fulfilled. Duel: both answer
 * right. Roulette: stopped at once. Choice: the first option. Route: the
 * ring.
 */
export function closeEvent(game: Game, now: number, deps?: Partial<Deps>): { game: Game; now: number } {
  let g = game;
  let t = now;
  const seq = g.turn?.seq;
  let guard = 200;
  while (g.status === "PLAYING" && g.turn && g.turn.seq === seq && g.turn.phase === "EVENT" && g.turn.event && guard > 0) {
    guard -= 1;
    const event = g.turn.event;
    const actor = g.turn.playerId;
    t += 10;
    if (event.kind === "TRUTH_OR_DARE") {
      if (event.step === "CHOOSE") g = chooseTruthOrDare(g, actor, seq as number, "TRUTH", t, deps);
      else if (event.step === "PERFORM") g = finishTruthOrDare(g, actor, seq as number, "DONE", t, deps);
      else g = voteTruthOrDare(g, event.voters.find((id) => !event.voted.includes(id)) as string, seq as number, true, t, deps);
    } else if (event.kind === "DUEL") {
      t = Math.max(t, event.openedAt + 10);
      const index = event.index;
      const key = duelKey(event.questions[index]);
      g = answerDuel(g, actor, seq as number, index, key, t, deps);
      g = answerDuel(g, event.opponentId, seq as number, index, key, t + 1, deps);
      t += 1;
    } else if (event.kind === "ROULETTE") {
      g = stopRoulette(g, actor, seq as number, t, t, deps);
    } else {
      g = chooseOption(g, actor, seq as number, 0, t, deps);
    }
  }
  return { game: g, now: t };
}

/** Plays one whole turn of whoever is in turn: roll, stay on the ring at a fork, close any event. */
export function playTurn(game: Game, now: number, deps?: Partial<Deps>): { game: Game; now: number } {
  let g = game;
  let t = now + 10;
  const turn = g.turn;
  if (!turn) return { game: g, now: t };
  const seq = turn.seq;
  if (turn.phase === "AWAITING_ROLL") g = roll(g, turn.playerId, seq, t, deps);
  let guard = 20;
  while (g.status === "PLAYING" && g.turn && g.turn.seq === seq && guard > 0) {
    guard -= 1;
    t += 10;
    if (g.turn.phase === "AWAITING_ROUTE") {
      g = chooseRoute(g, g.turn.playerId, seq, g.turn.forksDecided, 0, t, deps);
    } else if (g.turn.phase === "EVENT") {
      const closed = closeEvent(g, t, deps);
      g = closed.game;
      t = closed.now;
    } else {
      break;
    }
  }
  return { game: g, now: t };
}

/** Plays whole turns until the game ends. */
export function playToEnd(game: Game, now: number, deps?: Partial<Deps>): { game: Game; now: number } {
  let g = game;
  let t = now;
  let guard = 2000;
  while (g.status === "PLAYING" && guard > 0) {
    guard -= 1;
    const played = playTurn(g, t, deps);
    g = played.game;
    t = played.now;
  }
  return { game: g, now: t };
}
