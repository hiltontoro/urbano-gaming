import { describe, expect, it } from "vitest";

import { STANDARD_BOARD, STANDARD_PARAMS, buildBoard } from "../lib/level33/board";
import { STANDARD_CONTENT, sectorAt } from "../lib/level33/content";
import { createGame, roll } from "../lib/level33/game";
import { CHALLENGE_MATCH_POINTS, CHALLENGE_PODIUM_POINTS } from "../lib/level33/rules";
import {
  ASSUMED_VALUES,
  DEFAULT_BOTS,
  POLICIES,
  lookAhead,
  playEvent,
  playGame,
  policyMean,
  policyShare,
  rouletteTarget,
  runTournament,
  seededRng,
} from "../lib/level33/simulation";
import type { Game } from "../lib/level33/types";
import { playToEnd } from "./helpers/level33Driver";

/** The balance tests play thousands of whole games; the default 5 s is not enough under a loaded suite. */
const SLOW = 120_000;

function table(ids: string[], rounds = 10): Game {
  return createGame({ playerIds: ids, rounds }, 0, { rng: () => 0.9999 });
}

function forkContext(round: number, rounds: number, stepsLeft: number) {
  const game = table(["a", "b"], rounds);
  game.round = round;
  return { game, playerId: "a", board: STANDARD_BOARD, fork: STANDARD_BOARD.spaces[8], stepsLeft };
}

describe("seededRng", () => {
  it("repeats for a seed, differs between seeds and stays in [0, 1)", () => {
    const a = seededRng(42);
    const b = seededRng(42);
    const c = seededRng(43);
    const first = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(first);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(first);
    const r = seededRng(1);
    for (let i = 0; i < 10_000; i += 1) {
      const v = r();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe("the bots that play the interactive spaces", () => {
  const face = (n: number) => (n - 1) / 6 + 0.01;

  function landed(spaceId: number): Game {
    const game = table(["a", "b", "c"]);
    game.players[0].position = spaceId - 1;
    let i = 0;
    return roll(game, "a", 1, 1000, { rng: () => (i++ === 0 ? face(1) : 0.4) });
  }

  it("close every kind of event with real commands", () => {
    for (const [spaceId, kind] of [[2, "TRUTH_OR_DARE"], [5, "DUEL_CHOICE"], [7, "ROULETTE"], [14, "CHOICE"]] as const) {
      const open = landed(spaceId);
      expect(open.turn!.event?.kind).toBe(kind);
      const played = playEvent(open, 1000, {}, DEFAULT_BOTS, seededRng(3));
      expect(played.game.turn, kind).toMatchObject({ seq: 2, playerId: "b", phase: "AWAITING_ROLL", event: null });
      expect(played.game.lastEvent?.kind).toBe(kind === "DUEL_CHOICE" ? "DUEL" : kind);
      expect(played.now).toBeGreaterThan(1000);
      expect(open.turn!.seq, "the game handed in is not changed").toBe(1);
    }
  });

  it("aim at the best sector only when their timing is good enough", () => {
    const wheel = STANDARD_CONTENT.roulette.GOOD;
    expect(rouletteTarget(wheel, 4)).toBe(42); // the centre of the narrow +5
    const bad = STANDARD_CONTENT.roulette.BAD;
    expect(sectorAt(bad, rouletteTarget(bad, 4)).points).toBe(-1); // on the bad wheel, the mildest
  });

  it("are close to what the careful route policy assumes each space is worth", () => {
    const report = runTournament({ policies: ["RING", "ROUTE", "COIN", "SMART", "PRO"], games: 500, rounds: 10, seed: 5 });
    const m = report.interactiveMeans;
    expect(Math.abs(m.TRUTH_OR_DARE - ASSUMED_VALUES.TRUTH_OR_DARE)).toBeLessThan(0.4);
    expect(Math.abs(report.wheelMeans.GOOD - ASSUMED_VALUES.ROULETTE)).toBeLessThan(0.4);
    expect(Math.abs(report.wheelMeans.BAD - ASSUMED_VALUES.ROULETTE_BAD)).toBeLessThan(0.4);
    expect(Math.abs(m.CHOICE - ASSUMED_VALUES.CHOICE)).toBeLessThan(0.4);
    expect(Math.abs(m.DUEL / 2 - ASSUMED_VALUES.DUEL)).toBeLessThan(0.3); // both duelists score in a duel
  }, SLOW);
});

describe("in-place mode (simulation only)", () => {
  it("plays exactly the same game as the default, which copies", () => {
    const copied = playToEnd(table(["a", "b", "c", "d"], 5), 0, { rng: seededRng(9) }).game;
    const inPlace = playToEnd(table(["a", "b", "c", "d"], 5), 0, { rng: seededRng(9), inPlace: true }).game;
    expect(inPlace).toEqual(copied);
    expect(copied.status).toBe("FINISHED");
  });

  it("is the only way a transition touches the game it was given", () => {
    const game = table(["a", "b"]);
    const before = JSON.stringify(game);
    const next = roll(game, "a", 1, 10, { rng: () => 0.5 });
    expect(next).not.toBe(game);
    expect(JSON.stringify(game)).toBe(before);
    expect(roll(game, "a", 1, 10, { rng: () => 0.5, inPlace: true })).toBe(game);
  });
});

describe("looking ahead from a fork (TN-6: only an exact landing cashes the Center)", () => {
  it("sees the Center only when the steps left are exactly the distance", () => {
    expect(lookAhead(forkContext(1, 10, 5), 1)).toEqual({ position: 0, value: STANDARD_BOARD.centerBonus, landsOnCenter: true });
    expect(lookAhead(forkContext(1, 10, 6), 1)).toEqual({ position: 0, value: 0, landsOnCenter: false });
    expect(lookAhead(forkContext(1, 10, 4), 1).landsOnCenter).toBe(false);
    expect(lookAhead(forkContext(1, 10, 4), 1).position).toBe(27);
  });

  it("values a ring landing by its space", () => {
    expect(lookAhead(forkContext(1, 10, 1), 0)).toEqual({ position: 9, value: 5, landsOnCenter: false });
    expect(lookAhead(forkContext(1, 10, 2), 0)).toEqual({ position: 10, value: -2, landsOnCenter: false });
  });
});

describe("route policies", () => {
  const rng = seededRng(1);

  it("RING never takes a route and ROUTE always does", () => {
    const ctx = forkContext(1, 10, 2);
    expect(POLICIES.RING(ctx, rng)).toBe(0);
    expect(POLICIES.ROUTE(ctx, rng)).toBe(1);
  });

  it("SMART takes a route while a later turn remains, or when this roll lands on the Center", () => {
    expect(POLICIES.SMART(forkContext(1, 10, 2), rng)).toBe(1);
    expect(POLICIES.SMART(forkContext(10, 10, 1), rng)).toBe(0);
    expect(POLICIES.SMART(forkContext(10, 10, 5), rng)).toBe(1);
  });

  it("PRO always takes the roll that lands exactly on the Center", () => {
    expect(POLICIES.PRO(forkContext(1, 10, 5), rng)).toBe(1);
    expect(POLICIES.PRO(forkContext(10, 10, 5), rng)).toBe(1);
  });

  it("PRO decides the last move by the landing space alone", () => {
    for (const steps of [1, 2, 3, 4, 6]) {
      const ctx = forkContext(10, 10, steps);
      const better = lookAhead(ctx, 1).value > lookAhead(ctx, 0).value ? 1 : 0;
      expect(POLICIES.PRO(ctx, rng), `${steps} steps`).toBe(better);
    }
  });
});

describe("playGame", () => {
  it("is reproducible for a seed and plays complete games with the real engine", () => {
    const options = { policies: ["RING", "ROUTE", "SMART", "COIN"], rounds: 10, seed: 99 };
    const one = playGame(options);
    const two = playGame(options);
    expect(one).toEqual(two);
    expect(one.scores).toHaveLength(4);
    const top = Math.max(...one.scores);
    expect(one.winners.sort()).toEqual(one.scores.map((s, i) => (s === top ? i : -1)).filter((i) => i >= 0));
    expect(one.centerHits[0]).toBe(0); // RING
    expect(one.routesTaken[0]).toBe(0);
  });

  it("keeps the dice and the play the same whatever the podium pays (paired comparison)", () => {
    const base = { policies: ["RING", "ROUTE", "PRO", "COIN"], rounds: 10, seed: 5 };
    const small = playGame({ ...base, challenges: { podium: [3, 2, 1], match: 3 } });
    const big = playGame({ ...base, challenges: { podium: [10, 6, 3], match: 5 } });
    expect(big.centerHits).toEqual(small.centerHits);
    expect(big.trapHits).toEqual(small.trapHits);
    expect(big.routesTaken[1]).toBe(small.routesTaken[1]);
    expect(big.challengePoints.reduce((a, b) => a + b, 0)).toBeGreaterThan(small.challengePoints.reduce((a, b) => a + b, 0));
    const none = playGame({ ...base, challenges: null });
    expect(none.challengePoints).toEqual([0, 0, 0, 0]);
  });

  it("RING never lands on the Center, ROUTE sometimes does, and shares add up to one", () => {
    const report = runTournament({ policies: ["RING", "ROUTE"], games: 300, rounds: 10, seed: 3 });
    expect(report.perPolicy[0].meanCenterHits).toBe(0);
    expect(report.perPolicy[1].meanCenterHits).toBeGreaterThan(0.2);
    expect(report.perPolicy.reduce((s, p) => s + p.winShare, 0)).toBeCloseTo(1, 6);
    expect(report.challengeShare).toBe(0); // two players: challenges are skipped
  });
});

describe("balance of the routes (spec BD-6, BD-7, tuning T-2)", () => {
  const played = new Map<string, ReturnType<typeof runTournament>>();
  const duel = (a: string, b: string, rounds = 10) => {
    const key = `${a}/${b}/${rounds}`;
    if (!played.has(key)) played.set(key, runTournament({ policies: [a, a, b, b], games: 1000, rounds, seed: 11 }));
    return played.get(key)!;
  };

  it("keeps the ring and the routes close: neither pure policy clearly wins, at 5, 10 and 15 rounds", () => {
    for (const rounds of [5, 10, 15]) {
      const ringShare = policyShare(duel("RING", "ROUTE", rounds), "RING");
      expect(ringShare, `${rounds} rounds`).toBeGreaterThan(0.4);
      expect(ringShare, `${rounds} rounds`).toBeLessThan(0.6);
    }
  }, SLOW);

  it("keeps what the two pure policies earn on the board close", () => {
    const report = duel("RING", "ROUTE");
    const ring = policyMean(report, "RING", "meanBoardPoints");
    const route = policyMean(report, "ROUTE", "meanBoardPoints");
    expect(Math.abs(route - ring)).toBeLessThan(2.5);
    expect(ring).toBeGreaterThan(3); // the ring is still worth walking with the traps on it
  }, SLOW);

  it("rewards looking at where each option lands: a careful player out-earns both pure policies on the board", () => {
    for (const other of ["RING", "ROUTE"]) {
      const report = duel("PRO", other);
      expect(policyShare(report, "PRO"), `against ${other}`).toBeGreaterThan(0.5);
      expect(policyMean(report, "PRO", "meanBoardPoints") - policyMean(report, other, "meanBoardPoints"), `against ${other}`).toBeGreaterThan(1.5);
    }
  }, SLOW);

  it("would notice routes that cost nothing", () => {
    const free = buildBoard({ ...STANDARD_PARAMS, routeA: ["+2", "+2", "R-", "D"], routeB: ["T", "+2", "C", "+2"] });
    const report = runTournament({ policies: ["RING", "RING", "ROUTE", "ROUTE"], games: 1000, rounds: 10, seed: 11, board: free });
    expect(policyMean(report, "ROUTE", "meanBoardPoints") - policyMean(report, "RING", "meanBoardPoints")).toBeGreaterThan(4);
  }, SLOW);
});

describe("what decides a game (founder decision D-8)", () => {
  type Values = { podium: readonly [number, number, number]; match: number } | null | undefined;
  const played = new Map<string, ReturnType<typeof runTournament>>();
  const everybodyCareful = (challenges?: Values) => {
    const key = challenges === undefined ? "rules" : JSON.stringify(challenges);
    if (!played.has(key)) {
      played.set(key, runTournament({ policies: new Array<string>(6).fill("PRO"), games: 600, rounds: 10, seed: 21, challenges }));
    }
    return played.get(key)!;
  };

  it("makes the round challenges the main source of points, and the best at them the usual winner", () => {
    const report = everybodyCareful();
    expect(report.challengeShare).toBeGreaterThan(0.6);
    expect(report.topChallengerWins).toBeGreaterThan(0.7);
  }, SLOW);

  it("keeps the Center rare and unable to decide a game by itself", () => {
    const report = everybodyCareful();
    expect(report.centerShare).toBeLessThan(0.2);
    expect(report.hitterShare).toBeLessThan(0.6);
    expect(report.hitterWinRate).toBeGreaterThan(report.nonHitterWinRate); // it still helps
    expect(report.hitterWinRate).toBeLessThan(2 * report.nonHitterWinRate); // but does not decide
  }, SLOW);

  it("documents why the challenges were raised: at 3/2/1 or with none, whoever lands on the Center usually wins", () => {
    const small = everybodyCareful({ podium: [3, 2, 1], match: 3 });
    const now = everybodyCareful();
    // the smaller the challenges, the more landing on the Center weighs
    expect(small.hitterWinRate / small.nonHitterWinRate).toBeGreaterThan(now.hitterWinRate / now.nonHitterWinRate + 0.2);
    const none = everybodyCareful(null);
    expect(none.hitterWinRate / none.nonHitterWinRate).toBeGreaterThan(now.hitterWinRate / now.nonHitterWinRate + 0.2);
    expect(none.hitterWinRate).toBeGreaterThan(2 * none.nonHitterWinRate);
  }, SLOW);
});

describe("traps are bad luck, not a verdict (founder decision D-9, tuning T-3)", () => {
  let cached: ReturnType<typeof runTournament> | null = null;
  const careful = () => {
    cached ??= runTournament({ policies: new Array<string>(6).fill("PRO"), games: 600, rounds: 10, seed: 21 });
    return cached;
  };

  it("catches a fair share of players in a game, about as many as land on the Center", () => {
    expect(careful().trappedShare).toBeGreaterThan(0.35);
    expect(careful().trappedShare).toBeLessThan(0.7);
    expect(policyMean(careful(), "PRO", "meanTrapHits")).toBeLessThan(1);
  }, SLOW);

  it("hurts whoever lands on one without deciding the game", () => {
    expect(careful().trappedWinRate).toBeLessThan(careful().untrappedWinRate);
    expect(careful().trappedWinRate).toBeGreaterThan(0.6 * careful().untrappedWinRate);
  }, SLOW);

  it("cannot be dodged by a route policy: both pure policies land on traps", () => {
    const report = runTournament({ policies: ["RING", "RING", "ROUTE", "ROUTE"], games: 600, rounds: 10, seed: 11 });
    const ring = policyMean(report, "RING", "meanTrapHits");
    const route = policyMean(report, "ROUTE", "meanTrapHits");
    expect(ring).toBeGreaterThan(0.3);
    expect(route).toBeGreaterThan(0.3);
    expect(Math.max(ring, route) / Math.min(ring, route)).toBeLessThan(2);
  }, SLOW);

  it("would notice traps that a route avoids (the placement first tried)", () => {
    const ring = STANDARD_PARAMS.ring.map((t, i) => (i === 4 || i === 19 ? "-1" : i === 10 || i === 23 ? "!5" : t));
    const dodgeable = buildBoard({ ...STANDARD_PARAMS, ring });
    const report = runTournament({ policies: ["RING", "RING", "ROUTE", "ROUTE"], games: 600, rounds: 10, seed: 11, board: dodgeable });
    expect(policyMean(report, "ROUTE", "meanTrapHits")).toBeLessThan(0.05);
    expect(policyMean(report, "RING", "meanTrapHits")).toBeGreaterThan(0.5);
  }, SLOW);
});

