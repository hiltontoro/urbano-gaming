import { describe, expect, it } from "vitest";

import { STANDARD_BOARD, STANDARD_PARAMS, buildBoard } from "../lib/level33/board";
import { chooseRoute, createGame, markPresent, roll, scoreboard, tick } from "../lib/level33/game";
import { Level33Error } from "../lib/level33/types";
import { DEFAULT_BOTS, playEvent, seededRng } from "../lib/level33/simulation";
import type { Deps, Game } from "../lib/level33/types";
import { playToEnd, playTurn } from "./helpers/level33Driver";

const T0 = 1_800_000_000_000;
const ROLL_MS = 20_000;
const ROUTE_MS = 15_000;

/** rng value that makes the die show `face` (1 to 6). */
function face(n: number): number {
  return (n - 1) / 6 + 0.01;
}

/** Identity shuffle: Fisher-Yates always picks the last slot. */
const IDENTITY = () => 0.9999;

function scripted(values: number[]): Pick<Deps, "rng"> {
  let i = 0;
  return { rng: () => (i < values.length ? values[i++] : 0) };
}

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, `expected ${code}`).toBeInstanceOf(Level33Error);
  expect((thrown as Level33Error).code).toBe(code);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value as object).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function start(ids: string[], rounds = 5): Game {
  return createGame({ playerIds: ids, rounds }, T0, { rng: IDENTITY });
}

function rollNow(game: Game, die: number, now = T0 + 1000): Game {
  const turn = game.turn!;
  return roll(game, turn.playerId, turn.seq, now, scripted([face(die)]));
}

function place(game: Game, playerId: string, position: number, score?: number): Game {
  const m = JSON.parse(JSON.stringify(game)) as Game;
  const p = m.players.find((q) => q.id === playerId)!;
  p.position = position;
  if (score !== undefined) p.score = score;
  return m;
}

describe("createGame (CF-2, RM-3)", () => {
  it("starts everybody at Start with 0 points and fixes the order", () => {
    const game = start(["a", "b", "c"]);
    expect(game.status).toBe("PLAYING");
    expect(game.order).toEqual(["a", "b", "c"]);
    expect(game.players.every((p) => p.position === STANDARD_BOARD.startId && p.score === 0)).toBe(true);
    expect(game.turn).toMatchObject({ seq: 1, round: 1, playerId: "a", phase: "AWAITING_ROLL", die: null });
    expect(game.turn!.deadline).toBe(T0 + ROLL_MS);
  });

  it("draws the order at random but reproducibly from the rng", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const one = createGame({ playerIds: ids }, T0, { rng: () => 0.1 });
    const two = createGame({ playerIds: ids }, T0, { rng: () => 0.1 });
    const other = createGame({ playerIds: ids }, T0, { rng: () => 0.7 });
    expect(one.order).toEqual(two.order);
    expect([...one.order].sort()).toEqual(ids);
    expect(other.order).not.toEqual(one.order);
  });

  it("rejects bad configurations", () => {
    expectCode(() => createGame({ playerIds: ["a"] }, T0), "BAD_CONFIG");
    expectCode(() => createGame({ playerIds: Array.from({ length: 13 }, (_, i) => `p${i}`) }, T0), "BAD_CONFIG");
    expectCode(() => createGame({ playerIds: ["a", "a"] }, T0), "BAD_CONFIG");
    expectCode(() => createGame({ playerIds: ["a", ""] }, T0), "BAD_CONFIG");
    expectCode(() => createGame({ playerIds: ["a", "b"], rounds: 7 }, T0), "BAD_CONFIG");
    expect(createGame({ playerIds: ["a", "b"] }, T0).rounds).toBe(10);
    for (const rounds of [5, 10, 15]) {
      expect(createGame({ playerIds: ["a", "b"], rounds }, T0).rounds).toBe(rounds);
    }
  });
});

describe("the die (TN-2)", () => {
  it("is drawn at the moment of the roll, never in advance", () => {
    const game = start(["a", "b"]);
    expect(game.turn!.die).toBeNull();
    const low = rollNow(game, 1);
    const high = rollNow(game, 6);
    expect(low.players[0].stats.totalSteps).toBe(1);
    expect(high.players[0].stats.totalSteps).toBe(6);
  });

  it("maps the rng range onto faces 1 to 6", () => {
    const game = start(["a", "b"]);
    for (const [u, expected] of [[0, 1], [0.1666, 1], [0.17, 2], [0.5, 4], [0.9999, 6]] as const) {
      const next = roll(game, "a", 1, T0 + 1, { rng: () => u });
      expect(next.players[0].stats.totalSteps).toBe(expected);
    }
  });
});

describe("movement and points (TN-6, SC-1, SP-7)", () => {
  it("moves along the ring, applies the space and passes the turn", () => {
    const next = rollNow(start(["a", "b"]), 1);
    expect(next.players[0]).toMatchObject({ position: 1, score: 1 });
    expect(next.ledger).toEqual([
      { n: 1, round: 1, turnSeq: 1, playerId: "a", source: "SPACE", spaceId: 1, requested: 1, applied: 1, scoreAfter: 1 },
    ]);
    expect(next.turn).toMatchObject({ seq: 2, playerId: "b", phase: "AWAITING_ROLL" });
    expect(next.turn!.deadline).toBe(T0 + 1000 + ROLL_MS);
  });

  it("keeps the turn open when the space is interactive (TN-7)", () => {
    const next = rollNow(start(["a", "b"]), 2); // space 2: Truth or Dare
    expect(next.players[0]).toMatchObject({ position: 2, score: 0 });
    expect(next.ledger).toEqual([]);
    expect(next.players[0].stats.landed).toEqual({ TRUTH_OR_DARE: 1 });
    expect(next.turn).toMatchObject({ seq: 1, playerId: "a", phase: "EVENT" });
    expect(next.turn!.event).toMatchObject({ kind: "TRUTH_OR_DARE", step: "CHOOSE" });
  });

  it("never lets a score go below zero, yet keeps the ledger honest", () => {
    const next = rollNow(place(start(["a", "b"]), "a", 12), 1); // space 13: -1
    expect(next.players[0]).toMatchObject({ position: 13, score: 0 });
    expect(next.ledger[0]).toMatchObject({ requested: -1, applied: 0, scoreAfter: 0 });
    const withScore = rollNow(place(start(["a", "b"]), "a", 12, 3), 1);
    expect(withScore.players[0].score).toBe(2);
    expect(withScore.ledger[0]).toMatchObject({ requested: -1, applied: -1, scoreAfter: 2 });
  });

  it("clips a big loss to what the player has", () => {
    const g = place(start(["a", "b"]), "a", 9, 1); // next is space 10: -2
    const next = rollNow(g, 1);
    expect(next.players[0]).toMatchObject({ position: 10, score: 0 });
    expect(next.ledger[0]).toMatchObject({ requested: -2, applied: -1, scoreAfter: 0 });
  });

  it("wraps from the last ring space to Start without giving anything", () => {
    const next = rollNow(place(start(["a", "b"]), "a", 23, 5), 1);
    expect(next.players[0]).toMatchObject({ position: 0, score: 5 });
    expect(next.ledger).toEqual([]);
  });
});

describe("trap spaces (SP-8)", () => {
  // A board with one trap of 5 on space 1 and another of 5 on space 2.
  const board = buildBoard({ ...STANDARD_PARAMS, ring: STANDARD_PARAMS.ring.map((t, i) => (i === 1 || i === 2 ? "!5" : t)) });
  const on = (die: number): Partial<Deps> => ({ rng: () => face(die), board });

  it("takes its points from whoever ends a move on it, through the ledger", () => {
    const next = roll(place(start(["a", "b"]), "a", 0, 12), "a", 1, T0 + 100, on(1));
    expect(next.players[0]).toMatchObject({ position: 1, score: 7 });
    expect(next.ledger).toEqual([
      { n: 1, round: 1, turnSeq: 1, playerId: "a", source: "SPACE", spaceId: 1, requested: -5, applied: -5, scoreAfter: 7 },
    ]);
    expect(next.players[0].stats.landed).toEqual({ TRAP: 1 });
  });

  it("takes nothing from a move that only walks over it", () => {
    const next = roll(place(start(["a", "b"]), "a", 0, 12), "a", 1, T0 + 100, on(3)); // over 1 and 2, ends on 3
    expect(next.players[0].position).toBe(3);
    expect(next.ledger.filter((e) => e.spaceId === 1 || e.spaceId === 2)).toEqual([]);
    expect(next.players[0].stats.landed.TRAP).toBeUndefined();
  });

  it("cannot take more than the player has", () => {
    const next = roll(place(start(["a", "b"]), "a", 0, 2), "a", 1, T0 + 100, on(2));
    expect(next.players[0]).toMatchObject({ position: 2, score: 0 });
    expect(next.ledger[0]).toMatchObject({ requested: -5, applied: -2, scoreAfter: 0 });
  });
});

describe("the Center (SP-6, TN-6)", () => {
  const BONUS = STANDARD_BOARD.centerBonus;

  it("pays its bonus and sends the player to Start when the move ends exactly on it", () => {
    const next = rollNow(place(start(["a", "b"]), "a", 27), 1);
    expect(next.players[0]).toMatchObject({ position: 0, score: BONUS });
    expect(next.players[0].stats).toMatchObject({ centerVisits: 1, centerPasses: 0 });
    expect(next.players[0].stats.landed).toEqual({ CENTER: 1 });
    expect(next.ledger).toHaveLength(1);
    expect(next.ledger[0]).toMatchObject({ source: "CENTER", spaceId: 32, applied: BONUS });
  });

  it("pays it from farther away too, when the die is exactly the distance", () => {
    for (const [from, die] of [[26, 2], [25, 3], [24, 4], [31, 1], [28, 4]] as const) {
      const next = rollNow(place(start(["a", "b"]), "a", from), die);
      expect(next.players[0], `from ${from} with a ${die}`).toMatchObject({ position: 0, score: BONUS });
    }
  });

  it("pays nothing to a move that walks through it, which goes on through Start", () => {
    // 26 -> 27 (1), Center (2), Start (3), 1 (4), 2 (5): ends on space 2 (Truth or Dare, no effect yet)
    const next = rollNow(place(start(["a", "b"]), "a", 26), 5);
    expect(next.players[0]).toMatchObject({ position: 2, score: 0 });
    expect(next.players[0].stats).toMatchObject({ centerVisits: 0, centerPasses: 1 });
    expect(next.ledger.filter((e) => e.source === "CENTER")).toEqual([]);
  });

  it("pays nothing when the move ends on Start right after the Center", () => {
    const next = rollNow(place(start(["a", "b"]), "a", 27), 2);
    expect(next.players[0]).toMatchObject({ position: 0, score: 0 });
    expect(next.players[0].stats).toMatchObject({ centerVisits: 0, centerPasses: 1 });
    expect(next.players[0].stats.landed).toEqual({ START: 1 });
  });

  it("is reached from the fork only by a roll that leaves exactly five steps", () => {
    for (const die of [1, 2, 3, 4, 5, 6]) {
      const paused = rollNow(place(start(["a", "b"]), "a", 7, 0), die + 1 > 6 ? 6 : die + 1);
      if (!paused.turn || paused.turn.playerId !== "a" || paused.turn.phase !== "AWAITING_ROUTE") continue;
      const steps = paused.turn.stepsLeft;
      const done = chooseRoute(paused, "a", 1, 0, 1, T0 + 2000);
      expect(done.players[0].stats.centerVisits, `${steps} steps from the fork`).toBe(steps === 5 ? 1 : 0);
    }
  });
});

describe("round points seam (temporary, for the balance simulation)", () => {
  it("adds them once at the end of every round, through the ledger", () => {
    const calls: number[] = [];
    const deps = (die: number): Partial<Deps> => ({
      rng: () => face(die),
      roundPoints: (_game, round) => {
        calls.push(round);
        return { a: 10, b: 3 };
      },
    });
    let g = start(["a", "b"], 5);
    g = roll(g, "a", 1, T0 + 100, deps(1)); // space 1: +1
    expect(calls).toEqual([]);
    expect(g.players.map((p) => p.score)).toEqual([1, 0]);
    g = roll(g, "b", 2, T0 + 200, deps(1));
    expect(calls).toEqual([1]);
    expect(g.players.map((p) => p.score)).toEqual([11, 4]);
    expect(g.ledger.map((e) => [e.playerId, e.source, e.spaceId, e.applied, e.round])).toEqual([
      ["a", "SPACE", 1, 1, 1],
      ["b", "SPACE", 1, 1, 1],
      ["a", "CHALLENGE", null, 10, 1],
      ["b", "CHALLENGE", null, 3, 1],
    ]);
    expect(g.players[0].stats.pointsBySource.CHALLENGE).toBe(10);
    expect(g.turn).toMatchObject({ round: 2, playerId: "a" });
  });

  it("also pays the last round, before the result is decided", () => {
    let g = start(["a", "b"], 5);
    let now = T0;
    while (g.status === "PLAYING") {
      now += 100;
      const turn = g.turn!;
      // a 3 every turn: spaces 3, 6, 9, 12, 15, none of them interactive
      const deps: Partial<Deps> = { rng: () => face(3), roundPoints: () => ({ b: 1 }) };
      g =
        turn.phase === "AWAITING_ROLL"
          ? roll(g, turn.playerId, turn.seq, now, deps)
          : chooseRoute(g, turn.playerId, turn.seq, turn.forksDecided, 0, now, deps);
    }
    expect(g.players.find((p) => p.id === "b")!.stats.pointsBySource.CHALLENGE).toBe(5);
    expect(g.result).toMatchObject({ winners: ["b"], tie: false });
  });

  it("changes nothing when the game has no such seam", () => {
    const g = rollNow(rollNow(start(["a", "b"], 5), 3), 3);
    expect(g.turn).toMatchObject({ round: 2 });
    expect(g.ledger.filter((e) => e.source === "CHALLENGE")).toEqual([]);
    expect(g.players.every((p) => p.stats.pointsBySource.CHALLENGE === 0)).toBe(true);
  });
});

describe("routes (TN-5, BD-7)", () => {
  it("pauses at a Crossroads when steps are left and waits for a choice", () => {
    const g = place(start(["a", "b"]), "a", 6);
    const paused = rollNow(g, 4, T0 + 1000); // 7 (+0 Roulette), 8 Crossroads, 2 left
    expect(paused.players[0]).toMatchObject({ position: 8 });
    expect(paused.turn).toMatchObject({ seq: 1, phase: "AWAITING_ROUTE", stepsLeft: 2, forksDecided: 0 });
    expect(paused.turn!.deadline).toBe(T0 + 1000 + ROUTE_MS);
  });

  it("takes the chosen route, records the fork and ends the turn", () => {
    const paused = rollNow(place(start(["a", "b"]), "a", 6, 5), 4);
    const done = chooseRoute(paused, "a", 1, 0, 1, T0 + 2000);
    // passes 24 without effect and ends on 25, the second space of Route A
    const landing = STANDARD_BOARD.spaces[25];
    expect(done.players[0]).toMatchObject({ position: 25, score: Math.max(0, 5 + landing.points) });
    expect(done.players[0].stats.forks).toEqual([{ turnSeq: 1, spaceId: 8, choice: 1, automatic: false }]);
    expect(done.turn).toMatchObject({ seq: 2, playerId: "b" });
  });

  it("takes the ring when the ring is chosen", () => {
    const paused = rollNow(place(start(["a", "b"]), "a", 6, 5), 4);
    const done = chooseRoute(paused, "a", 1, 0, 0, T0 + 2000);
    // passes 9 (+5) without effect and ends on 10 (-2): only the landing space counts
    expect(done.players[0]).toMatchObject({ position: 10, score: 3 });
  });

  it("does not pause when the roll ends exactly on the Crossroads, and asks at the next roll", () => {
    const landed = rollNow(place(start(["a", "b"]), "a", 6), 2);
    expect(landed.players[0].position).toBe(8);
    expect(landed.turn!.playerId).toBe("b");
    const second = rollNow(rollNow(landed, 1), 3); // b rolls, then a rolls 3 from the Crossroads
    expect(second.turn).toMatchObject({ playerId: "a", phase: "AWAITING_ROUTE", stepsLeft: 3 });
  });

  it("applies the default route when the choice times out, and counts a miss", () => {
    const paused = rollNow(place(start(["a", "b"]), "a", 6, 5), 4, T0 + 1000);
    const late = tick(paused, T0 + 1000 + ROUTE_MS, { rng: () => 0 });
    expect(late.players[0].stats.forks[0]).toMatchObject({ choice: 0, automatic: true });
    expect(late.players[0].position).toBe(10);
    expect(late.players[0].missedActions).toBe(1);
    expect(late.turn).toMatchObject({ seq: 2, playerId: "b" });
  });

  it("rejects a route that does not exist, a choice before rolling and a wrong fork", () => {
    const paused = rollNow(place(start(["a", "b"]), "a", 6), 4);
    expectCode(() => chooseRoute(paused, "a", 1, 0, 2, T0 + 2000), "BAD_ROUTE");
    expectCode(() => chooseRoute(paused, "a", 1, 0, -1, T0 + 2000), "BAD_ROUTE");
    expectCode(() => chooseRoute(paused, "a", 1, 0, 0.5, T0 + 2000), "BAD_ROUTE");
    expectCode(() => chooseRoute(paused, "a", 1, 1, 0, T0 + 2000), "WRONG_PHASE");
    expectCode(() => chooseRoute(start(["a", "b"]), "a", 1, 0, 0, T0 + 10), "WRONG_PHASE");
    expectCode(() => chooseRoute(paused, "b", 1, 0, 0, T0 + 2000), "NOT_YOUR_TURN");
  });
});

describe("two forks in one move (the engine is not limited to this board)", () => {
  // Space 9 also forks, to the ring (10) or to Route A (24), so one move can meet two forks.
  const board = {
    ...STANDARD_BOARD,
    spaces: STANDARD_BOARD.spaces.map((sp) => (sp.id === 9 ? { ...sp, next: [10, 24] } : sp)),
  };
  const deps = (rng = scripted([face(1)]).rng): Partial<Deps> => ({ rng, board });

  function atSecondFork(): Game {
    const g = place(start(["a", "b"]), "a", 7, 5);
    const first = roll(g, "a", 1, T0 + 1000, deps(() => face(4)));
    expect(first.turn).toMatchObject({ phase: "AWAITING_ROUTE", forksDecided: 0, stepsLeft: 3 });
    expect(first.players[0].position).toBe(8);
    return chooseRoute(first, "a", 1, 0, 0, T0 + 2000, deps());
  }

  it("asks again at the second fork and numbers each decision", () => {
    const second = atSecondFork();
    expect(second.turn).toMatchObject({ seq: 1, phase: "AWAITING_ROUTE", forksDecided: 1, stepsLeft: 2 });
    expect(second.players[0].position).toBe(9);
  });

  it("a repeated tap on the first fork can never answer the second", () => {
    const second = atSecondFork();
    const replay = chooseRoute(second, "a", 1, 0, 1, T0 + 2500, deps());
    expect(replay).toEqual(second);
    const done = chooseRoute(second, "a", 1, 1, 1, T0 + 3000, deps());
    expect(done.players[0].stats.forks.map((f) => [f.spaceId, f.choice])).toEqual([[8, 0], [9, 1]]);
    expect(done.turn).toMatchObject({ seq: 2, playerId: "b" });
  });
});

describe("idempotency and stale taps (TN-3)", () => {
  it("returns the state unchanged for a repeated Roll while a route is pending", () => {
    const paused = rollNow(place(start(["a", "b"]), "a", 6), 4);
    const again = roll(paused, "a", 1, T0 + 1500, scripted([face(1)]));
    expect(again).toEqual(paused);
    expect(again.turn!.die).toBe(4);
  });

  it("rejects a tap from an earlier turn without touching the state", () => {
    const afterA = rollNow(start(["a", "b"]), 1);
    const snapshot = JSON.stringify(afterA);
    expectCode(() => roll(afterA, "a", 1, T0 + 2000, scripted([face(6)])), "STALE_TURN");
    expect(JSON.stringify(afterA)).toBe(snapshot);
  });

  it("rejects a tap from a player who is not in turn", () => {
    expectCode(() => roll(start(["a", "b"]), "b", 1, T0 + 10), "NOT_YOUR_TURN");
    expectCode(() => roll(start(["a", "b"]), "zed", 1, T0 + 10), "NOT_YOUR_TURN");
  });

  it("a late tap can never act on the next turn", () => {
    const game = start(["a", "b"]);
    // a is overdue: the engine rolls for a first (a 1, space 1) and the turn passes, so a's own late tap is stale
    expectCode(() => roll(game, "a", 1, T0 + ROLL_MS, scripted([face(1)])), "STALE_TURN");
    // when the automatic roll opens an event the turn is still a's: the late tap is a repeat and rolls nothing
    const late = roll(game, "a", 1, T0 + ROLL_MS, scripted([face(2), face(6)]));
    expect(late.turn).toMatchObject({ seq: 1, playerId: "a", phase: "EVENT", die: 2 });
    expect(late.players[0]).toMatchObject({ position: 2, missedActions: 1 });
    expect(late.players[0].stats.rolls).toBe(1);
  });

  it("does not mutate its input", () => {
    const frozen = deepFreeze(start(["a", "b"]));
    expect(() => roll(frozen, "a", 1, T0 + 5, scripted([face(3)]))).not.toThrow();
    expect(() => tick(frozen, T0 + ROLL_MS * 5, scripted([0]))).not.toThrow();
  });

  it("stays plain JSON through a whole game, events included", () => {
    let g = start(["a", "b", "c"], 5);
    let now = T0;
    const rng = seededRng(4);
    while (g.status === "PLAYING") {
      const played = playTurn(g, now, { rng });
      g = played.game;
      now = played.now;
      expect(JSON.parse(JSON.stringify(g))).toEqual(g);
    }
    expect(g.turnSeq).toBe(15);
  });
});

describe("deadlines and automatic players (TN-4, TN-8)", () => {
  it("rolls for a player whose time ran out", () => {
    const game = start(["a", "b"]);
    expect(tick(game, T0 + ROLL_MS - 1, scripted([face(1)]))).toEqual(game);
    const late = tick(game, T0 + ROLL_MS, scripted([face(1)]));
    expect(late.players[0]).toMatchObject({ position: 1, score: 1, missedActions: 1, automatic: false });
    expect(late.turn).toMatchObject({ seq: 2, playerId: "b" });
    expect(late.turn!.deadline).toBe(T0 + ROLL_MS + ROLL_MS);
  });

  it("makes a player automatic after two misses in a row, who then play at once", () => {
    let g = start(["a", "b", "c"], 10);
    g = tick(g, T0 + ROLL_MS, scripted([face(1)])); // a misses #1 -> b's turn
    g = rollNow(g, 1, T0 + ROLL_MS + 100); // b
    g = rollNow(g, 1, T0 + ROLL_MS + 200); // c
    expect(g.turn).toMatchObject({ playerId: "a", seq: 4 });
    g = tick(g, g.turn!.deadline, scripted([face(1)])); // a misses #2
    expect(g.players[0]).toMatchObject({ missedActions: 2, automatic: true });
    // a's second automatic roll ended on a Truth or Dare, which an automatic player skips at once (TN-8)
    expect(g.players[0].stats.truthOrDare.skipped).toBe(1);
    expect(g.turn).toMatchObject({ playerId: "b", phase: "AWAITING_ROLL" });
    // b rolls; c rolls; then a (automatic) is played by the game within the same call
    g = rollNow(g, 2, g.turn!.deadline - 5_000); // b: 1 -> 3
    const before = g.players[0].stats.rolls;
    g = rollNow(g, 2, g.turn!.deadline - 5_000); // c: 1 -> 3, then a: 2 -> 3
    expect(g.players[0].stats.rolls).toBe(before + 1);
    expect(g.turn).toMatchObject({ playerId: "b", round: 3 });
  });

  it("any tap brings an automatic player back", () => {
    let g = start(["a", "b"]);
    g = tick(g, T0 + ROLL_MS, scripted([face(1)]));
    g = rollNow(g, 1, T0 + ROLL_MS + 10);
    g = tick(g, g.turn!.deadline, scripted([face(1)])); // a misses #2
    expect(g.players[0].automatic).toBe(true);
    g = markPresent(g, "a");
    expect(g.players[0]).toMatchObject({ automatic: false, missedActions: 0 });
  });

  it("a player's own action resets their misses", () => {
    let g = start(["a", "b"]);
    g = tick(g, T0 + ROLL_MS, scripted([face(1)]));
    expect(g.players[0].missedActions).toBe(1);
    g = rollNow(g, 1, T0 + ROLL_MS + 10); // b
    g = rollNow(g, 1, T0 + ROLL_MS + 20); // a
    expect(g.players[0].missedActions).toBe(0);
  });

  it("does not run away when nobody is playing: waits for deadlines instead", () => {
    let g = start(["a", "b"], 10);
    // both end up automatic through repeated misses
    for (let i = 0; i < 4; i += 1) g = tick(g, g.turn!.deadline, scripted([face(1)]));
    expect(g.players.every((p) => p.automatic)).toBe(true);
    const frozenAt = g.turn!.seq;
    const same = tick(g, g.turn!.deadline - 1, scripted([face(1)]));
    expect(same.turn!.seq).toBe(frozenAt);
    expect(same.status).toBe("PLAYING");
  });
});

describe("rounds and the result (TN-9, TN-10, SC-4)", () => {
  /** Whole turns with the same die every time; forks stay on the ring and events are closed by the driver. */
  function playOut(game: Game, die = 1): Game {
    return playToEnd(game, T0, { rng: () => face(die) }).game;
  }

  it("runs every player once per round and finishes after the last round", () => {
    const g = playOut(start(["a", "b", "c"], 5));
    expect(g.status).toBe("FINISHED");
    expect(g.turn).toBeNull();
    expect(g.round).toBe(5);
    expect(g.players.every((p) => p.stats.rolls === 5)).toBe(true);
    expect(g.turnSeq).toBe(15);
  });

  it("announces a tie as a tie, naming no single winner", () => {
    // both roll 3 every turn: the same path (3, 6, 9, 12, 15) and so the same score
    const g = playOut(start(["a", "b"], 5), 3);
    expect(g.result).toMatchObject({ tie: true });
    expect(g.result!.winners).toEqual(["a", "b"]);
    const scores = g.result!.scores.map((s) => s.score);
    expect(scores[0]).toBe(scores[1]);
    expect(scores[0]).toBeGreaterThan(0); // a real tie on points, not two zeros
  });

  it("names the winner when one player is ahead", () => {
    const rigged = place(start(["a", "b"], 5), "a", 0, 50);
    const g = playOut(rigged);
    expect(g.result).toMatchObject({ tie: false, winners: ["a"] });
  });

  it("refuses commands after the end, but a repeat of the final tap is harmless", () => {
    let g = start(["a", "b"], 5);
    let now = T0;
    let lastTurn = g.turn!;
    while (g.status === "PLAYING") {
      lastTurn = g.turn!;
      // a 3 every turn ends on spaces 3, 6, 9, 12, 15: the last command of the game is a Roll
      const played = playTurn(g, now, { rng: () => face(3) });
      g = played.game;
      now = played.now;
    }
    expect(roll(g, lastTurn.playerId, lastTurn.seq, now + 10, scripted([face(3)]))).toEqual(g);
    expectCode(() => roll(g, "a", lastTurn.seq + 1, now + 10), "GAME_FINISHED");
    expectCode(() => chooseRoute(g, "a", lastTurn.seq + 1, 0, 0, now + 10), "GAME_FINISHED");
  });

  it("ranks with ties sharing a place (SC-2)", () => {
    const g = place(place(place(start(["a", "b", "c"]), "a", 0, 7), "b", 0, 7), "c", 0, 3);
    expect(scoreboard(g)).toEqual([
      { playerId: "a", score: 7, rank: 1 },
      { playerId: "b", score: 7, rank: 1 },
      { playerId: "c", score: 3, rank: 3 },
    ]);
  });
});

describe("invariants over many seeded games", () => {
  function lcg(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }

  /** VI-3, VI-5: hidden material exists only while an event is open, and only under its `secret` key. */
  function expectNoStraySecrets(g: Game, label: string): void {
    const text = JSON.stringify(g);
    const open = g.turn?.event ?? null;
    if (!open) {
      expect(text.includes('"secret"'), `${label}: a secret outlived its event`).toBe(false);
    } else {
      const withoutEvent = JSON.stringify({ ...g, turn: { ...g.turn, event: null } });
      expect(withoutEvent.includes('"secret"'), `${label}: a secret outside the open event`).toBe(false);
    }
    if (g.status === "FINISHED") {
      expect(g.players.every((p) => Object.keys(p.private).length === 0), `${label}: private data after the end`).toBe(true);
    }
  }

  it("conserves points, keeps secrets inside open events and ends in exactly rounds x players turns", () => {
    const seen = { TRUTH_OR_DARE: 0, DUEL: 0, ROULETTE: 0, CHOICE: 0 };
    for (let seed = 1; seed <= 120; seed += 1) {
      const rng = lcg(seed);
      const count = 2 + Math.floor(rng() * 11);
      const rounds = ([5, 10, 15] as const)[Math.floor(rng() * 3)];
      const ids = Array.from({ length: count }, (_, i) => `p${i}`);
      const adultMode = rng() < 0.5;
      const noAlcohol = ids.filter(() => rng() < 0.3);
      let g = createGame({ playerIds: ids, rounds, adultMode, noAlcohol }, T0, { rng });
      const sober = new Set(noAlcohol);
      let now = T0;
      let steps = 0;
      while (g.status === "PLAYING") {
        now += 300;
        const turn = g.turn!;
        if (turn.phase === "AWAITING_ROLL") {
          g = roll(g, turn.playerId, turn.seq, now, { rng });
        } else if (turn.phase === "AWAITING_ROUTE") {
          g = chooseRoute(g, turn.playerId, turn.seq, turn.forksDecided, rng() < 0.5 ? 0 : 1, now, { rng });
        } else {
          const event = turn.event!;
          // AD-2, AD-3: an adult card only in adult mode and never for somebody who prefers not to drink
          if (event.kind === "TRUTH_OR_DARE" && event.adult) {
            expect(adultMode, `seed ${seed}: adult card in a neutral game`).toBe(true);
            expect(sober.has(turn.playerId), `seed ${seed}: adult card for a player who prefers not to drink`).toBe(false);
          }
          const played = playEvent(g, now, { rng }, DEFAULT_BOTS, rng);
          g = played.game;
          now = played.now;
          if (g.lastEvent && g.lastEvent.turnSeq === turn.seq) seen[g.lastEvent.kind] += 1;
        }
        expectNoStraySecrets(g, `seed ${seed}`);
        steps += 1;
        expect(steps).toBeLessThan(20000);
      }
      expect(g.turnSeq).toBe(rounds * count);
      for (const p of g.players) {
        expect(p.score).toBeGreaterThanOrEqual(0);
        expect(p.stats.rolls).toBe(rounds);
        const applied = g.ledger.filter((e) => e.playerId === p.id).reduce((sum, e) => sum + e.applied, 0);
        expect(p.score, `seed ${seed} ${p.id}`).toBe(applied);
        const bySource = Object.values(p.stats.pointsBySource).reduce((a, b) => a + b, 0);
        expect(bySource).toBe(p.score);
        expect(p.position).toBeGreaterThanOrEqual(0);
        expect(p.position).toBeLessThan(STANDARD_BOARD.spaces.length);
        expect(p.position).not.toBe(STANDARD_BOARD.centerId);
        const tod = p.stats.truthOrDare;
        expect(tod.fulfilled + tod.notFulfilled + tod.passed + tod.skipped).toBe(p.stats.landed.TRUTH_OR_DARE ?? 0);
        expect(p.stats.roulette.spins).toBe(p.stats.landed.ROULETTE ?? 0);
        expect(p.stats.choices.chosen + p.stats.choices.defaulted).toBe(p.stats.landed.CHOICE ?? 0);
      }
      const duels = g.players.reduce((sum, p) => sum + p.stats.duels.won - p.stats.duels.lost, 0);
      expect(duels, `seed ${seed}: every duel won is a duel lost`).toBe(0);
      g.ledger.forEach((entry, i) => expect(entry.n).toBe(i + 1));
      const top = Math.max(...g.players.map((p) => p.score));
      expect(g.result!.winners.sort()).toEqual(g.players.filter((p) => p.score === top).map((p) => p.id).sort());
      expect(JSON.parse(JSON.stringify(g))).toEqual(g);
    }
    // the games really went through every kind of event
    for (const kind of Object.keys(seen) as (keyof typeof seen)[]) expect(seen[kind], kind).toBeGreaterThan(50);
  }, 120_000); // 120 whole games, every command on a copy: seconds on a loaded machine
});
