import { cleanDrawing } from "../lib/level33/drawing";
import type { DuelEvent } from "../lib/level33/types";
import { describe, expect, it } from "vitest";

import { sidesOf } from "../lib/level33/challenges";
import { STANDARD_CONTENT } from "../lib/level33/content";
import { createGame, roll, answerDuel, readyDuel, submitEntry, chooseOption, pickOption, skipWait, startChallenge, takeShot, tick } from "../lib/level33/game";
import { projectGame } from "../lib/level33/projection";
import { Level33Error } from "../lib/level33/types";
import type { Color, Content, Game, GameInput } from "../lib/level33/types";

/**
 * URBANO Level 33: the colours of a round and the sides they make, and the
 * shot an adult game offers on a Choice space (founder, 2026-12-12).
 */

const T0 = 1_800_000_000_000;
const face = (n: number) => (n - 1) / 6 + 0.01;
const FOUR = ["a", "b", "c", "d"];
const majority: Content = { ...STANDARD_CONTENT, challenges: STANDARD_CONTENT.challenges.filter((c) => c.id === "P-06") };

function start(ids: string[], options: Partial<GameInput> = {}): Game {
  return createGame({ turnTimer: true, playerIds: ids, rounds: 5, ...options }, T0, { rng: () => 0.9999 });
}

function edit(game: Game, change: (g: Game) => void): Game {
  const g = JSON.parse(JSON.stringify(game)) as Game;
  change(g);
  return g;
}

/** The player in turn is put one step before `spaceId` and rolls a 1; `after` feeds the draws that follow. */
function landOn(game: Game, spaceId: number, after: number[] = [], content: Content = majority): Game {
  const turn = game.turn!;
  const g = edit(game, (m) => {
    m.players.find((p) => p.id === turn.playerId)!.position = spaceId - 1;
  });
  let i = 0;
  const values = [face(1), ...after];
  return roll(g, turn.playerId, turn.seq, T0 + 1000, { rng: () => (i < values.length ? values[i++] : 0), content });
}

/** A whole round of plain spaces: 3 is +2 (blue), 10 is -2 (red). */
function roundOf(colors: Color[], content: Content = majority): Game {
  let g = start(FOUR.slice(0, colors.length));
  for (const color of colors) g = landOn(g, color === "BLUE" ? 3 : 10, [], content);
  return g;
}

describe("the colour a move leaves", () => {
  it("is blue for points won and for the Center, red for points lost and traps", () => {
    let g = start(FOUR);
    g = landOn(g, 3);
    g = landOn(g, 10);
    g = landOn(g, 4); // a trap
    expect(g.colors).toEqual({ a: "BLUE", b: "RED", c: "RED" });
    expect(landOn(g, 32).colors.d).toBe("BLUE"); // the last move opens the challenge
  });

  it("is red on whatever opens a game, the trap and the bad wheel, with nothing drawn (founder, 2026-12-13)", () => {
    // Truth or Dare, Duel, Choice and the bad wheel, whatever chance says
    for (const space of [2, 5, 14, 20]) {
      for (const u of [0.1, 0.9]) expect(landOn(start(FOUR), space, [0, u, u]).colors).toEqual({ a: "RED" });
    }
    expect(projectGame(landOn(start(FOUR), 2), "b", T0 + 1000).colors).toEqual({ a: "RED" });
  });

  it("is blue on the lucky wheel, and for a choice that earns points", () => {
    expect(landOn(start(FOUR), 7, [0, 0.5]).colors).toEqual({ a: "BLUE" });
    const onChoice = landOn(start(FOUR), 14, [0]);
    const safe = chooseOption(onChoice, "a", 1, 0, T0 + 2000);
    expect(safe.colors).toEqual({ a: "BLUE" });
    expect(safe.lastMove).toMatchObject({ playerId: "a", color: "BLUE" });
    expect(chooseOption(onChoice, "a", 1, 1, T0 + 2000, { rng: () => 0.99 }).colors).toEqual({ a: "RED" }); // the gamble lost
  });

  it("is blue for whoever takes the shot themselves and red for whoever sends it", () => {
    const onShot = landOn(start(FOUR, { adultMode: true }), 14);
    expect(onShot.colors).toEqual({ a: "RED" });
    expect(takeShot(onShot, "a", 1, null, T0 + 2000).colors).toEqual({ a: "BLUE" });
    expect(takeShot(onShot, "a", 1, "b", T0 + 2000).colors).toEqual({ a: "RED" });
  });

  it("is forgotten when the next round starts", () => {
    const g = roundOf(["BLUE", "BLUE", "BLUE", "BLUE"]);
    expect(Object.keys(g.colors)).toHaveLength(4);
    expect(tick(g, T0 + 60_000, { content: majority }).colors).toEqual({});
  });
});

describe("the format the colours make", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);
  const format = (players: number, red: number) => {
    const g = start(ids(players));
    g.colors = Object.fromEntries(ids(players).map((id, i) => [id, i < red ? "RED" : "BLUE"]));
    return sidesOf(g, ids(players)).format;
  };

  it("goes by the smaller side: nobody, one, two in a table of eight or more, or a team", () => {
    expect([0, 1, 2, 4, 5].map((red) => format(10, red))).toEqual(["ALL", "ONE_VS_ALL", "IMPOSTOR", "TEAMS", "TEAMS"]);
    expect(format(8, 2)).toBe("IMPOSTOR");
    expect(format(7, 2)).toBe("TEAMS");
    expect(format(4, 2)).toBe("TEAMS");
    expect(format(10, 9)).toBe("ONE_VS_ALL");
    expect(format(10, 10)).toBe("ALL");
  });

  it("counts only those who take part", () => {
    const g = start(FOUR);
    g.colors = { a: "RED", b: "BLUE", c: "BLUE", d: "BLUE" };
    expect(sidesOf(g, ["b", "c", "d"])).toEqual({ format: "ALL", sides: null });
    expect(sidesOf(g, FOUR)).toEqual({ format: "ONE_VS_ALL", sides: { BLUE: ["b", "c", "d"], RED: ["a"] } });
  });
});

describe("a challenge played by sides", () => {
  const pickAll = (g: Game, picks: Record<string, number>) => {
    let m = g;
    for (const [id, value] of Object.entries(picks)) m = pickOption(m, id, 1, value, T0 + 2000, { content: majority });
    return m;
  };

  it("opens with the two colours facing each other", () => {
    const g = roundOf(["BLUE", "RED", "RED", "BLUE"]);
    expect(g.challenge).toMatchObject({ format: "TEAMS", sides: { BLUE: ["a", "d"], RED: ["b", "c"] } });
    expect(projectGame(g, "a", T0 + 2000).challenge).toMatchObject({ format: "TEAMS", sides: { BLUE: ["a", "d"], RED: ["b", "c"] } });
  });

  it("gives 10 to every member of the side with the better average, whatever its size", () => {
    // b alone picks something else: the three win
    const g = pickAll(roundOf(["BLUE", "RED", "BLUE", "BLUE"]), { a: 1, b: 0, c: 1, d: 1 });
    expect(g.lastChallenge).toMatchObject({ format: "ONE_VS_ALL", winner: "BLUE" });
    const lone = pickAll(roundOf(["BLUE", "RED", "BLUE", "BLUE"]), { a: 0, b: 1, c: 1, d: 2 });
    expect(lone.lastChallenge).toMatchObject({ winner: "RED", points: { b: 10 } });
    expect(Object.keys(lone.lastChallenge!.points)).toEqual(["b"]);
  });

  it("gives nothing when the two sides do equally well", () => {
    const g = pickAll(roundOf(["BLUE", "RED", "RED", "BLUE"]), { a: 1, b: 1, c: 0, d: 0 });
    expect(g.lastChallenge).toMatchObject({ winner: null, points: {} });
  });

  it("is everybody against everybody, paid one by one, when all share a colour", () => {
    const g = pickAll(roundOf(["RED", "RED", "RED", "RED"]), { a: 1, b: 1, c: 1, d: 0 });
    expect(g.lastChallenge).toMatchObject({ format: "ALL", points: { a: 5, b: 5, c: 5 } });
    expect(g.lastChallenge!.winner).toBeUndefined();
  });
});

describe("the shot of an adult game, on a Choice space", () => {
  const open = (options: Partial<GameInput> = { adultMode: true }) => landOn(start(["a", "b", "c"], options), 14);
  const take = (g: Game, target: string | null) => takeShot(g, "a", 1, target, T0 + 2000);
  const score = (g: Game) => g.players.find((p) => p.id === "a")!.score;

  it("takes the place of the Choice card only in adult mode", () => {
    expect(open().turn!.event).toEqual({ kind: "SHOT", candidates: ["b", "c"] });
    expect(open({ adultMode: false }).turn!.event!.kind).toBe("CHOICE");
  });

  it("pays 3 to whoever takes it, and nothing to whoever sends it", () => {
    const mine = take(open(), null);
    expect(mine.lastEvent).toMatchObject({ kind: "SHOT", targetId: null, automatic: false, points: 3 });
    expect(score(mine)).toBe(3);
    const sent = take(open(), "c");
    expect(sent.lastEvent).toMatchObject({ targetId: "c", points: 0 });
    expect(score(sent)).toBe(0);
  });

  it("can only be sent to somebody else who is playing, and only by the player in turn", () => {
    for (const target of ["a", "zz"]) expect(() => take(open(), target)).toThrow(Level33Error);
    expect(() => takeShot(open(), "b", 1, null, T0 + 2000)).toThrow(Level33Error);
  });

  it("makes nobody drink and pays nothing when the clock runs out", () => {
    const g = tick(open(), T0 + 60_000);
    expect(g.lastEvent).toMatchObject({ kind: "SHOT", targetId: null, automatic: true, points: 0 });
  });
});

describe("without a turn timer, the product's default (founder, 2026-12-13)", () => {
  const free = () => createGame({ playerIds: FOUR, rounds: 5 }, T0, { rng: () => 0.9999 });
  const LATER = T0 + 3_600_000;

  it("never hurries the player in turn, also on a space of their own", () => {
    expect(free().turn!.deadline).toBeNull();
    expect(tick(free(), LATER)).toEqual(free());
    const card = landOn(free(), 2);
    expect(card.turn!.deadline).toBeNull();
    expect(tick(card, LATER).turn!.event!.kind).toBe("TRUTH_OR_DARE");
  });

  it("can be moved on by hand, which counts as a missed turn", () => {
    const g = skipWait(free(), 1, LATER, { rng: () => face(3) });
    expect(g.lastMove).toMatchObject({ turnSeq: 1, playerId: "a", die: 3, path: [1, 2, 3], points: 2, color: "BLUE" });
    expect(g.players.find((p) => p.id === "a")!.missedActions).toBe(1);
  });

  it("waits for somebody to start the round's game, then times it", () => {
    let g = free();
    for (let i = 0; i < 4; i += 1) g = landOn(g, 3);
    expect(g.challenge).toMatchObject({ id: "P-06", deadline: null });
    expect(tick(g, LATER, { content: majority }).challenge).not.toBeNull();
    expect(() => pickOption(g, "a", 1, 0, LATER, { content: majority })).toThrow(Level33Error);
    const going = startChallenge(g, 1, LATER, { content: majority });
    expect(going.challenge!.deadline).toBe(LATER + 20_000);
    expect(startChallenge(going, 1, LATER + 5000, { content: majority })).toEqual(going);
    expect(pickOption(going, "a", 1, 0, LATER + 1000, { content: majority }).challenge).not.toBeNull();
  });
});

describe("a duel waits for both duelists (founder, 2026-12-13)", () => {
  const onDuel = () => landOn(createGame({ playerIds: FOUR, rounds: 5, stealDuels: false }, T0, { rng: () => 0.9999 }), 5, [0]);
  const duel = (g: Game) => g.turn!.event as DuelEvent;
  const LATER = T0 + 3_600_000;

  it("starts its countdown only when both have said they are ready", () => {
    const g = onDuel();
    expect(g.turn!.deadline).toBeNull();
    expect(tick(g, LATER)).toEqual(g);
    expect(() => answerDuel(g, "a", 1, 0, 0, LATER)).toThrow(Level33Error);
    const one = readyDuel(g, "a", 1, LATER);
    expect(duel(one).ready).toEqual(["a"]);
    expect(one.turn!.deadline).toBeNull();
    expect(readyDuel(one, "a", 1, LATER + 1)).toEqual(one);
    const both = readyDuel(one, duel(one).opponentId, 1, LATER + 500);
    expect(duel(both).openedAt).toBe(LATER + 3500);
    expect(both.turn!.deadline).toBe(LATER + 3500 + 15_000);
  });

  it("takes nobody else's word, but can be started by hand", () => {
    const g = onDuel();
    const stranger = FOUR.find((id) => id !== "a" && id !== duel(g).opponentId)!;
    expect(() => readyDuel(g, stranger, 1, LATER)).toThrow(Level33Error);
    const forced = skipWait(g, 1, LATER);
    expect(duel(forced).openedAt).toBe(LATER + 3000);
    expect(forced.players.every((p) => p.missedActions === 0)).toBe(true);
  });
});

describe("the drawing challenge", () => {
  const drawOnly: Content = { ...STANDARD_CONTENT, challenges: STANDARD_CONTENT.challenges.filter((d) => d.id === "P-04") };
  const opened = () => {
    let g = start(["a", "b", "c"]);
    for (let i = 0; i < 3; i += 1) g = landOn(g, 3, [], drawOnly);
    return g;
  };

  it("takes strokes and nothing else", () => {
    const g = opened();
    expect(g.challenge).toMatchObject({ id: "P-04", mechanic: "WRITE_VOTE", input: "DRAWING" });
    const good = "[[0,1,1,500,500]]";
    for (const bad of ["<svg/>", "hola", "[]", "[[9,1,1]]", "[[0,1]]", "[[0,1,1001]]", "[[0,1.5,2]]", '[["0",1,1]]', `[[0,${"1,".repeat(40_000)}1]]`]) {
      expect(cleanDrawing(bad), bad.slice(0, 30)).toBe("");
      expect(() => submitEntry(g, "a", 1, bad, T0 + 2000, { content: drawOnly })).toThrow(Level33Error);
    }
    expect(cleanDrawing(" [[0,1,1,500,500]] ")).toBe(good);
    expect((submitEntry(g, "a", 1, good, T0 + 2000, { content: drawOnly }).challenge as { submitted: string[] }).submitted).toEqual(["a"]);
  });

  it("can be asked to open the first round", () => {
    let g = createGame({ turnTimer: true, playerIds: ["a", "b", "c"], rounds: 5, firstChallenge: "P-04" }, T0, { rng: () => 0.9999 });
    for (let i = 0; i < 3; i += 1) g = landOn(g, 3, [], STANDARD_CONTENT);
    expect(g.challenge!.id).toBe("P-04");
  });
});
