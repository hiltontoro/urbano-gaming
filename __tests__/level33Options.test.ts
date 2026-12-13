import { describe, expect, it } from "vitest";

import { duelKey } from "../lib/level33/arithmetic";
import { STANDARD_CONTENT } from "../lib/level33/content";
import { answerDuel, chooseDuelOpponent, chooseTruthOrDare, createGame, roll, tick } from "../lib/level33/game";
import { projectGame } from "../lib/level33/projection";
import { Level33Error } from "../lib/level33/types";
import type { DuelEvent, Game, GameInput } from "../lib/level33/types";
import { playToEnd } from "./helpers/level33Driver";

/**
 * URBANO Level 33: what the host chooses when creating a game (section 4):
 * how daring the cards are, whether the final awards are given, and duels
 * that steal points.
 */

const T0 = 1_800_000_000_000;
const OPEN = T0 + 1000;
const face = (n: number) => (n - 1) / 6 + 0.01;

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(Level33Error);
  expect((thrown as Level33Error).code).toBe(code);
}

function start(ids: string[], options: Partial<GameInput> = {}): Game {
  return createGame({ playerIds: ids, rounds: 5, roundChallenges: false, ...options }, T0, { rng: () => 0.9999 });
}

/** The player in turn is put one step before `spaceId` and rolls a 1. */
function landOn(game: Game, spaceId: number, after: number[] = [], scores: Record<string, number> = {}): Game {
  const g = JSON.parse(JSON.stringify(game)) as Game;
  const turn = g.turn!;
  g.players.find((p) => p.id === turn.playerId)!.position = spaceId - 1;
  for (const p of g.players) if (scores[p.id] !== undefined) p.score = scores[p.id];
  const values = [face(1), ...after];
  let i = 0;
  return roll(g, turn.playerId, turn.seq, OPEN, { rng: () => (i < values.length ? values[i++] : 0) });
}

describe("the options of a game (section 4)", () => {
  it("default to a middle level of spice, awards on and stealing duels", () => {
    expect(start(["a", "b"]).options).toEqual({ spice: 2, finalAwards: true, stealDuels: true });
    expect(start(["a", "b"], { spice: 3, finalAwards: false, stealDuels: false }).options).toEqual({ spice: 3, finalAwards: false, stealDuels: false });
  });

  it("reject a spice level that does not exist", () => {
    for (const bad of [0, 4, 1.5]) expectCode(() => start(["a", "b"], { spice: bad }), "BAD_CONFIG");
  });

  it("reach every phone", () => {
    const view = projectGame(start(["a", "b"], { spice: 1, stealDuels: true }), "a", T0);
    expect(view.options).toEqual({ spice: 1, finalAwards: true, stealDuels: true });
  });
});

describe("how daring the cards are (CF-3)", () => {
  const spiceOf = (id: string) => STANDARD_CONTENT.truthOrDare.find((c) => c.id === id)!.spice;

  function drawn(level: number, kind: "TRUTH" | "DARE", adultMode = false): Set<number> {
    const levels = new Set<number>();
    for (let i = 0; i < 40; i += 1) {
      const g = chooseTruthOrDare(landOn(start(["a", "b", "c"], { spice: level, adultMode }), 2), "a", 1, kind, OPEN + 500, { rng: () => i / 40 });
      levels.add(spiceOf((g.turn!.event as { cardId: string }).cardId));
    }
    return levels;
  }

  it("never draws a card above the level the host chose", () => {
    expect([...drawn(1, "TRUTH")]).toEqual([1]);
    expect([...drawn(1, "DARE")]).toEqual([1]);
    expect([...drawn(2, "DARE")].sort()).toEqual([1, 2]);
    expect([...drawn(3, "TRUTH")].sort()).toEqual([1, 2, 3]);
  });

  it("applies to adult cards too", () => {
    expect([...drawn(1, "DARE", true)]).toEqual([1]);
  });

  it("has cards at every level for both kinds, so the mildest game never runs dry", () => {
    for (const kind of ["TRUTH", "DARE"]) {
      for (const level of [1, 2, 3]) {
        expect(STANDARD_CONTENT.truthOrDare.filter((c) => c.kind === kind && !c.adult && c.spice === level).length, `${kind} ${level}`).toBeGreaterThanOrEqual(5);
      }
    }
  });
});

describe("final awards on or off (CF-4)", () => {
  const play = (finalAwards: boolean) => playToEnd(start(["a", "b", "c"], { finalAwards }), T0, { rng: () => face(3) }).game;

  it("gives them when on and nothing when off", () => {
    const on = play(true);
    expect(on.result!.awards.length).toBeGreaterThan(0);
    expect(on.ledger.some((e) => e.source === "AWARD")).toBe(true);
    const off = play(false);
    expect(off.result!.awards).toEqual([]);
    expect(off.ledger.some((e) => e.source === "AWARD")).toBe(false);
    expect(off.players.every((p) => p.stats.pointsBySource.AWARD === 0)).toBe(true);
  });
});

describe("duels that steal points (CF-5)", () => {
  const steal = (ids = ["a", "b", "c"]) => start(ids, { stealDuels: true });
  const READY = OPEN + 2000 + 5000;

  function duelAgainst(opponent: string, scores: Record<string, number>): Game {
    const chosen = chooseDuelOpponent(landOn(steal(), 5, [], scores), "a", 1, opponent, OPEN + 2000);
    expect(chosen.turn!.event).toMatchObject({ kind: "DUEL", steal: true, opponentId: opponent, openedAt: READY });
    return chosen;
  }

  /** `rightA` and `rightB`: how many of the three questions each gets right. */
  function fight(g: Game, opponent: string, rightA: number, rightB: number): Game {
    let m = g;
    for (let i = 0; i < 3 && m.turn?.seq === 1; i += 1) {
      const event = m.turn!.event as DuelEvent;
      const key = duelKey(event.questions[i]);
      m = answerDuel(m, "a", 1, i, i < rightA ? key : key + 1, event.openedAt + 1000);
      m = answerDuel(m, opponent, 1, i, i < rightB ? key : key + 1, event.openedAt + 1500);
    }
    return m;
  }
  const scoreOf = (g: Game, id: string) => g.players.find((p) => p.id === id)!.score;

  it("can be turned off: then the opponent is drawn and nobody takes anything", () => {
    const g = landOn(start(["a", "b", "c"], { stealDuels: false }), 5);
    expect(g.turn!.event).toMatchObject({ kind: "DUEL", steal: false });
  });

  it("lets the player in turn choose the opponent, within fifteen seconds", () => {
    const g = landOn(steal(), 5);
    expect(g.turn).toMatchObject({ phase: "EVENT", deadline: OPEN + 15_000 });
    expect(g.turn!.event).toEqual({ kind: "DUEL_CHOICE", candidates: ["b", "c"] });
    const chosen = chooseDuelOpponent(g, "a", 1, "c", OPEN + 2000);
    expect(chosen.turn!.event).toMatchObject({ kind: "DUEL", steal: true, opponentId: "c" });
    expect(chosen.players[0].lastDuelOpponentId).toBe("c");
    expect(chooseDuelOpponent(chosen, "a", 1, "b", OPEN + 2500)).toEqual(chosen); // a repeated tap changes nothing
  });

  it("only offers who may be dueled: nobody automatic, not the same one twice in a row, never oneself", () => {
    const g0 = steal();
    g0.players[0].lastDuelOpponentId = "b";
    const g = landOn(g0, 5);
    expect(g.turn!.event).toEqual({ kind: "DUEL_CHOICE", candidates: ["c"] });
    for (const bad of ["b", "a", "zed"]) expectCode(() => chooseDuelOpponent(g, "a", 1, bad, OPEN + 2000), "BAD_INPUT");
    expectCode(() => chooseDuelOpponent(g, "c", 1, "c", OPEN + 2000), "NOT_YOUR_TURN");
    const absent = steal();
    absent.players[2].automatic = true;
    expect(landOn(absent, 5).turn!.event).toEqual({ kind: "DUEL_CHOICE", candidates: ["b"] });
  });

  it("draws the opponent when the player does not choose in time, and counts a miss", () => {
    const g = tick(landOn(steal(), 5), OPEN + 15_000, { rng: () => 0.99 });
    expect(g.turn!.event).toMatchObject({ kind: "DUEL", steal: true, opponentId: "c" });
    expect(g.players[0].missedActions).toBe(1);
  });

  it("moves five points from the loser to the winner", () => {
    const won = fight(duelAgainst("b", { a: 10, b: 10 }), "b", 3, 1);
    expect(won.lastEvent).toMatchObject({ kind: "DUEL", outcome: "WON", steal: true, opponentId: "b", points: { player: 5, opponent: -5 } });
    expect([scoreOf(won, "a"), scoreOf(won, "b")]).toEqual([15, 5]);
    const lost = fight(duelAgainst("b", { a: 10, b: 10 }), "b", 0, 2);
    expect(lost.lastEvent).toMatchObject({ outcome: "LOST", points: { player: -5, opponent: 5 } });
    expect([scoreOf(lost, "a"), scoreOf(lost, "b")]).toEqual([5, 15]);
  });

  it("never takes more than the loser has, and the winner gets exactly that", () => {
    const g = fight(duelAgainst("c", { a: 10, c: 2 }), "c", 3, 0);
    expect(g.lastEvent).toMatchObject({ points: { player: 2, opponent: -2 } });
    expect([scoreOf(g, "a"), scoreOf(g, "c")]).toEqual([12, 0]);
    const broke = fight(duelAgainst("c", { a: 10, c: 0 }), "c", 3, 0);
    expect(broke.lastEvent).toMatchObject({ points: { player: 0, opponent: 0 } });
    // points are moved, never created: the table's total is the same
    const total = (m: Game) => m.players.reduce((sum, p) => sum + p.score, 0);
    expect(total(g)).toBe(12);
  });

  it("moves nothing on a draw", () => {
    let m = duelAgainst("b", { a: 10, b: 10 });
    for (let i = 0; i < 3; i += 1) {
      const event = m.turn!.event as DuelEvent;
      const key = duelKey(event.questions[i]);
      m = answerDuel(m, "a", 1, i, key, event.openedAt + 1000);
      m = answerDuel(m, "b", 1, i, key, event.openedAt + 1000);
    }
    expect(m.lastEvent).toMatchObject({ outcome: "DRAW", steal: true, points: { player: 0, opponent: 0 } });
    expect([scoreOf(m, "a"), scoreOf(m, "b")]).toEqual([10, 10]);
  });

  it("plays whole games with it on", () => {
    const g = playToEnd(createGame({ playerIds: ["a", "b", "c", "d"], rounds: 5, stealDuels: true }, T0, { rng: () => 0.9999 }), T0, { rng: () => face(5) }).game;
    expect(g.status).toBe("FINISHED");
    expect(JSON.stringify(g)).not.toContain('"secret"');
  });
});
