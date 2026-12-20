import { describe, expect, it } from "vitest";

import { rightChoice } from "../lib/level33/questions";
import { cleanEntry, podiumPoints } from "../lib/level33/challenges";
import { STANDARD_CONTENT } from "../lib/level33/content";
import { CHALLENGE_VOTE_SECONDS, CHALLENGE_WRITE_SECONDS } from "../lib/level33/rules";
import {
  closeChallengeStep,
  answerQuiz,
  createGame,
  hideEntry,
  pickOption,
  roll,
  submitEntry,
  startClock,
  tapClock,
  tick,
  voteEntry,
} from "../lib/level33/game";
import { seededRng } from "../lib/level33/simulation";
import { Level33Error } from "../lib/level33/types";
import type {
  ChallengeDef,
  Content,
  Deps,
  Game,
  PickChallenge,
  QuizChallenge,
  TimedTapChallenge,
  WriteVoteChallenge,
} from "../lib/level33/types";
import { closeChallenge, playTurn } from "./helpers/level33Driver";

/**
 * URBANO Level 33, Slice S6: the round challenge played after every round
 * (Product/Level_33_Experience.md section 11, Level_33_Pruebas_de_Ronda.md).
 *
 * `afterRound` plays one whole round in which everybody rolls a 3 (space 3,
 * a plain +2), so every player has 2 points when the challenge opens, at
 * `OPEN`.
 */

const T0 = 1_800_000_000_000;
const face = (n: number) => (n - 1) / 6 + 0.01;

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

function only(id: string): Content {
  return { ...STANDARD_CONTENT, challenges: STANDARD_CONTENT.challenges.filter((def) => def.id === id) };
}

function start(ids: string[], rounds = 5): Game {
  return createGame({ turnTimer: true, playerIds: ids, rounds }, T0, { rng: () => 0.9999 });
}

let OPEN = 0;

/** Everybody rolls a 3; the challenge of `content` opens when the last one has. `after` feeds its draws. */
function afterRound(ids: string[], content: Content, after: number[] = []): Game {
  let g = start(ids);
  let now = T0;
  ids.forEach((id, i) => {
    now += 1000;
    const values = i === ids.length - 1 ? [face(3), ...after] : [face(3)];
    let k = 0;
    g = roll(g, id, g.turn!.seq, now, { rng: () => (k < values.length ? values[k++] : 0), content });
  });
  OPEN = now;
  return g;
}

const scores = (g: Game) => Object.fromEntries(g.players.map((p) => [p.id, p.score]));
const FOUR = ["a", "b", "c", "d"];

// ---------------------------------------------------------------------------
// The podium (RC-3)
// ---------------------------------------------------------------------------

describe("podium points (RC-3)", () => {
  const P = [10, 6, 3] as const;

  it("pays first, second and third", () => {
    expect(podiumPoints([["a"], ["b"], ["c"], ["d"]], P, 4)).toEqual({ a: 10, b: 6, c: 3 });
  });

  it("shares the points of a tied place and skips the next", () => {
    expect(podiumPoints([["a", "b"], ["c"], ["d"]], P, 4)).toEqual({ a: 10, b: 10, c: 3 });
    expect(podiumPoints([["a"], ["b", "c"], ["d"]], P, 4)).toEqual({ a: 10, b: 6, c: 6 });
    expect(podiumPoints([["a", "b", "c"], ["d"]], P, 4)).toEqual({ a: 10, b: 10, c: 10 });
    expect(podiumPoints([["a"], ["b"], ["c", "d"]], P, 4)).toEqual({ a: 10, b: 6, c: 3, d: 3 });
  });

  it("pays only first and second when three or fewer took part", () => {
    expect(podiumPoints([["a"], ["b"], ["c"]], P, 3)).toEqual({ a: 10, b: 6 });
    expect(podiumPoints([["a"], ["b"]], P, 2)).toEqual({ a: 10, b: 6 });
    expect(podiumPoints([], P, 0)).toEqual({});
  });

  it("counts who took part, not who placed: a third place exists when four played and one cannot place", () => {
    expect(podiumPoints([["a"], ["b"], ["c"]], P, 4)).toEqual({ a: 10, b: 6, c: 3 });
  });
});

// ---------------------------------------------------------------------------
// Which challenge (RC-2) and the round flow
// ---------------------------------------------------------------------------

describe("the round ends in a challenge (RC-1, TN-9)", () => {
  it("opens it when the last player of the round has played, with no turn in play", () => {
    const g = afterRound(FOUR, only("P-06"));
    expect(g.turn).toBeNull();
    expect(g.status).toBe("PLAYING");
    expect(g.challenge).toMatchObject({ round: 1, id: "P-06", mechanic: "MATCH_PICK", participants: FOUR, deadline: OPEN + 20_000 });
    expect(scores(g)).toEqual({ a: 2, b: 2, c: 2, d: 2 });
  });

  it("starts the next round when it closes, and the game ends after the last one", () => {
    const content = only("P-06");
    let g = afterRound(FOUR, content);
    let now = OPEN;
    ({ game: g, now } = closeChallenge(g, now, { content }));
    expect(g.challenge).toBeNull();
    expect(g.lastChallenge).toMatchObject({ round: 1, id: "P-06", skipped: false });
    expect(g.turn).toMatchObject({ round: 2, playerId: "a", phase: "AWAITING_ROLL", seq: 5 });
    while (g.status === "PLAYING") {
      const played = g.turn ? playTurn(g, now, { rng: () => face(3), content }) : closeChallenge(g, now, { content });
      g = played.game;
      now = played.now;
    }
    expect(g.lastChallenge).toMatchObject({ round: 5 });
    expect(g.players.every((p) => p.stats.pointsBySource.CHALLENGE === 25)).toBe(true); // five matches of +5
    expect(JSON.stringify(g)).not.toContain('"secret"');
  });

  it("makes a late turn tap harmless while the challenge is open", () => {
    const g = afterRound(FOUR, only("P-06"));
    expect(roll(g, "d", 4, OPEN + 500)).toEqual(g); // a repeat of the roll that ended the round
    expectCode(() => roll(g, "a", 5, OPEN + 500), "STALE_TURN");
  });

  it("skips it when fewer than three people are playing, and goes on", () => {
    const g = afterRound(["a", "b"], STANDARD_CONTENT);
    expect(g.challenge).toBeNull();
    expect(g.lastChallenge).toEqual({ round: 1, id: null, mechanic: null, promptId: null, skipped: true, points: {} });
    expect(g.turn).toMatchObject({ round: 2, playerId: "a" });
  });

  it("leaves automatic players out, and counts only active players for the minimum", () => {
    let g = start(FOUR);
    g.players[3].automatic = true;
    g.players[3].missedActions = 2;
    let now = T0;
    for (const id of ["a", "b", "c"]) {
      now += 1000;
      g = roll(g, id, g.turn!.seq, now, { rng: () => face(3) }); // d is played by the game after c
    }
    expect(g.challenge!.participants).toEqual(["a", "b", "c"]);
    expect(["P-06", "P-11", "P-15"]).toContain(g.challenge!.id); // the easy ones three can play
  });
});

describe("how the challenge is chosen (RC-2)", () => {
  const byId = new Map(STANDARD_CONTENT.challenges.map((def) => [def.id, def]));

  function played(ids: string[], rounds: 5 | 10 | 15, seed: number): string[] {
    const rng = seededRng(seed);
    let g = createGame({ turnTimer: true, playerIds: ids, rounds }, T0, { rng });
    let now = T0;
    const chosen: string[] = [];
    while (g.status === "PLAYING") {
      if (g.turn) ({ game: g, now } = playTurn(g, now, { rng }));
      else {
        chosen.push(g.challenge!.id);
        ({ game: g, now } = closeChallenge(g, now, { rng }));
      }
    }
    return chosen;
  }

  it("draws round 1 only from the easy ones the table can play", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      expect(byId.get(played(FOUR, 5, seed)[0])!.easy, `seed ${seed}`).toBe(true);
      expect(["P-06", "P-11", "P-15"], `seed ${seed}`).toContain(played(["a", "b", "c"], 5, seed)[0]);
    }
  });

  it("never offers a challenge that needs more players than are active", () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      for (const id of played(["a", "b", "c"], 10, seed)) expect(byId.get(id)!.minPlayers).toBeLessThanOrEqual(3);
    }
  });

  it("plays all ten before any repeats, then not one of the last three", () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const chosen = played(FOUR, 15, seed);
      expect(chosen).toHaveLength(15);
      expect(new Set(chosen.slice(0, 10)).size, `seed ${seed}`).toBe(10);
      for (let i = 10; i < 15; i += 1) {
        expect(chosen.slice(Math.max(10, i - 3), i), `seed ${seed} round ${i + 1}`).not.toContain(chosen[i]);
        expect(chosen.slice(7, 10).concat(chosen.slice(10, i)).slice(-3), `seed ${seed} round ${i + 1}`).not.toContain(chosen[i]);
      }
    }
  });

  it("never plays two of a category in a row while another category is still unplayed", () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const chosen = played(FOUR, 10, seed);
      for (let i = 1; i < chosen.length; i += 1) {
        const category = byId.get(chosen[i])!.category;
        if (category !== byId.get(chosen[i - 1])!.category) continue;
        const unplayed = STANDARD_CONTENT.challenges.filter((def) => !chosen.slice(0, i).includes(def.id));
        expect(unplayed.every((def) => def.category === category), `seed ${seed} round ${i + 1}`).toBe(true);
      }
    }
  });

  it("does not repeat a prompt of a challenge until all its prompts have come up", () => {
    const content: Content = {
      ...STANDARD_CONTENT,
      challenges: [{ id: "X", category: "READ_THE_GROUP", mechanic: "MATCH_PICK", pick: "OPTIONS", minPlayers: 3, easy: true, prompts: [{ id: "X-1", options: 3 }, { id: "X-2", options: 3 }, { id: "X-3", options: 3 }] }],
    };
    const rng = seededRng(3);
    let g = createGame({ turnTimer: true, playerIds: FOUR, rounds: 5 }, T0, { rng, content });
    let now = T0;
    const prompts: string[] = [];
    while (g.status === "PLAYING") {
      if (g.turn) ({ game: g, now } = playTurn(g, now, { rng, content }));
      else {
        prompts.push(g.challenge!.promptId as string);
        ({ game: g, now } = closeChallenge(g, now, { rng, content }));
      }
    }
    expect(prompts.slice(0, 3).sort()).toEqual(["X-1", "X-2", "X-3"]);
  });
});

// ---------------------------------------------------------------------------
// Write and vote
// ---------------------------------------------------------------------------

describe("write and vote (catalog M1, RC-5)", () => {
  const content = only("P-01");
  const open = () => afterRound(FOUR, content);
  const write = (g: Game) => g.challenge as WriteVoteChallenge;

  function allWritten(): Game {
    let g = open();
    FOUR.forEach((id, i) => {
      g = submitEntry(g, id, 1, `joke by ${id}`, OPEN + 1000 + i, { rng: () => 0.9999, content }); // identity shuffle
    });
    return g;
  }
  const entryOf = (g: Game, author: string) => write(g).entries.find((e) => e.text === `joke by ${author}`)!.entryId;

  it("opens with forty-five seconds to write and nothing shown", () => {
    const g = open();
    expect(write(g)).toMatchObject({ step: "WRITE", submitted: [], entries: [], voted: [], deadline: OPEN + CHALLENGE_WRITE_SECONDS * 1000 });
    expect(write(g).promptId).toMatch(/^P-01-/);
  });

  it("keeps each text hidden until everybody has written, then shows them without authors", () => {
    let g = submitEntry(open(), "b", 1, "joke by b", OPEN + 1000, { content });
    expect(write(g)).toMatchObject({ step: "WRITE", submitted: ["b"], entries: [] });
    g = allWritten();
    expect(write(g)).toMatchObject({ step: "VOTE", deadline: OPEN + 1003 + CHALLENGE_VOTE_SECONDS * 1000 });
    expect(write(g).entries.map((e) => e.text).sort()).toEqual(["joke by a", "joke by b", "joke by c", "joke by d"]);
    expect(write(g).entries.every((e) => Object.keys(e).sort().join() === "entryId,hidden,text")).toBe(true);
  });

  it("draws the order of the entries, so it says nothing about who wrote first", () => {
    let g = open();
    FOUR.forEach((id, i) => {
      g = submitEntry(g, id, 1, `joke by ${id}`, OPEN + 1000 + i, { rng: () => 0, content });
    });
    expect(write(g).entries.map((e) => e.text)).not.toEqual(["joke by a", "joke by b", "joke by c", "joke by d"]);
  });

  it("cleans what people write: one line, no control characters, at most 140 characters", () => {
    expect(cleanEntry("  hello \n\t world\u0000​ ")).toBe("hello world");
    expect(Array.from(cleanEntry("x".repeat(500)))).toHaveLength(140);
    expect(Array.from(cleanEntry("😀".repeat(200)))).toHaveLength(140);
    expect(cleanEntry("<script>alert(1)</script>")).toBe("<script>alert(1)</script>"); // kept as text; a screen shows it as text
    expect(cleanEntry("   \n ")).toBe("");
    expect(cleanEntry(42)).toBe("");
    const g = submitEntry(open(), "a", 1, "  a   b  ", OPEN + 1000, { content });
    expect(write(g).secret.texts.a).toBe("a b");
    expectCode(() => submitEntry(open(), "a", 1, "   ", OPEN + 1000, { content }), "BAD_INPUT");
  });

  it("counts the first entry of each player and nobody else's", () => {
    const g = submitEntry(open(), "a", 1, "first", OPEN + 1000, { content });
    expect(submitEntry(g, "a", 1, "second", OPEN + 1500, { content })).toEqual(g);
    expectCode(() => submitEntry(g, "zed", 1, "hi", OPEN + 1500, { content }), "NOT_ALLOWED");
  });

  it("gives the podium to the entries with most votes, ties sharing a place", () => {
    let g = allWritten();
    g = voteEntry(g, "b", 1, entryOf(g, "a"), OPEN + 5000, { content });
    g = voteEntry(g, "c", 1, entryOf(g, "a"), OPEN + 5001, { content });
    g = voteEntry(g, "a", 1, entryOf(g, "b"), OPEN + 5002, { content });
    expect(write(g).voted).toEqual(["b", "c", "a"]);
    g = voteEntry(g, "d", 1, entryOf(g, "c"), OPEN + 5003, { content });
    expect(g.challenge).toBeNull();
    expect(g.lastChallenge).toMatchObject({ round: 1, id: "P-01", mechanic: "WRITE_VOTE", skipped: false, points: { a: 10, b: 6, c: 6 } });
    expect(scores(g)).toEqual({ a: 12, b: 8, c: 8, d: 2 });
    // the result names the authors and the votes
    expect([...g.lastChallenge!.entries!].sort((x, y) => x.playerId.localeCompare(y.playerId))).toEqual([
      { playerId: "a", text: "joke by a", votes: 2, hidden: false },
      { playerId: "b", text: "joke by b", votes: 1, hidden: false },
      { playerId: "c", text: "joke by c", votes: 1, hidden: false },
      { playerId: "d", text: "joke by d", votes: 0, hidden: false },
    ]);
    expect(g.ledger.filter((e) => e.source === "CHALLENGE").map((e) => [e.playerId, e.applied, e.spaceId, e.round])).toEqual([
      ["a", 10, null, 1],
      ["b", 6, null, 1],
      ["c", 6, null, 1],
    ]);
    expect(g.turn).toMatchObject({ round: 2, playerId: "a" });
  });

  it("lets nobody vote for their own entry, twice, or for an entry that does not exist", () => {
    const g = allWritten();
    expectCode(() => voteEntry(g, "a", 1, entryOf(g, "a"), OPEN + 5000, { content }), "NOT_ALLOWED");
    expectCode(() => voteEntry(g, "a", 1, 99, OPEN + 5000, { content }), "BAD_INPUT");
    expectCode(() => voteEntry(g, "zed", 1, entryOf(g, "a"), OPEN + 5000, { content }), "NOT_ALLOWED");
    const voted = voteEntry(g, "a", 1, entryOf(g, "b"), OPEN + 5000, { content });
    expect(voteEntry(voted, "a", 1, entryOf(g, "c"), OPEN + 5100, { content })).toEqual(voted);
    expectCode(() => voteEntry(open(), "a", 1, 1, OPEN + 500, { content }), "WRONG_PHASE"); // still writing
  });

  it("closes the writing at its deadline with whoever wrote, and skips it when fewer than two did (RC-6; founder, 2026-12-19)", () => {
    let three = open();
    for (const id of ["a", "b", "c"]) three = submitEntry(three, id, 1, `joke by ${id}`, OPEN + 1000, { content });
    three = tick(three, OPEN + CHALLENGE_WRITE_SECONDS * 1000, { content });
    expect(write(three)).toMatchObject({ step: "VOTE" });
    expect(write(three).entries).toHaveLength(3);
    expect(write(three).participants).toEqual(FOUR); // d wrote nothing and can still vote
    // two of the four wrote: the game is played, and the two who wrote nothing can still vote
    let pair = open();
    for (const id of ["a", "b"]) pair = submitEntry(pair, id, 1, `joke by ${id}`, OPEN + 1000, { content });
    pair = tick(pair, OPEN + CHALLENGE_WRITE_SECONDS * 1000, { content });
    expect(write(pair)).toMatchObject({ step: "VOTE" });
    expect(write(pair).entries).toHaveLength(2);
    expect(write(pair).participants).toEqual(FOUR);
    let two = open();
    two = submitEntry(two, "a", 1, "joke by a", OPEN + 1000, { content });
    two = tick(two, OPEN + CHALLENGE_WRITE_SECONDS * 1000, { content });
    expect(two.lastChallenge).toMatchObject({ id: "P-01", skipped: true, points: {} });
    expect(two.lastChallenge!.entries).toBeUndefined(); // nothing is revealed
    expect(scores(two)).toEqual({ a: 2, b: 2, c: 2, d: 2 });
    expect(two.turn).toMatchObject({ round: 2 });
  });

  it("shows no countdown that hurries anyone, and the host goes on with whoever took part (founder, 2026-12-19)", () => {
    expect(CHALLENGE_WRITE_SECONDS).toBeGreaterThanOrEqual(600);
    expect(CHALLENGE_VOTE_SECONDS).toBeGreaterThanOrEqual(600);
    let g = open();
    for (const id of ["a", "b"]) g = submitEntry(g, id, 1, `joke by ${id}`, OPEN + 1000, { content });
    g = tick(g, OPEN + 120_000, { content }); // two minutes later nothing has moved on its own
    expect(write(g)).toMatchObject({ step: "WRITE", submitted: ["a", "b"] });
    g = closeChallengeStep(g, 1, OPEN + 121_000, { content });
    expect(write(g)).toMatchObject({ step: "VOTE" });
    expect(write(g).entries).toHaveLength(2);
    g = voteEntry(g, "c", 1, entryOf(g, "a"), OPEN + 122_000, { content });
    g = closeChallengeStep(g, 1, OPEN + 123_000, { content }); // b and d did not vote
    expect(g.lastChallenge).toMatchObject({ skipped: false, points: { a: 10 } });
    expect(closeChallengeStep(g, 1, OPEN + 124_000, { content })).toEqual(g); // a late press changes nothing
  });

  it("closes the vote at its deadline with the votes cast; an entry nobody voted for does not place", () => {
    let g = allWritten();
    g = voteEntry(g, "b", 1, entryOf(g, "a"), OPEN + 5000, { content });
    g = tick(g, write(g).deadline!, { content });
    expect(g.lastChallenge).toMatchObject({ skipped: false, points: { a: 10 } });
    expect(g.players.map((p) => p.missedActions)).toEqual([0, 0, 0, 0]); // not voting is not an absence
  });

  it("lets the host hide an entry: it no longer counts and whoever voted for it votes again", () => {
    let g = allWritten();
    const bad = entryOf(g, "a");
    g = voteEntry(g, "b", 1, bad, OPEN + 5000, { content });
    g = hideEntry(g, 1, bad, OPEN + 5500, { content });
    expect(write(g).entries.find((e) => e.entryId === bad)).toEqual({ entryId: bad, text: "", hidden: true });
    expect(write(g).voted).toEqual([]);
    expect(hideEntry(g, 1, bad, OPEN + 5600, { content })).toEqual(g);
    expectCode(() => voteEntry(g, "c", 1, bad, OPEN + 6000, { content }), "BAD_INPUT");
    g = voteEntry(g, "b", 1, entryOf(g, "c"), OPEN + 6000, { content });
    g = tick(g, write(g).deadline!, { content });
    expect(g.lastChallenge!.points).toEqual({ c: 10 });
    expect(g.lastChallenge!.entries!.find((e) => e.playerId === "a")).toEqual({ playerId: "a", text: "", votes: 0, hidden: true });
  });

  it("gives a hidden entry nothing even when whoever voted for it never votes again", () => {
    let g = allWritten();
    const bad = entryOf(g, "a");
    g = voteEntry(g, "b", 1, bad, OPEN + 5000, { content });
    g = voteEntry(g, "c", 1, bad, OPEN + 5001, { content });
    g = voteEntry(g, "a", 1, entryOf(g, "d"), OPEN + 5002, { content });
    g = hideEntry(g, 1, bad, OPEN + 5500, { content });
    g = tick(g, write(g).deadline!, { content }); // b and c do not vote again
    expect(g.lastChallenge!.points).toEqual({ d: 10 });
    expect(g.lastChallenge!.entries!.find((e) => e.playerId === "a")).toMatchObject({ votes: 0, hidden: true });
  });
});

// ---------------------------------------------------------------------------
// Secret picks
// ---------------------------------------------------------------------------

describe("Majority and Most Likely (catalog M2, match)", () => {
  const content = only("P-06");
  const pick = (g: Game) => g.challenge as PickChallenge;

  it("opens with the prompt's options and twenty seconds, picks hidden", () => {
    const g = afterRound(FOUR, content, [0]); // the first prompt has 3 options
    expect(pick(g)).toMatchObject({ mechanic: "MATCH_PICK", promptId: "P-06-01", options: 3, optionPlayers: null, picked: [], deadline: OPEN + 20_000 });
    const picked = pickOption(g, "a", 1, 2, OPEN + 1000, { content });
    expect(pick(picked).picked).toEqual(["a"]);
    expect(Object.keys(pick(picked)).includes("picks")).toBe(false);
  });

  it("pays 5 to everybody who chose what most chose", () => {
    let g = afterRound(FOUR, content, [0]);
    g = pickOption(g, "a", 1, 1, OPEN + 1000, { content });
    g = pickOption(g, "b", 1, 1, OPEN + 1001, { content });
    g = pickOption(g, "c", 1, 0, OPEN + 1002, { content });
    g = pickOption(g, "d", 1, 1, OPEN + 1003, { content });
    expect(g.lastChallenge).toMatchObject({ mechanic: "MATCH_PICK", points: { a: 5, b: 5, d: 5 }, picks: { a: 1, b: 1, c: 0, d: 1 } });
    expect(scores(g)).toEqual({ a: 7, b: 7, c: 2, d: 7 });
  });

  it("lets every tied answer win", () => {
    let g = afterRound(FOUR, content, [0]);
    g = pickOption(g, "a", 1, 0, OPEN + 1000, { content });
    g = pickOption(g, "b", 1, 0, OPEN + 1001, { content });
    g = pickOption(g, "c", 1, 2, OPEN + 1002, { content });
    g = pickOption(g, "d", 1, 2, OPEN + 1003, { content });
    expect(g.lastChallenge!.points).toEqual({ a: 5, b: 5, c: 5, d: 5 });
  });

  it("takes the first pick only, and only a real option from somebody in the challenge", () => {
    const g = afterRound(FOUR, content, [0]);
    const once = pickOption(g, "a", 1, 0, OPEN + 1000, { content });
    expect(pickOption(once, "a", 1, 2, OPEN + 1100, { content })).toEqual(once);
    for (const bad of [3, -1, 1.5, "1"]) expectCode(() => pickOption(g, "a", 1, bad as number, OPEN + 1000, { content }), "BAD_INPUT");
    expectCode(() => pickOption(g, "zed", 1, 0, OPEN + 1000, { content }), "NOT_ALLOWED");
  });

  it("closes at the deadline with the picks made, and skips it when fewer than two picked", () => {
    let g = afterRound(FOUR, content, [0]);
    for (const id of ["a", "b", "c"]) g = pickOption(g, id, 1, 0, OPEN + 1000, { content });
    expect(tick(g, OPEN + 20_000, { content }).lastChallenge).toMatchObject({ skipped: false, points: { a: 5, b: 5, c: 5 } });
    let few = afterRound(FOUR, content, [0]);
    for (const id of ["a", "b"]) few = pickOption(few, id, 1, 0, OPEN + 1000, { content });
    expect(tick(few, OPEN + 20_000, { content }).lastChallenge).toMatchObject({ skipped: false, points: { a: 5, b: 5 } }); // founder, 2026-12-19
    const one = pickOption(afterRound(FOUR, content, [0]), "a", 1, 0, OPEN + 1000, { content });
    expect(tick(one, OPEN + 20_000, { content }).lastChallenge).toMatchObject({ skipped: true, points: {} });
  });

  it("offers the players themselves in Most Likely", () => {
    const g = afterRound(FOUR, only("P-07"));
    expect(pick(g)).toMatchObject({ mechanic: "MATCH_PICK", options: 4, optionPlayers: FOUR });
    let m = g;
    FOUR.forEach((id, i) => {
      m = pickOption(m, id, 1, i === 3 ? 0 : 2, OPEN + 1000 + i, { content: only("P-07") }); // three say "c"
    });
    expect(m.lastChallenge!.points).toEqual({ a: 5, b: 5, c: 5 }); // whoever picked the most-picked player; c gets it for picking, not for being picked
  });
});

describe("the Lonely Number and Safe or Risky (catalog P-09, P-10)", () => {
  function picks(id: "P-09" | "P-10", values: Record<string, number>): Game {
    const content = only(id);
    let g = afterRound(FOUR, content);
    Object.entries(values).forEach(([player, value], i) => {
      g = pickOption(g, player, 1, value, OPEN + 1000 + i, { content });
    });
    return g;
  }

  it("gives 10 to the lowest number that only one player chose", () => {
    expect(picks("P-09", { a: 1, b: 1, c: 2, d: 5 }).lastChallenge).toMatchObject({ mechanic: "LONELY_NUMBER", points: { c: 10 } });
    expect(picks("P-09", { a: 3, b: 7, c: 9, d: 10 }).lastChallenge!.points).toEqual({ a: 10 });
    expect(picks("P-09", { a: 1, b: 1, c: 4, d: 4 }).lastChallenge).toMatchObject({ skipped: false, points: {} }); // nobody alone
  });

  it("takes numbers from 1 to 10 only", () => {
    const content = only("P-09");
    const g = afterRound(FOUR, content);
    expect((g.challenge as PickChallenge).options).toBe(10);
    for (const bad of [0, 11]) expectCode(() => pickOption(g, "a", 1, bad, OPEN + 1000, { content }), "BAD_INPUT");
    expect((pickOption(g, "a", 1, 10, OPEN + 1000, { content }).challenge as PickChallenge).picked).toEqual(["a"]);
  });

  it("pays the risky ones 10 when at most a third took the risk, and the safe ones 3", () => {
    const g = picks("P-10", { a: 1, b: 0, c: 0, d: 0 });
    expect(g.lastChallenge).toMatchObject({ mechanic: "SAFE_RISKY", points: { a: 10, b: 3, c: 3, d: 3 } });
    expect(scores(g)).toEqual({ a: 12, b: 5, c: 5, d: 5 });
  });

  it("takes 5 from the risky ones when too many took the risk, never more than they have", () => {
    const g = picks("P-10", { a: 1, b: 1, c: 0, d: 0 });
    expect(g.lastChallenge!.points).toEqual({ a: -2, b: -2, c: 3, d: 3 }); // they had 2 points each
    expect(scores(g)).toEqual({ a: 0, b: 0, c: 5, d: 5 });
    expect(g.ledger.filter((e) => e.source === "CHALLENGE" && e.playerId === "a")[0]).toMatchObject({ requested: -5, applied: -2 });
  });
});

// ---------------------------------------------------------------------------
// Stop the Clock
// ---------------------------------------------------------------------------

describe("Stop the Clock (catalog M3)", () => {
  const content = only("P-11");
  const open = () => afterRound(FOUR, content);
  const clock = (g: Game) => g.challenge as TimedTapChallenge;
  const GO = OPEN + 4000;
  const start = (g: Game, id: string, at = GO) => startClock(g, id, 1, at, { content });
  /** Starts at GO and stops `ms` later by the phone's count; the request arrives 40 ms after that. */
  const tap = (g: Game, id: string, ms: number) => tapClock(start(g, id), id, 1, ms, GO + ms + 40, { content });

  it("waits for each player to start their own clock, and asks them to stop it at ten", () => {
    const g = open();
    expect(clock(g)).toMatchObject({ mechanic: "TIMED_TAP", targetMs: 10000, started: [], tapped: [], deadline: OPEN + 60_000 });
    expectCode(() => tapClock(g, "a", 1, 10000, GO, { content }), "WRONG_PHASE");
    const going = start(g, "a");
    expect(clock(going).started).toEqual(["a"]);
    expect(clock(going).tapped).toEqual([]);
    expect(start(going, "a", GO + 2000)).toEqual(going); // the first start counts
  });

  it("ranks the stops by how close they were", () => {
    let g = open();
    g = tap(g, "a", 10100); // off by 100
    g = tap(g, "b", 9990); // off by 10
    g = tap(g, "c", 11000); // off by 1000
    expect(clock(g).tapped).toEqual(["a", "b", "c"]);
    expect(JSON.stringify({ ...clock(g), secret: null })).not.toContain("10100");
    g = tap(g, "d", 9700); // off by 300
    expect(g.lastChallenge).toMatchObject({ mechanic: "TIMED_TAP", points: { b: 10, a: 6, d: 3 }, offBy: { a: 100, b: 10, c: 1000, d: 300 } });
  });

  it("counts one stop each, and believes the phone only within the latency window of what the server saw", () => {
    const g = tap(open(), "a", 10000);
    expect(tapClock(g, "a", 1, 9000, GO + 9000, { content })).toEqual(g);
    const claimed = (ms: number, seen: number) => clock(tapClock(start(open(), "b"), "b", 1, ms, GO + seen, { content })).secret.taps.b;
    expect(claimed(10000, 12000)).toBe(11750); // claims far less than passed
    expect(claimed(14000, 10200)).toBe(10450); // claims far more
    expect(claimed(10000, 10200)).toBe(10000); // inside the window
    expect(claimed(Number.NaN, 10200)).toBe(10200);
  });

  it("closes at the deadline with whoever stopped, and skips it when fewer than two did", () => {
    let g = open();
    for (const [id, ms] of [["a", 10000], ["b", 10400], ["c", 8000]] as const) g = tap(g, id, ms);
    expect(tick(g, OPEN + 60_000, { content }).lastChallenge).toMatchObject({ skipped: false, points: { a: 10, b: 6 } }); // three ranked: two places
    const two = tap(tap(open(), "a", 10000), "b", 10100);
    expect(tick(two, OPEN + 60_000, { content }).lastChallenge).toMatchObject({ skipped: false, points: { a: 10, b: 6 } }); // founder, 2026-12-19
    const one = tap(open(), "a", 10000);
    expect(tick(one, OPEN + 60_000, { content }).lastChallenge).toMatchObject({ skipped: true });
  });
});

// ---------------------------------------------------------------------------
// Quiz
// ---------------------------------------------------------------------------

describe("Quick questions and True or False (catalog M4)", () => {
  const math = only("P-14");
  const quiz = (g: Game) => g.challenge as QuizChallenge;
  const READY = () => OPEN + 3000;

  /** Each player answers every question: `right[id]` says how many they get right, `ms[id]` how long each takes. */
  function run(content: Content, right: Record<string, number>, ms: Record<string, number>): Game {
    let g = afterRound(FOUR, content);
    for (let i = 0; g.challenge && i < 10; i += 1) {
      const c = quiz(g);
      const opened = c.openedAt;
      const q = c.questions[i];
      const key = q.kind === "CHOICE" ? rightChoice(q) : c.secret.keys[i];
      const wrong = typeof key === "number" ? (key + 1) % 4 : !key;
      for (const id of [...FOUR].sort((x, y) => ms[x] - ms[y])) {
        if (!g.challenge || ms[id] < 0) continue;
        g = answerQuiz(g, id, 1, i, i < right[id] ? key : wrong, opened + ms[id], { content });
      }
      if (g.challenge && quiz(g).index === i) g = tick(g, quiz(g).deadline!, { content });
    }
    return g;
  }

  it("opens five questions with their answers kept on the server", () => {
    const g = afterRound(FOUR, math);
    const c = quiz(g);
    expect(c).toMatchObject({ mechanic: "QUIZ", index: 0, openedAt: OPEN + 3000, deadline: OPEN + 18_000, answered: { a: 0, b: 0, c: 0, d: 0 } });
    expect(c.questions).toHaveLength(5);
    c.questions.forEach((q, i) => {
      expect(Object.keys(q).sort()).toEqual(["id", "kind", "order"]);
      expect(q.kind === "CHOICE" && rightChoice(q)).toBe(c.secret.keys[i]);
    });
    expect(JSON.stringify({ ...c, secret: null })).not.toContain("keys");
  });

  it("opens the next question when everybody has answered, and not before", () => {
    let g = afterRound(FOUR, math);
    for (const id of ["a", "b", "c"]) g = answerQuiz(g, id, 1, 0, 2, READY() + 1000, { content: math });
    expect(quiz(g)).toMatchObject({ index: 0, answered: { a: 1, b: 1, c: 1, d: 0 } });
    g = answerQuiz(g, "d", 1, 0, 2, READY() + 2500, { content: math });
    expect(quiz(g)).toMatchObject({ index: 1, openedAt: READY() + 2500, deadline: READY() + 2500 + 15_000 });
  });

  it("ranks by right answers, then by the lower total time", () => {
    const g = run(math, { a: 5, b: 5, c: 3, d: 0 }, { a: 3000, b: 1000, c: 500, d: 800 });
    expect(g.lastChallenge).toMatchObject({
      mechanic: "QUIZ",
      points: { b: 10, a: 6, c: 3 },
      quiz: { a: { correct: 5, ms: 15_000 }, b: { correct: 5, ms: 5000 }, c: { correct: 3, ms: 2500 }, d: { correct: 0, ms: 4000 } },
    });
    expect(g.challenge).toBeNull();
    expect(JSON.stringify(g)).not.toContain('"secret"');
  });

  it("gives nothing for no right answers, and shares a place on an exact tie", () => {
    const g = run(math, { a: 4, b: 4, c: 0, d: 0 }, { a: 1000, b: 1000, c: 1000, d: 1000 });
    expect(g.lastChallenge!.points).toEqual({ a: 10, b: 10 });
  });

  it("counts a question that runs out as wrong, and leaves out whoever answered nothing", () => {
    const g = run(math, { a: 5, b: 2, c: 1, d: 0 }, { a: 1000, b: 1000, c: 1000, d: -1 }); // d never answers
    expect(g.lastChallenge!.quiz).toEqual({ a: { correct: 5, ms: 5000 }, b: { correct: 2, ms: 5000 }, c: { correct: 1, ms: 5000 } });
    expect(g.lastChallenge!.points).toEqual({ a: 10, b: 6 }); // three took part: two places
    expect(g.players.map((p) => p.missedActions)).toEqual([0, 0, 0, 0]);
  });

  it("refuses an answer before the question opens, to another question, of the wrong kind, or from a stranger", () => {
    const g = afterRound(FOUR, math);
    expectCode(() => answerQuiz(g, "a", 1, 0, 2, READY() - 1, { content: math }), "WRONG_PHASE");
    expectCode(() => answerQuiz(g, "a", 1, 1, 2, READY() + 100, { content: math }), "WRONG_PHASE");
    expectCode(() => answerQuiz(g, "a", 1, 0, true, READY() + 100, { content: math }), "BAD_INPUT");
    expectCode(() => answerQuiz(g, "a", 1, 0, 2.5, READY() + 100, { content: math }), "BAD_INPUT");
    expectCode(() => answerQuiz(g, "zed", 1, 0, 2, READY() + 100, { content: math }), "NOT_ALLOWED");
    const once = answerQuiz(g, "a", 1, 0, 1, READY() + 100, { content: math });
    expect(answerQuiz(once, "a", 1, 0, 2, READY() + 200, { content: math })).toEqual(once);
  });

  it("asks six different statements in True or False and takes only true or false", () => {
    const content = only("P-15");
    const g = afterRound(FOUR, content);
    const c = quiz(g);
    expect(c.questions).toHaveLength(6);
    expect(new Set(c.questions.map((q) => (q.kind === "TRUE_FALSE" ? q.promptId : ""))).size).toBe(6);
    expect(c.questions.every((q) => Object.keys(q).sort().join() === "kind,promptId")).toBe(true);
    expectCode(() => answerQuiz(g, "a", 1, 0, 1, READY() + 100, { content }), "BAD_INPUT");
    const done = run(content, { a: 6, b: 3, c: 2, d: 1 }, { a: 900, b: 900, c: 900, d: 900 });
    expect(done.lastChallenge!.points).toEqual({ a: 10, b: 6, c: 3 });
  });
});

// ---------------------------------------------------------------------------
// Across challenges
// ---------------------------------------------------------------------------

describe("challenge commands and their round (RC-1, TN-3)", () => {
  const content = only("P-06");

  it("ignore a tap that arrives after the challenge closed, and never land on the next one", () => {
    let g = afterRound(FOUR, content, [0]);
    FOUR.forEach((id, i) => {
      g = pickOption(g, id, 1, 0, OPEN + 1000 + i, { content });
    });
    expect(g.challenge).toBeNull();
    expect(pickOption(g, "a", 1, 2, OPEN + 5000, { content })).toEqual(g);
    expectCode(() => pickOption(g, "a", 2, 0, OPEN + 5000, { content }), "WRONG_PHASE"); // round 2 has no challenge yet
  });

  it("ignore a tap of the last round when the next round's challenge is already open", () => {
    let g = afterRound(FOUR, content, [0]);
    let now = OPEN;
    ({ game: g, now } = closeChallenge(g, now, { content }));
    while (g.turn) ({ game: g, now } = playTurn(g, now, { rng: () => face(3), content }));
    expect(g.challenge).toMatchObject({ round: 2, picked: [] });
    const late = pickOption(g, "a", 1, 2, now + 100, { content });
    expect(late).toEqual(g); // it did not land on round 2's challenge
    expect((pickOption(g, "a", 2, 2, now + 100, { content }).challenge as PickChallenge).picked).toEqual(["a"]);
  });

  it("refuse a command of another kind of challenge", () => {
    const g = afterRound(FOUR, content, [0]);
    expectCode(() => submitEntry(g, "a", 1, "hello", OPEN + 1000, { content }), "WRONG_PHASE");
    expectCode(() => voteEntry(g, "a", 1, 1, OPEN + 1000, { content }), "WRONG_PHASE");
    expectCode(() => tapClock(g, "a", 1, OPEN + 900, OPEN + 1000, { content }), "WRONG_PHASE");
    expectCode(() => answerQuiz(g, "a", 1, 0, 1, OPEN + 1000, { content }), "WRONG_PHASE");
    expectCode(() => hideEntry(g, 1, 1, OPEN + 1000, { content }), "WRONG_PHASE");
    expectCode(() => pickOption(afterRound(FOUR, only("P-01")), "a", 1, 0, OPEN + 1000, { content: only("P-01") }), "WRONG_PHASE");
  });

  it("bring a player back from automatic, like any tap (TN-8)", () => {
    const g0 = afterRound(FOUR, content, [0]);
    const g1 = JSON.parse(JSON.stringify(g0)) as Game;
    g1.players[0].missedActions = 1;
    expect(pickOption(g1, "a", 1, 0, OPEN + 1000, { content }).players[0].missedActions).toBe(0);
  });

  it("do not mutate their input", () => {
    const freeze = <T>(value: T): T => {
      if (value && typeof value === "object") {
        Object.values(value as object).forEach(freeze);
        Object.freeze(value);
      }
      return value;
    };
    const deps: Partial<Deps> = { content };
    const g = freeze(afterRound(FOUR, content, [0]));
    expect(() => pickOption(g, "a", 1, 0, OPEN + 1000, deps)).not.toThrow();
    expect(() => tick(g, OPEN + 20_000, deps)).not.toThrow();
  });

  it("use the standard catalog of ten challenges over four mechanics", () => {
    const defs: readonly ChallengeDef[] = STANDARD_CONTENT.challenges;
    expect(defs.map((d) => d.id)).toEqual(["P-01", "P-02", "P-03", "P-06", "P-07", "P-09", "P-10", "P-11", "P-14", "P-19", "P-20", "P-21", "P-22", "P-15"]);
    expect(new Set(defs.map((d) => d.mechanic)).size).toBe(6); // write and vote, three kinds of pick, tap, quiz
    expect(defs.filter((d) => d.easy).map((d) => d.id)).toEqual(["P-06", "P-07", "P-09", "P-10", "P-11", "P-15"]);
  });
});
