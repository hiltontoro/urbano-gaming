import { award, nextRound, pick } from "./core";
import { DECREE_EVERY_ROUNDS } from "./rules";
import { Level33Error } from "./types";
import type { DecreeCriterion, DecreeDef, Deps, Game } from "./types";

/**
 * URBANO Level 33 — the AI's decrees (Product/Level_33_Experience.md
 * section 11A).
 *
 * "The AI" is a character: a decree is drawn from an authored list by the
 * server's random generator and applied by the fixed rules below. Nothing
 * here calls a model or generates anything (ST-4).
 *
 * A decree happens at once: there is nothing to tap, the screen shows it
 * and the game goes on (AI-4).
 */

/** AI-3: who a criterion the server can judge falls on. Ties all count. */
export function decreeTargets(game: Game, criterion: DecreeCriterion): string[] {
  const players = game.players;
  const best = (value: (id: string) => number, lowest = false): string[] => {
    const values = players.map((p) => value(p.id));
    const edge = lowest ? Math.min(...values) : Math.max(...values);
    return players.filter((p) => value(p.id) === edge).map((p) => p.id);
  };
  const scoreOf = (id: string) => players.find((p) => p.id === id)!.score;
  switch (criterion) {
    case "LAST_PLACE":
      return best(scoreOf, true);
    case "LEADER":
      return best(scoreOf);
    case "MOST_CENTER": {
      const visits = (id: string) => players.find((p) => p.id === id)!.stats.centerVisits;
      return players.some((p) => p.stats.centerVisits > 0) ? best(visits) : [];
    }
    case "LAST_CHALLENGE_WINNER": {
      const points = game.lastChallenge?.round === game.round ? game.lastChallenge.points : {};
      const top = Math.max(0, ...Object.values(points));
      return top > 0 ? players.filter((p) => points[p.id] === top).map((p) => p.id) : [];
    }
    case "FIRST_IN_ORDER":
      return [game.order[0]];
    case "LAST_IN_ORDER":
      return [game.order[game.order.length - 1]];
    case "TABLE":
      return []; // AI-4: only the people in the room can tell
  }
}

function draw(game: Game, deps: Deps, only?: (def: DecreeDef) => boolean): DecreeDef | null {
  // AD-2: adult decrees only in adult mode
  const eligible = deps.content.decrees.filter((def) => (!def.adult || game.adultMode) && (only ? only(def) : true));
  if (eligible.length === 0) return null;
  let unused = eligible.filter((def) => !game.usedDecrees.includes(def.id));
  if (unused.length === 0) {
    const ids = new Set(eligible.map((def) => def.id));
    game.usedDecrees = game.usedDecrees.filter((id) => !ids.has(id));
    unused = eligible;
  }
  const def = pick(unused, deps.rng);
  game.usedDecrees.push(def.id);
  return def;
}

function issue(game: Game, def: DecreeDef, replaced: number): void {
  const targets = decreeTargets(game, def.criterion);
  const points: Record<string, number> = {};
  for (const id of targets) {
    const player = game.players.find((p) => p.id === id)!;
    points[id] = award(game, { round: game.round, seq: game.turnSeq }, player, "DECREE", def.points, null);
  }
  game.lastDecree = { round: game.round, id: def.id, criterion: def.criterion, adult: def.adult, targets, points, replaced };
}

/** AI-5: after the challenge of rounds 3, 6, 9, 12 and 15 the AI issues a decree; then the next round starts. */
export function afterChallenge(game: Game, now: number, deps: Deps): void {
  if (game.round % DECREE_EVERY_ROUNDS === 0) {
    const def = draw(game, deps);
    if (def) issue(game, def, 0);
  }
  nextRound(game, now);
}

/**
 * AI-6: the host replaces the decree just issued. Only a decree of the
 * table can be replaced (it gave no points, so there is nothing to undo),
 * and by another of the table. `replaced` is the decree's own count, so a
 * repeated tap replaces once.
 */
export function applyDecreeReplacement(game: Game, round: number, replaced: number, deps: Deps): void {
  const last = game.lastDecree;
  if (!last || last.round !== round) throw new Level33Error("WRONG_PHASE", "there is no decree of that round");
  if (replaced < last.replaced) return; // replay
  if (replaced !== last.replaced || last.criterion !== "TABLE") {
    throw new Level33Error("WRONG_PHASE", "that decree cannot be replaced");
  }
  const def = draw(game, deps, (d) => d.criterion === "TABLE");
  if (!def) return;
  const at = last.round;
  issue(game, def, last.replaced + 1);
  game.lastDecree = { ...(game.lastDecree as NonNullable<Game["lastDecree"]>), round: at };
}
