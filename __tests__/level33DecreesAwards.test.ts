import { describe, expect, it } from "vitest";

import { STANDARD_PARAMS, buildBoard } from "../lib/level33/board";
import { STANDARD_CONTENT, validateContent } from "../lib/level33/content";
import { decreeTargets } from "../lib/level33/decrees";
import { createGame, pickOption, replaceDecree, roll } from "../lib/level33/game";
import { projectGame } from "../lib/level33/projection";
import { seededRng } from "../lib/level33/simulation";
import { Level33Error } from "../lib/level33/types";
import type { Content, DecreeDef, Game } from "../lib/level33/types";
import { closeChallenge, playTurn } from "./helpers/level33Driver";

/**
 * URBANO Level 33: the AI's decrees (section 11A) and the final awards
 * (SC-3). A decree follows the challenge of rounds 3, 6, 9, 12 and 15; the
 * awards are given after the last round, before the winner is decided.
 */

const T0 = 1_800_000_000_000;
const face = (n: number) => (n - 1) / 6 + 0.01;
const FOUR = ["a", "b", "c", "d"];
const MAJORITY = STANDARD_CONTENT.challenges.filter((def) => def.id === "P-06");

function withDecrees(decrees: DecreeDef[]): Content {
  return { ...STANDARD_CONTENT, challenges: MAJORITY, decrees };
}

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

/**
 * Plays whole rounds: everybody rolls a 3 (plain spaces, the ring at forks)
 * and the Majority challenge closes with everybody on the same option, so
 * the four players stay level unless `tilt` changes a score on the way.
 */
const ring = [...STANDARD_PARAMS.ring];
ring[12] = "+1";
ring[22] = "+2";
const board = buildBoard({ ...STANDARD_PARAMS, ring });

function playRounds(content: Content, upTo: number, options: { adultMode?: boolean; rounds?: 5 | 10 | 15; tilt?: (g: Game) => void; rng?: () => number } = {}): { g: Game; now: number } {
  const die = options.rng ?? (() => face(3));
  // These tests are about decrees and awards: the walk stays on the board without the two later duel spaces.
  let g = createGame({ turnTimer: true, playerIds: FOUR, rounds: options.rounds ?? 5, adultMode: options.adultMode }, T0, { rng: () => 0.9999 });
  let now = T0;
  while (g.status === "PLAYING" && g.round <= upTo) {
    if (g.turn) ({ game: g, now } = playTurn(g, now, { rng: die, content, board }));
    else {
      if (options.tilt && g.challenge!.round === upTo) {
        g = JSON.parse(JSON.stringify(g)) as Game;
        options.tilt(g);
      }
      ({ game: g, now } = closeChallenge(g, now, { rng: die, content, board }));
    }
  }
  return { g, now };
}

describe("when a decree is issued (AI-5)", () => {
  const content = withDecrees([{ id: "D1", criterion: "FIRST_IN_ORDER", points: 1, adult: false }]);

  it("follows the challenge of every third round and no other", () => {
    expect(playRounds(content, 1).g.lastDecree).toBeNull();
    expect(playRounds(content, 2).g.lastDecree).toBeNull();
    const third = playRounds(content, 3).g;
    expect(third.lastDecree).toEqual({ round: 3, id: "D1", criterion: "FIRST_IN_ORDER", adult: false, targets: ["a"], points: { a: 1 }, replaced: 0 });
    expect(third.turn).toMatchObject({ round: 4, playerId: "a", phase: "AWAITING_ROLL" }); // nobody taps anything: the game goes on
    expect(playRounds(content, 4).g.lastDecree).toMatchObject({ round: 3 });
    const long = playRounds(content, 15, { rounds: 15 }).g;
    expect(long.ledger.filter((e) => e.source === "DECREE").map((e) => e.round)).toEqual([3, 6, 9, 12, 15]);
  });

  it("gives its points through the ledger", () => {
    const g = playRounds(content, 3).g;
    expect(g.ledger.filter((e) => e.source === "DECREE")).toEqual([
      expect.objectContaining({ playerId: "a", source: "DECREE", spaceId: null, requested: 1, applied: 1, round: 3 }),
    ]);
    expect(g.players[0].stats.pointsBySource.DECREE).toBe(1);
  });

  it("is not issued in a game without round challenges", () => {
    let g = createGame({ turnTimer: true, playerIds: FOUR, rounds: 5, roundChallenges: false }, T0, { rng: () => 0.9999 });
    let now = T0;
    while (g.status === "PLAYING") ({ game: g, now } = playTurn(g, now, { rng: () => face(3), content }));
    expect(g.lastDecree).toBeNull();
  });
});

describe("who a decree falls on (AI-3, AI-4)", () => {
  const level = () => createGame({ turnTimer: true, playerIds: FOUR, rounds: 5 }, T0, { rng: () => 0.9999 });
  const withScores = (scores: number[], change?: (g: Game) => void): Game => {
    const g = level();
    g.players.forEach((p, i) => (p.score = scores[i]));
    change?.(g);
    return g;
  };

  it("finds the last place and the leader, ties included", () => {
    expect(decreeTargets(withScores([5, 2, 9, 2]), "LAST_PLACE")).toEqual(["b", "d"]);
    expect(decreeTargets(withScores([5, 2, 9, 2]), "LEADER")).toEqual(["c"]);
    expect(decreeTargets(withScores([4, 4, 4, 4]), "LEADER")).toEqual(FOUR);
  });

  it("finds who has landed on the Center most, and nobody when nobody has", () => {
    expect(decreeTargets(level(), "MOST_CENTER")).toEqual([]);
    const g = withScores([0, 0, 0, 0], (m) => {
      m.players[1].stats.centerVisits = 2;
      m.players[3].stats.centerVisits = 2;
      m.players[0].stats.centerVisits = 1;
    });
    expect(decreeTargets(g, "MOST_CENTER")).toEqual(["b", "d"]);
  });

  it("finds the winner of this round's challenge, and nobody when it was skipped", () => {
    const g = withScores([0, 0, 0, 0], (m) => {
      m.round = 3;
      m.lastChallenge = { round: 3, id: "P-06", mechanic: "MATCH_PICK", promptId: null, skipped: false, points: { a: 5, c: 5, d: -2 } };
    });
    expect(decreeTargets(g, "LAST_CHALLENGE_WINNER")).toEqual(["a", "c"]);
    g.lastChallenge = { round: 2, id: "P-06", mechanic: "MATCH_PICK", promptId: null, skipped: false, points: { a: 5 } };
    expect(decreeTargets(g, "LAST_CHALLENGE_WINNER")).toEqual([]); // an older challenge does not count
    g.lastChallenge = { round: 3, id: null, mechanic: null, promptId: null, skipped: true, points: {} };
    expect(decreeTargets(g, "LAST_CHALLENGE_WINNER")).toEqual([]);
  });

  it("finds the first and the last in the turn order", () => {
    expect(decreeTargets(level(), "FIRST_IN_ORDER")).toEqual(["a"]);
    expect(decreeTargets(level(), "LAST_IN_ORDER")).toEqual(["d"]);
  });

  it("names nobody for something only the table can see, and such a decree never carries points", () => {
    expect(decreeTargets(level(), "TABLE")).toEqual([]);
    const g = playRounds(withDecrees([{ id: "T1", criterion: "TABLE", points: 0, adult: false }]), 3).g;
    expect(g.lastDecree).toMatchObject({ id: "T1", criterion: "TABLE", targets: [], points: {} });
    expect(g.ledger.filter((e) => e.source === "DECREE")).toEqual([]);
    expect(STANDARD_CONTENT.decrees.filter((d) => d.criterion === "TABLE").every((d) => d.points === 0)).toBe(true);
  });

  it("applies a decree that takes points without going below zero, to everybody it falls on", () => {
    const content = withDecrees([{ id: "L1", criterion: "LEADER", points: -2, adult: false }]);
    const g = playRounds(content, 3, {
      tilt: (m) => {
        m.players[1].score += 20; // b leads when the decree arrives
      },
    }).g;
    expect(g.lastDecree).toMatchObject({ id: "L1", targets: ["b"], points: { b: -2 } });
  });
});

describe("which decree (AI-5, AD-2)", () => {
  const neutral: DecreeDef[] = [
    { id: "N1", criterion: "TABLE", points: 0, adult: false },
    { id: "N2", criterion: "TABLE", points: 0, adult: false },
  ];
  const adult: DecreeDef[] = [{ id: "A1", criterion: "TABLE", points: 0, adult: true }, { id: "A2", criterion: "TABLE", points: 0, adult: true }];

  function issued(content: Content, adultMode: boolean, seed: number): string[] {
    const rng = seededRng(seed);
    let g = createGame({ turnTimer: true, playerIds: FOUR, rounds: 15, adultMode }, T0, { rng });
    let now = T0;
    const ids: string[] = [];
    while (g.status === "PLAYING") {
      const before = g.lastDecree?.round ?? 0;
      if (g.turn) ({ game: g, now } = playTurn(g, now, { rng, content }));
      else ({ game: g, now } = closeChallenge(g, now, { rng, content }));
      if ((g.lastDecree?.round ?? 0) !== before) ids.push(g.lastDecree!.id);
    }
    return ids;
  }

  it("never draws an adult decree in a neutral game", () => {
    for (let seed = 1; seed <= 10; seed += 1) {
      const ids = issued(withDecrees([...neutral, ...adult]), false, seed);
      expect(ids).toHaveLength(5);
      expect(ids.every((id) => id.startsWith("N")), `seed ${seed}`).toBe(true);
    }
  });

  it("can draw adult decrees in adult mode", () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 10; seed += 1) issued(withDecrees([...neutral, ...adult]), true, seed).forEach((id) => seen.add(id));
    expect([...seen].sort()).toEqual(["A1", "A2", "N1", "N2"]);
  });

  it("does not repeat a decree until all have been issued", () => {
    for (let seed = 1; seed <= 10; seed += 1) {
      const ids = issued(withDecrees([...neutral, ...adult]), true, seed);
      expect(new Set(ids.slice(0, 4)).size, `seed ${seed}`).toBe(4);
    }
  });

  it("uses a standard list that is valid: 15 neutral and 10 adult", () => {
    expect(validateContent(STANDARD_CONTENT)).toEqual([]);
    expect(STANDARD_CONTENT.decrees.filter((d) => !d.adult)).toHaveLength(15);
    expect(STANDARD_CONTENT.decrees.filter((d) => d.adult)).toHaveLength(10);
    const broken = (d: DecreeDef) => validateContent({ ...STANDARD_CONTENT, decrees: [...STANDARD_CONTENT.decrees, d] }).join("|");
    expect(broken({ id: "X", criterion: "TABLE", points: 2, adult: false })).toMatch(/only the server's own criteria may carry points/);
    expect(broken({ id: "X", criterion: "LEADER", points: -1, adult: true })).toMatch(/an adult decree is something done at the table/);
    expect(broken({ id: "X", criterion: "LEADER", points: -9, adult: false })).toMatch(/points go from -3 to 3/);
  });
});

describe("the host replaces a decree (AI-6)", () => {
  const table = withDecrees([
    { id: "T1", criterion: "TABLE", points: 0, adult: false },
    { id: "T2", criterion: "TABLE", points: 0, adult: false },
    { id: "G1", criterion: "LEADER", points: -1, adult: false },
  ]);

  it("swaps a decree of the table for another of the table, once per tap", () => {
    const tableOnly = withDecrees(table.decrees.filter((d) => d.criterion === "TABLE"));
    const { g, now } = playRounds(tableOnly, 3);
    const first = g.lastDecree!.id;
    const replaced = replaceDecree(g, 3, 0, now + 100, { content: tableOnly });
    expect(replaced.lastDecree).toMatchObject({ round: 3, criterion: "TABLE", replaced: 1 });
    expect(replaced.lastDecree!.id).not.toBe(first);
    expect(replaceDecree(replaced, 3, 0, now + 200, { content: tableOnly })).toEqual(replaced);
    expectCode(() => replaceDecree(replaced, 3, 5, now + 200, { content: tableOnly }), "WRONG_PHASE");
    expectCode(() => replaceDecree(g, 2, 0, now + 100, { content: tableOnly }), "WRONG_PHASE");
  });

  it("cannot replace a decree that already gave or took points", () => {
    const pointsOnly = withDecrees([{ id: "G1", criterion: "LEADER", points: -1, adult: false }, { id: "T1", criterion: "TABLE", points: 0, adult: false }]);
    const { g, now } = playRounds(pointsOnly, 3, { rng: () => face(3) });
    if (g.lastDecree!.criterion === "TABLE") return; // the draw took the other one; nothing to check here
    expectCode(() => replaceDecree(g, 3, 0, now + 100, { content: pointsOnly }), "WRONG_PHASE");
  });
});

describe("the final awards (SC-3)", () => {
  const quiet = withDecrees([{ id: "T1", criterion: "TABLE", points: 0, adult: false }]);

  function finished(change?: (g: Game) => void): Game {
    // stop when the last challenge of the game is open, adjust the statistics, then close it
    let { g, now } = playRounds(quiet, 4);
    while (g.turn) ({ game: g, now } = playTurn(g, now, { rng: () => face(3), content: quiet, board }));
    g = JSON.parse(JSON.stringify(g)) as Game;
    change?.(g);
    return closeChallenge(g, now, { content: quiet, board }).game;
  }

  it("are given after the last challenge, before the winner is decided, each for +5", () => {
    const g = finished((m) => {
      m.players[1].stats.totalSteps += 4; // b has walked most
      m.players[2].stats.truthOrDare.fulfilled = 2; // c fulfilled most
      m.players[3].stats.duels.won = 1; // d won most duels
    });
    expect(g.status).toBe("FINISHED");
    expect(g.result!.awards).toEqual([
      { id: "MOST_STEPS", winners: ["b"], points: 5 },
      { id: "MOST_CHALLENGES", winners: FOUR, points: 5 }, // everybody matched in every challenge
      { id: "MOST_TRUTH_OR_DARE", winners: ["c"], points: 5 },
      { id: "MOST_DUELS", winners: ["d"], points: 5 },
    ]);
    const awardsOf = (id: string) => g.ledger.filter((e) => e.source === "AWARD" && e.playerId === id).reduce((s, e) => s + e.applied, 0);
    expect(FOUR.map(awardsOf)).toEqual([5, 10, 10, 10]);
    expect(g.players.map((p) => p.stats.pointsBySource.AWARD)).toEqual([5, 10, 10, 10]);
    expect(g.result!.scores.map((s) => s.score)).toEqual(g.players.map((p) => p.score));
  });

  it("can change who wins", () => {
    const without = finished();
    expect(without.result).toMatchObject({ tie: true, winners: FOUR });
    const withAward = finished((m) => {
      m.players[2].stats.duels.won = 3;
    });
    expect(withAward.result).toMatchObject({ tie: false, winners: ["c"] });
  });

  it("does not break a tie for an award, and does not give an award nobody earned", () => {
    const g = finished((m) => {
      m.players[0].stats.duels.won = 2;
      m.players[3].stats.duels.won = 2;
    });
    const ids = g.result!.awards.map((a) => a.id);
    expect(g.result!.awards.find((a) => a.id === "MOST_DUELS")).toEqual({ id: "MOST_DUELS", winners: ["a", "d"], points: 5 });
    expect(ids).not.toContain("MOST_TRUTH_OR_DARE"); // nobody fulfilled one
    expect(ids).toEqual(["MOST_STEPS", "MOST_CHALLENGES", "MOST_DUELS"]);
  });

  it("counts a challenge as won by whoever scored most in it", () => {
    const content = withDecrees([{ id: "T1", criterion: "TABLE", points: 0, adult: false }]);
    let g = createGame({ turnTimer: true, playerIds: FOUR, rounds: 5 }, T0, { rng: () => 0.9999 });
    let now = T0;
    while (g.turn) ({ game: g, now } = playTurn(g, now, { rng: () => face(3), content }));
    FOUR.forEach((id, i) => {
      g = pickOption(g, id, 1, i === 3 ? 1 : 0, now + 10 + i, { content }); // d is the odd one out
    });
    expect(g.players.map((p) => p.stats.challengesWon)).toEqual([1, 1, 1, 0]);
  });

  it("reaches every phone in the result, with the last decree", () => {
    const g = finished();
    const view = projectGame(g, "a", g.finishedAt as number);
    expect(view.result!.awards.length).toBeGreaterThan(0);
    expect(view.lastDecree).toMatchObject({ round: 3 });
  });
});
