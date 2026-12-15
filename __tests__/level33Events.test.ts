import { describe, expect, it } from "vitest";

import { STANDARD_CONTENT } from "../lib/level33/content";
import { rightChoice } from "../lib/level33/questions";
import {
  answerDuel,
  chooseOption,
  chooseTruthOrDare,
  createGame,
  finishTruthOrDare,
  replaceTruthOrDareCard,
  roll,
  setNoAlcohol,
  stopRoulette,
  tick,
  turnAdultModeOff,
  voteTruthOrDare,
} from "../lib/level33/game";
import { Level33Error } from "../lib/level33/types";
import type { Content, Deps, DuelEvent, Game, RouletteEvent, TruthOrDareEvent } from "../lib/level33/types";

/**
 * URBANO Level 33, Slice S5: the four interactive spaces
 * (Product/Level_33_Experience.md sections 4A, 8, 9, 10 and SP-5).
 *
 * On the board in force: Truth or Dare is space 2, Duel 5, Roulette 7 and
 * Choice 14. `landOn` puts the player one step before and rolls a 1.
 */

const T0 = 1_800_000_000_000;
const OPEN = T0 + 1000; // the moment every event in this file opens
const TRUTH_OR_DARE = 2;
const DUEL = 5;
const ROULETTE = 7;
const CHOICE = 14;

function face(n: number): number {
  return (n - 1) / 6 + 0.01;
}

function scripted(values: number[]): () => number {
  let i = 0;
  return () => (i < values.length ? values[i++] : 0);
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

function start(ids: string[], options: { rounds?: number; adultMode?: boolean; noAlcohol?: string[] } = {}): Game {
  return createGame({ turnTimer: true, playerIds: ids, rounds: options.rounds ?? 5, adultMode: options.adultMode, noAlcohol: options.noAlcohol, roundChallenges: false, spice: 3, stealDuels: false }, T0, {
    rng: () => 0.9999, // identity shuffle: the order is the one given
  });
}

function edit(game: Game, change: (g: Game) => void): Game {
  const g = JSON.parse(JSON.stringify(game)) as Game;
  change(g);
  return g;
}

/** The player in turn is put one step before `spaceId` and rolls a 1; `after` feeds the randomness the event asks for. */
function landOn(game: Game, spaceId: number, after: number[] = [], extra: Partial<Deps> = {}, score?: number): Game {
  const turn = game.turn!;
  const g = edit(game, (m) => {
    const p = m.players.find((q) => q.id === turn.playerId)!;
    p.position = spaceId - 1;
    if (score !== undefined) p.score = score;
  });
  return roll(g, turn.playerId, turn.seq, OPEN, { rng: scripted([face(1), ...after]), ...extra });
}

function truthOrDare(g: Game): TruthOrDareEvent {
  return g.turn!.event as TruthOrDareEvent;
}

function duel(g: Game): DuelEvent {
  return g.turn!.event as DuelEvent;
}

function roulette(g: Game): RouletteEvent {
  return g.turn!.event as RouletteEvent;
}

const scoreOf = (g: Game, id: string) => g.players.find((p) => p.id === id)!.score;
const playerOf = (g: Game, id: string) => g.players.find((p) => p.id === id)!;

// ---------------------------------------------------------------------------
// Truth or Dare
// ---------------------------------------------------------------------------

describe("Truth or Dare: choosing and the card (TD-1)", () => {
  it("opens by asking Truth or Dare, with nothing drawn yet", () => {
    const g = landOn(start(["a", "b", "c"]), TRUTH_OR_DARE);
    expect(g.turn).toMatchObject({ seq: 1, playerId: "a", phase: "EVENT", deadline: OPEN + 15_000 });
    expect(truthOrDare(g)).toEqual({
      kind: "TRUTH_OR_DARE",
      step: "CHOOSE",
      choice: null,
      cardId: null,
      adult: false,
      replaced: 0,
      substitute: false,
      voters: [],
      voted: [],
      secret: null,
    });
  });

  it("draws the card at the moment of choosing, from the kind chosen", () => {
    const opened = landOn(start(["a", "b", "c"]), TRUTH_OR_DARE);
    const truth = chooseTruthOrDare(opened, "a", 1, "TRUTH", OPEN + 2000, { rng: () => 0 });
    expect(truthOrDare(truth)).toMatchObject({ step: "PERFORM", choice: "TRUTH", cardId: "T03", adult: false });
    expect(truth.turn!.deadline).toBe(OPEN + 2000 + 120_000);
    expect(truth.usedCards.TRUTH).toEqual(["T03"]);
    expect(playerOf(truth, "a").stats.truthOrDare).toMatchObject({ truths: 1, dares: 0 });
    const other = chooseTruthOrDare(opened, "a", 1, "TRUTH", OPEN + 2000, { rng: () => 0.5 });
    expect(truthOrDare(other).cardId).not.toBe("T03");
    const dare = chooseTruthOrDare(opened, "a", 1, "DARE", OPEN + 2000, { rng: () => 0 });
    expect(truthOrDare(dare)).toMatchObject({ choice: "DARE", cardId: "D03" });
    expect(dare.usedCards).toMatchObject({ TRUTH: [], DARE: ["D03"] });
  });

  it("ignores a repeated choice and rejects a bad one or somebody else's", () => {
    const opened = landOn(start(["a", "b", "c"]), TRUTH_OR_DARE);
    const chosen = chooseTruthOrDare(opened, "a", 1, "TRUTH", OPEN + 2000, { rng: () => 0 });
    expect(chooseTruthOrDare(chosen, "a", 1, "DARE", OPEN + 2500, { rng: () => 0.9 })).toEqual(chosen);
    expectCode(() => chooseTruthOrDare(opened, "a", 1, "MAYBE" as "TRUTH", OPEN + 2000), "BAD_INPUT");
    expectCode(() => chooseTruthOrDare(opened, "b", 1, "TRUTH", OPEN + 2000), "NOT_YOUR_TURN");
    expectCode(() => chooseTruthOrDare(opened, "a", 2, "TRUTH", OPEN + 2000), "STALE_TURN");
  });

  it("never repeats a card in a game until the deck is used up, then starts again", () => {
    const content: Content = {
      ...STANDARD_CONTENT,
      truthOrDare: [
        { id: "T1", kind: "TRUTH", adult: false, spice: 1 },
        { id: "T2", kind: "TRUTH", adult: false, spice: 1 },
        { id: "T3", kind: "TRUTH", adult: false, spice: 1 },
        { id: "D1", kind: "DARE", adult: false, spice: 1 },
      ],
    };
    let g = start(["a", "b"], { rounds: 5 });
    const drawn: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const actor = g.turn!.playerId;
      const seq = g.turn!.seq;
      g = landOn(g, TRUTH_OR_DARE, [], { content });
      g = chooseTruthOrDare(g, actor, seq, "TRUTH", OPEN + 2000, { rng: () => 0, content });
      drawn.push(truthOrDare(g).cardId as string);
      g = finishTruthOrDare(g, actor, seq, "PASS", OPEN + 3000, { content });
    }
    expect(new Set(drawn.slice(0, 3)).size).toBe(3);
    expect(drawn.slice(0, 3).sort()).toEqual(["T1", "T2", "T3"]);
    expect(["T1", "T2", "T3"]).toContain(drawn[3]);
  });
});

describe("Truth or Dare: doing it and the table's vote (TD-2, TD-3, TD-4)", () => {
  function performing(ids = ["a", "b", "c", "d"], score = 10): Game {
    const opened = landOn(start(ids), TRUTH_OR_DARE, [], {}, score);
    return chooseTruthOrDare(opened, "a", 1, "DARE", OPEN + 2000, { rng: () => 0 });
  }
  const done = (g: Game) => finishTruthOrDare(g, "a", 1, "DONE", OPEN + 5000);

  it("counts a Pass as not fulfilled: minus 3 and no vote", () => {
    const g = finishTruthOrDare(performing(), "a", 1, "PASS", OPEN + 5000);
    expect(scoreOf(g, "a")).toBe(7);
    expect(g.lastEvent).toEqual({
      kind: "TRUTH_OR_DARE",
      turnSeq: 1,
      playerId: "a",
      choice: "DARE",
      cardId: "D03",
      outcome: "PASSED",
      votesFor: 0,
      votesAgainst: 0,
      substitute: false,
      points: -3,
    });
    expect(g.turn).toMatchObject({ seq: 2, playerId: "b", phase: "AWAITING_ROLL", event: null });
    expect(playerOf(g, "a").stats.truthOrDare.passed).toBe(1);
  });

  it("opens a secret vote of the other players after Done", () => {
    const g = done(performing());
    expect(truthOrDare(g)).toMatchObject({ step: "VOTE", voters: ["b", "c", "d"], voted: [], secret: { votes: {} } });
    expect(g.turn!.deadline).toBe(OPEN + 5000 + 20_000);
    expect(scoreOf(g, "a")).toBe(10); // nothing yet
    expect(done(g)).toEqual(g); // a repeated Done changes nothing
  });

  it("gives plus 3 when the majority says fulfilled, and shows only the count", () => {
    let g = done(performing());
    g = voteTruthOrDare(g, "b", 1, true, OPEN + 6000);
    expect(truthOrDare(g).voted).toEqual(["b"]);
    g = voteTruthOrDare(g, "c", 1, false, OPEN + 6100);
    expect(g.turn!.seq).toBe(1); // still waiting for d
    g = voteTruthOrDare(g, "d", 1, true, OPEN + 6200);
    expect(scoreOf(g, "a")).toBe(13);
    expect(g.lastEvent).toMatchObject({ outcome: "FULFILLED", votesFor: 2, votesAgainst: 1, points: 3 });
    expect(g.turn).toMatchObject({ seq: 2, playerId: "b", event: null });
    expect(JSON.stringify(g)).not.toContain('"secret"');
    expect(JSON.stringify(g)).not.toContain('"votes"');
    expect(playerOf(g, "a").stats.truthOrDare.fulfilled).toBe(1);
  });

  it("takes 3 when the majority says not fulfilled", () => {
    let g = done(performing());
    g = voteTruthOrDare(g, "b", 1, false, OPEN + 6000);
    g = voteTruthOrDare(g, "c", 1, false, OPEN + 6100);
    g = voteTruthOrDare(g, "d", 1, true, OPEN + 6200);
    expect(scoreOf(g, "a")).toBe(7);
    expect(g.lastEvent).toMatchObject({ outcome: "NOT_FULFILLED", votesFor: 1, votesAgainst: 2, points: -3 });
    expect(playerOf(g, "a").stats.truthOrDare.notFulfilled).toBe(1);
  });

  it("counts a tie, and nobody voting, as fulfilled", () => {
    let tie = done(performing(["a", "b", "c"]));
    tie = voteTruthOrDare(tie, "b", 1, true, OPEN + 6000);
    tie = voteTruthOrDare(tie, "c", 1, false, OPEN + 6100);
    expect(tie.lastEvent).toMatchObject({ outcome: "FULFILLED", votesFor: 1, votesAgainst: 1 });
    const silent = tick(done(performing()), OPEN + 5000 + 20_000);
    expect(silent.lastEvent).toMatchObject({ outcome: "FULFILLED", votesFor: 0, votesAgainst: 0, points: 3 });
    expect(silent.turn!.seq).toBe(2);
  });

  it("closes at the deadline with the votes cast, and nobody is marked absent for not voting", () => {
    let g = done(performing());
    g = voteTruthOrDare(g, "b", 1, false, OPEN + 6000);
    g = tick(g, OPEN + 5000 + 20_000);
    expect(g.lastEvent).toMatchObject({ outcome: "NOT_FULFILLED", votesFor: 0, votesAgainst: 1 });
    expect(g.players.map((p) => p.missedActions)).toEqual([0, 0, 0, 0]);
  });

  it("lets each person vote once: a second vote does not change the first", () => {
    let g = done(performing(["a", "b", "c"]));
    g = voteTruthOrDare(g, "b", 1, true, OPEN + 6000);
    const again = voteTruthOrDare(g, "b", 1, false, OPEN + 6050);
    expect(again).toEqual(g);
    const closed = voteTruthOrDare(again, "c", 1, true, OPEN + 6100);
    expect(closed.lastEvent).toMatchObject({ votesFor: 2, votesAgainst: 0 });
  });

  it("rejects a vote by the player in turn, by a stranger, before Done, or that is not yes or no", () => {
    const voting = done(performing());
    expectCode(() => voteTruthOrDare(voting, "a", 1, true, OPEN + 6000), "NOT_ALLOWED");
    expectCode(() => voteTruthOrDare(voting, "zed", 1, true, OPEN + 6000), "NOT_ALLOWED");
    expectCode(() => voteTruthOrDare(voting, "b", 1, "yes" as unknown as boolean, OPEN + 6000), "BAD_INPUT");
    expectCode(() => voteTruthOrDare(performing(), "b", 1, true, OPEN + 6000), "WRONG_PHASE");
    expectCode(() => voteTruthOrDare(voting, "b", 2, true, OPEN + 6000), "STALE_TURN");
  });

  it("leaves automatic players out of the vote, and needs no vote when nobody can vote", () => {
    const withAbsent = edit(performing(), (m) => {
      m.players.find((p) => p.id === "c")!.automatic = true;
    });
    expect(truthOrDare(done(withAbsent)).voters).toEqual(["b", "d"]);
    const alone = edit(performing(["a", "b"]), (m) => {
      m.players.find((p) => p.id === "b")!.automatic = true;
    });
    // b is automatic and is played at once when the turn passes: its die is fixed (a 1, a plain space)
    // so that its own landing cannot replace the result this test looks at
    const resolved = finishTruthOrDare(alone, "a", 1, "DONE", OPEN + 5000, { rng: () => face(1) });
    expect(resolved.lastEvent).toMatchObject({ playerId: "a", outcome: "FULFILLED", votesFor: 0, votesAgainst: 0, points: 3 });
  });

  it("never takes more than the player has", () => {
    const g = finishTruthOrDare(performing(["a", "b", "c"], 1), "a", 1, "PASS", OPEN + 5000);
    expect(scoreOf(g, "a")).toBe(0);
    expect(g.lastEvent).toMatchObject({ points: -1 });
  });
});

describe("Truth or Dare: waits, replacing a card and automatic players (TD-6, TN-8)", () => {
  it("skips the space with no points when the player does not choose in time, and counts a miss", () => {
    const opened = landOn(start(["a", "b", "c"]), TRUTH_OR_DARE, [], {}, 10);
    expect(tick(opened, OPEN + 15_000 - 1)).toEqual(opened);
    const g = tick(opened, OPEN + 15_000);
    expect(scoreOf(g, "a")).toBe(10);
    expect(g.lastEvent).toMatchObject({ outcome: "SKIPPED", cardId: null, points: 0 });
    expect(playerOf(g, "a")).toMatchObject({ missedActions: 1, automatic: false });
    expect(playerOf(g, "a").stats.truthOrDare.skipped).toBe(1);
    expect(g.turn).toMatchObject({ seq: 2, playerId: "b" });
    expect(g.usedCards.TRUTH).toEqual([]);
  });

  it("skips it too when the player neither does it nor passes in time", () => {
    const opened = landOn(start(["a", "b", "c"]), TRUTH_OR_DARE, [], {}, 10);
    const chosen = chooseTruthOrDare(opened, "a", 1, "TRUTH", OPEN + 2000, { rng: () => 0 });
    const g = tick(chosen, OPEN + 2000 + 120_000);
    expect(g.lastEvent).toMatchObject({ outcome: "SKIPPED", cardId: "T03", points: 0 });
    expect(playerOf(g, "a").missedActions).toBe(1);
  });

  it("skips it at once for an automatic player while somebody else is playing", () => {
    const g0 = edit(start(["a", "b", "c"]), (m) => {
      m.players[0].automatic = true;
      m.players[0].missedActions = 2;
      m.players[0].position = TRUTH_OR_DARE - 1;
    });
    const g = tick(g0, T0 + 5, { rng: scripted([face(1)]) });
    expect(g.lastEvent).toMatchObject({ kind: "TRUTH_OR_DARE", playerId: "a", outcome: "SKIPPED" });
    expect(g.turn).toMatchObject({ seq: 2, playerId: "b" });
  });

  it("replaces the card once per tap, without penalty, and restarts the time to do it", () => {
    const opened = landOn(start(["a", "b", "c"]), TRUTH_OR_DARE, [], {}, 10);
    const chosen = chooseTruthOrDare(opened, "a", 1, "TRUTH", OPEN + 2000, { rng: () => 0 });
    const replaced = replaceTruthOrDareCard(chosen, 1, 0, OPEN + 9000, { rng: () => 0 });
    expect(truthOrDare(replaced)).toMatchObject({ step: "PERFORM", cardId: "T06", replaced: 1 });
    expect(replaced.turn!.deadline).toBe(OPEN + 9000 + 120_000);
    expect(scoreOf(replaced, "a")).toBe(10);
    expect(replaceTruthOrDareCard(replaced, 1, 0, OPEN + 9500, { rng: () => 0 })).toEqual(replaced); // the same tap again
    expectCode(() => replaceTruthOrDareCard(replaced, 1, 2, OPEN + 9500), "WRONG_PHASE");
    expectCode(() => replaceTruthOrDareCard(opened, 1, 0, OPEN + 1500), "WRONG_PHASE"); // nothing drawn yet
  });
});

describe("adult mode (section 4A)", () => {
  const adultPick = { rng: () => 0.99 }; // the last eligible card: an adult one when adults are allowed

  function chosen(options: { adultMode?: boolean; noAlcohol?: string[] }, kind: "TRUTH" | "DARE" = "TRUTH"): Game {
    const opened = landOn(start(["a", "b", "c"], options), TRUTH_OR_DARE, [], {}, 10);
    return chooseTruthOrDare(opened, "a", 1, kind, OPEN + 2000, adultPick);
  }

  it("is off unless the host declares it, and then no adult card is ever drawn (AD-2)", () => {
    const g = start(["a", "b", "c"]);
    expect(g.adultMode).toBe(false);
    expect(truthOrDare(chosen({}))).toMatchObject({ cardId: "T30", adult: false });
    expect(truthOrDare(chosen({}, "DARE"))).toMatchObject({ cardId: "D30", adult: false });
  });

  it("adds the adult cards when it is on (AD-3)", () => {
    expect(truthOrDare(chosen({ adultMode: true }))).toMatchObject({ cardId: "TA03", adult: true });
    expect(truthOrDare(chosen({ adultMode: true }, "DARE"))).toMatchObject({ cardId: "DA03", adult: true });
  });

  it("never draws an adult card for a player who prefers not to drink, and keeps that private", () => {
    const g = chosen({ adultMode: true, noAlcohol: ["a"] });
    expect(truthOrDare(g)).toMatchObject({ cardId: "T30", adult: false });
    expect(playerOf(g, "a").private).toEqual({ noAlcohol: true });
    expect(playerOf(g, "b").private).toEqual({});
    // nothing else in the game says who it is
    const withoutPrivate = JSON.stringify(edit(g, (m) => m.players.forEach((p) => (p.private = {}))));
    expect(withoutPrivate).not.toContain("noAlcohol");
  });

  it("lets a player set or clear the preference during the game", () => {
    const opened = landOn(start(["a", "b", "c"], { adultMode: true }), TRUTH_OR_DARE);
    const sober = setNoAlcohol(opened, "a", true);
    expect(truthOrDare(chooseTruthOrDare(sober, "a", 1, "TRUTH", OPEN + 2000, adultPick)).adult).toBe(false);
    const back = setNoAlcohol(sober, "a", false);
    expect(playerOf(back, "a").private).toEqual({});
    expect(truthOrDare(chooseTruthOrDare(back, "a", 1, "TRUTH", OPEN + 2000, adultPick)).adult).toBe(true);
    expectCode(() => setNoAlcohol(opened, "zed", true), "NOT_YOUR_TURN");
  });

  it("records the non-alcoholic substitute of an adult card, which counts exactly the same (AD-4)", () => {
    const withSubstitute = finishTruthOrDare(chosen({ adultMode: true }), "a", 1, "DONE", OPEN + 5000, undefined, { substitute: true });
    expect(truthOrDare(withSubstitute).substitute).toBe(true);
    let g = voteTruthOrDare(withSubstitute, "b", 1, true, OPEN + 6000);
    g = voteTruthOrDare(g, "c", 1, true, OPEN + 6100);
    expect(g.lastEvent).toMatchObject({ outcome: "FULFILLED", substitute: true, points: 3 });
    // a neutral card has no substitute to take
    const neutral = finishTruthOrDare(chosen({}), "a", 1, "DONE", OPEN + 5000, undefined, { substitute: true });
    expect(truthOrDare(neutral).substitute).toBe(false);
  });

  it("can be turned off during a game, and adult cards leave the deck from the next card (AD-6)", () => {
    const opened = landOn(start(["a", "b", "c"], { adultMode: true }), TRUTH_OR_DARE);
    const off = turnAdultModeOff(opened);
    expect(off.adultMode).toBe(false);
    expect(truthOrDare(chooseTruthOrDare(off, "a", 1, "TRUTH", OPEN + 2000, adultPick)).adult).toBe(false);
    // the host can also replace an adult card already on the table
    const adultCard = chooseTruthOrDare(opened, "a", 1, "TRUTH", OPEN + 2000, adultPick);
    const replaced = replaceTruthOrDareCard(turnAdultModeOff(adultCard), 1, 0, OPEN + 3000, adultPick);
    expect(truthOrDare(replaced)).toMatchObject({ adult: false, replaced: 1 });
  });

  it("rejects a preference for somebody who is not playing", () => {
    expectCode(() => createGame({ turnTimer: true, playerIds: ["a", "b"], noAlcohol: ["zed"] }, T0), "BAD_CONFIG");
  });
});

// ---------------------------------------------------------------------------
// Duel
// ---------------------------------------------------------------------------

describe("Duel: who and what (DU-1, DU-2)", () => {
  it("opens against a random other player with three questions and a moment to get ready", () => {
    const g = landOn(start(["a", "b", "c"]), DUEL, [0.99]); // 0.99 picks the last candidate
    const event = duel(g);
    expect(event).toMatchObject({ kind: "DUEL", opponentId: "c", index: 0, openedAt: OPEN + 5000, answered: { a: 0, c: 0 } });
    expect(event.questions).toHaveLength(3);
    expect(g.turn!.deadline).toBe(OPEN + 5000 + 15_000);
    expect(playerOf(g, "a").lastDuelOpponentId).toBe("c");
    expect(duel(landOn(start(["a", "b", "c"]), DUEL, [0])).opponentId).toBe("b");
  });

  it("keeps the answers on the server: a question carries only which one it is and how it was shuffled", () => {
    for (const values of [[0, 0, 0.2, 0.7], [0, 0.5, 0.9, 0.1], [0, 0.9, 0.4, 0.6]]) {
      const event = duel(landOn(start(["a", "b"]), DUEL, values));
      expect(new Set(event.questions.map((q) => q.id)).size).toBe(3);
      event.questions.forEach((question, i) => {
        expect(Object.keys(question).sort()).toEqual(["id", "order"]);
        expect([...question.order].sort()).toEqual([0, 1, 2, 3]);
        expect(question.order[event.secret.keys[i]]).toBe(0); // the right one is the first of the story pack
      });
      expect(JSON.stringify({ ...event, secret: null })).not.toContain("keys");
    }
  });

  it("never picks the same opponent twice in a row for the same player when three or more play", () => {
    for (const u of [0, 0.3, 0.6, 0.99]) {
      const g0 = edit(start(["a", "b", "c"]), (m) => {
        m.players[0].lastDuelOpponentId = "b";
      });
      expect(duel(landOn(g0, DUEL, [u])).opponentId).toBe("c");
    }
    // with two players the other one is the only opponent there is
    const two = edit(start(["a", "b"]), (m) => {
      m.players[0].lastDuelOpponentId = "b";
    });
    expect(duel(landOn(two, DUEL)).opponentId).toBe("b");
  });

  it("never picks an automatic player, and gives nothing when nobody qualifies", () => {
    const g0 = edit(start(["a", "b", "c"]), (m) => {
      m.players[1].automatic = true;
    });
    for (const u of [0, 0.5, 0.99]) expect(duel(landOn(g0, DUEL, [u])).opponentId).toBe("c");
    const nobody = edit(start(["a", "b", "c"]), (m) => {
      m.players[1].automatic = true;
      m.players[2].automatic = true;
    });
    const g = landOn(nobody, DUEL, [], {}, 10);
    expect(g.lastEvent).toMatchObject({ kind: "DUEL", outcome: "NO_OPPONENT", opponentId: null, points: { player: 0, opponent: 0 } });
    expect(scoreOf(g, "a")).toBe(10);
    // the turn passed, and the two automatic players were played at once: it is a's turn again
    expect(g.turn).toMatchObject({ seq: 4, playerId: "a", phase: "AWAITING_ROLL" });
    // the last opponent is the only one left: still nobody
    const onlyLast = edit(start(["a", "b", "c"]), (m) => {
      m.players[0].lastDuelOpponentId = "b";
      m.players[2].automatic = true;
    });
    expect(landOn(onlyLast, DUEL).lastEvent).toMatchObject({ outcome: "NO_OPPONENT" });
  });

  it("opens no duel for an automatic player who lands there", () => {
    const g0 = edit(start(["a", "b", "c"]), (m) => {
      m.players[0].automatic = true;
      m.players[0].missedActions = 2;
      m.players[0].position = DUEL - 1;
    });
    const g = tick(g0, T0 + 5, { rng: scripted([face(1)]) });
    expect(g.lastEvent).toMatchObject({ kind: "DUEL", playerId: "a", outcome: "NO_OPPONENT" });
    expect(g.turn).toMatchObject({ seq: 2, playerId: "b" });
  });
});

describe("Duel: the buzzer and the result (DU-2, DU-3, DU-4)", () => {
  // With an exhausted script every question is shuffled the same way, and the right option is the fourth.
  const READY = OPEN + 5000;
  const RIGHT = 3;
  const WRONG = 0;
  const open = (score = 10) =>
    edit(landOn(start(["a", "b", "c"]), DUEL, [0], {}, score), (m) => {
      m.players.find((p) => p.id === "b")!.score = 10;
    });

  /** For each question, the taps in order: [who, right?, milliseconds after it opened]. */
  type Tap = [string, boolean, number];
  function play(g: Game, questions: Tap[][]): Game {
    let m = g;
    questions.forEach((taps, i) => {
      if (m.turn?.seq !== 1) return;
      const openedAt = duel(m).openedAt;
      for (const [who, right, ms] of taps) m = answerDuel(m, who, 1, i, right ? RIGHT : WRONG, openedAt + ms);
      if (m.turn?.seq === 1 && duel(m).index === i) m = tick(m, m.turn.deadline!);
    });
    return m;
  }
  const a = (ms = 1000): Tap => ["a", true, ms];
  const b = (ms = 1000): Tap => ["b", true, ms];

  it("does not accept an answer before the question opens, from a stranger, or that is not one of the four", () => {
    const g = open();
    expectCode(() => answerDuel(g, "a", 1, 0, RIGHT, READY - 1), "WRONG_PHASE");
    expectCode(() => answerDuel(g, "c", 1, 0, RIGHT, READY + 100), "NOT_ALLOWED");
    for (const bad of [4, -1, 1.5, "3" as unknown as number]) expectCode(() => answerDuel(g, "a", 1, 0, bad, READY + 100), "BAD_INPUT");
    expectCode(() => answerDuel(g, "a", 1, 1, RIGHT, READY + 100), "WRONG_PHASE"); // the second question is not open
    expectCode(() => answerDuel(g, "a", 2, 0, RIGHT, READY + 100), "STALE_TURN");
  });

  it("gives the question to the first right answer, without waiting for the rival", () => {
    const g = answerDuel(open(), "b", 1, 0, RIGHT, READY + 1200);
    expect(duel(g)).toMatchObject({ index: 1, openedAt: READY + 1200 + 2000, last: { index: 0, winnerId: "b" }, answered: { a: 1, b: 1 } });
    expect(g.turn!.deadline).toBe(READY + 1200 + 2000 + 15_000);
    // the rival's late tap on that question changes nothing
    expect(answerDuel(g, "a", 1, 0, RIGHT, READY + 1300)).toEqual(g);
    expectCode(() => answerDuel(g, "a", 1, 1, RIGHT, READY + 2000), "WRONG_PHASE"); // the pause between questions
  });

  it("after a wrong answer keeps the question open for the rival, one try each", () => {
    let g = answerDuel(open(), "a", 1, 0, WRONG, READY + 500);
    expect(duel(g)).toMatchObject({ index: 0, last: null, answered: { a: 1, b: 0 } });
    expect(answerDuel(g, "a", 1, 0, RIGHT, READY + 600)).toEqual(g);
    g = answerDuel(g, "b", 1, 0, RIGHT, READY + 9000);
    expect(duel(g)).toMatchObject({ index: 1, last: { index: 0, winnerId: "b" } });
  });

  it("moves on with nobody taking it when both miss", () => {
    const g = answerDuel(answerDuel(open(), "a", 1, 0, WRONG, READY + 500), "b", 1, 0, WRONG, READY + 900);
    expect(duel(g)).toMatchObject({ index: 1, last: { index: 0, winnerId: null } });
  });

  it("gives the duel to whoever took more questions: plus 3 and minus 1", () => {
    const g = play(open(), [[a()], [b()], [a()]]);
    expect(g.lastEvent).toMatchObject({ kind: "DUEL", playerId: "a", opponentId: "b", outcome: "WON", correct: { player: 2, opponent: 1 }, points: { player: 3, opponent: -1 } });
    expect([scoreOf(g, "a"), scoreOf(g, "b")]).toEqual([13, 9]);
    expect(playerOf(g, "a").stats.duels).toEqual({ won: 1, lost: 0, drawn: 0 });
    expect(playerOf(g, "b").stats.duels).toEqual({ won: 0, lost: 1, drawn: 0 });
    expect(playerOf(g, "b").missedActions).toBe(0); // being beaten to it is not being absent
    expect(g.turn).toMatchObject({ seq: 2, playerId: "b", event: null });
    expect(JSON.stringify(g)).not.toContain('"secret"');
    expect(play(open(), [[b()], [b()], [b()]]).lastEvent).toMatchObject({ outcome: "LOST", points: { player: -1, opponent: 3 } });
    expect(playerOf(play(open(), [[b()], [b()], [b()]]), "a").missedActions).toBe(0);
  });

  it("breaks a tie on questions taken by the time spent on the right ones", () => {
    const faster = play(open(), [[a(3000)], [b(1000)], []]);
    expect(faster.lastEvent).toMatchObject({ outcome: "LOST", correct: { player: 1, opponent: 1 }, ms: { player: 3000, opponent: 1000 } });
    const level = play(open(), [[a(2000)], [b(2000)], []]);
    expect(level.lastEvent).toMatchObject({ outcome: "DRAW", points: { player: 0, opponent: 0 } });
    expect([scoreOf(level, "a"), scoreOf(level, "b")]).toEqual([10, 10]);
    expect(playerOf(level, "a").stats.duels.drawn).toBe(1);
  });

  it("is lost by whoever does not take part, even against nothing but wrong answers (founder, 2026-12-13)", () => {
    let g = open();
    for (let i = 0; i < 3; i += 1) {
      g = answerDuel(g, "b", 1, i, WRONG, duel(g).openedAt + 500);
      g = tick(g, g.turn!.deadline!);
    }
    expect(g.lastEvent).toMatchObject({ kind: "DUEL", outcome: "LOST", correct: { player: 0, opponent: 0 }, points: { player: -1, opponent: 3 } });
    expect(playerOf(g, "a").missedActions).toBe(0); // losing is the whole price
    expect(playerOf(g, "a").automatic).toBe(false);
  });

  it("is a draw when neither takes part, and marks neither absent", () => {
    const nobody = play(open(), [[], [], []]);
    expect(nobody.lastEvent).toMatchObject({ outcome: "DRAW", correct: { player: 0, opponent: 0 } });
    expect([playerOf(nobody, "a").missedActions, playerOf(nobody, "b").missedActions]).toEqual([0, 0]);
  });

  it("cannot be answered again once it is over", () => {
    const g = play(open(), [[a()], [a()], [a()]]);
    const snapshot = JSON.stringify(g);
    expectCode(() => answerDuel(g, "b", 1, 2, RIGHT, READY + 60_000), "STALE_TURN");
    expect(JSON.stringify(g)).toBe(snapshot);
  });
});

// ---------------------------------------------------------------------------
// Roulette
// ---------------------------------------------------------------------------

describe("Roulette (section 8)", () => {
  const open = (score = 10, values = [0, 0.5]) => landOn(start(["a", "b", "c"]), ROULETTE, values, {}, score);
  /** Spins it when the server's draw is `u`, a fraction of a full turn. Sectors are 30 degrees wide. */
  const spin = (g: Game, u: number) => stopRoulette(g, "a", 1, OPEN + 500, { rng: () => u });

  it("opens a wheel every phone can draw from the server's clock", () => {
    const g = open();
    expect(roulette(g)).toEqual({ kind: "ROULETTE", wheel: "GOOD", openedAt: OPEN, startAngle: 0, speed: 180 });
    expect(g.turn!.deadline).toBe(OPEN + 10_000);
    const other = roulette(open(10, [0.5, 0.999]));
    expect(other.startAngle).toBe(180);
    expect(other.speed).toBeGreaterThanOrEqual(150);
    expect(other.speed).toBeLessThanOrEqual(210);
  });

  it("stops where the server draws, and pays the sector there", () => {
    const five = spin(open(), 6.5 / 12);
    expect(five.lastEvent).toEqual({ kind: "ROULETTE", wheel: "GOOD", turnSeq: 1, playerId: "a", sectorId: "G_07", angle: 195, automatic: false, points: 5 });
    expect(scoreOf(five, "a")).toBe(15);
    expect(five.turn).toMatchObject({ seq: 2, playerId: "b", event: null });
    expect(playerOf(five, "a").stats.roulette.spins).toBe(1);
    expect(spin(open(), 0).lastEvent).toMatchObject({ sectorId: "G_01", points: 1 });
  });

  it("does not depend on when the player presses", () => {
    const at = (ms: number) => (stopRoulette(open(), "a", 1, OPEN + ms, { rng: () => 0.3 }).lastEvent as { angle: number }).angle;
    expect(new Set([100, 700, 2500].map(at))).toEqual(new Set([108]));
  });

  it("lets the bad wheel give points or nothing at all", () => {
    const g = landOn(start(["a", "b", "c"]), 20, [0, 0.5], {}, 10);
    expect(scoreOf(spin(g, 3.5 / 12), "a")).toBe(12);
    expect(scoreOf(spin(g, 5.5 / 12), "a")).toBe(10);
    expect(spin(g, 11.5 / 12).lastEvent).toMatchObject({ sectorId: "B_12", points: -2 });
  });

  it("spins the bad wheel on its own space", () => {
    const g = landOn(start(["a", "b", "c"]), 20, [0, 0.5], {}, 10);
    expect(roulette(g)).toMatchObject({ kind: "ROULETTE", wheel: "BAD" });
    const hit = spin(g, 6.5 / 12);
    expect(hit.lastEvent).toMatchObject({ wheel: "BAD", sectorId: "B_07", points: -5 });
    expect(scoreOf(hit, "a")).toBe(5);
  });

  it("makes the first spin final, and only the player in turn can make it (RL-4)", () => {
    const g = open();
    expectCode(() => stopRoulette(g, "b", 1, OPEN + 150), "NOT_YOUR_TURN");
    const stopped = spin(g, 0.2);
    const snapshot = JSON.stringify(stopped);
    expectCode(() => spin(stopped, 0.8), "STALE_TURN");
    expect(JSON.stringify(stopped)).toBe(snapshot);
  });

  it("spins by itself when the player does not, and counts a miss", () => {
    const opened = open();
    expect(tick(opened, OPEN + 10_000 - 1)).toEqual(opened);
    const done = tick(opened, OPEN + 10_000, { rng: () => 0.55 });
    expect(done.lastEvent).toMatchObject({ automatic: true, sectorId: "G_07", points: 5 });
    expect(playerOf(done, "a").missedActions).toBe(1);
  });

  it("stops at once for an automatic player", () => {
    const g0 = edit(start(["a", "b", "c"]), (m) => {
      m.players[0].automatic = true;
      m.players[0].missedActions = 2;
      m.players[0].position = ROULETTE - 1;
    });
    const g = tick(g0, T0 + 5, { rng: scripted([face(1), 0, 0.5, 0.025]) });
    expect(g.lastEvent).toMatchObject({ kind: "ROULETTE", automatic: true, playerId: "a" });
    expect(g.turn).toMatchObject({ seq: 2, playerId: "b" });
  });
});

// ---------------------------------------------------------------------------
// Choice
// ---------------------------------------------------------------------------

describe("Choice (SP-5)", () => {
  // the first card: a careful +1, or a coin flip for +4 or -2
  const open = (score = 10, values = [0]) => landOn(start(["a", "b", "c"]), CHOICE, values, {}, score);

  it("opens with a card of two options and fifteen seconds", () => {
    const g = open();
    expect(g.turn!.event).toEqual({ kind: "CHOICE", cardId: "CH01" });
    expect(g.turn!.deadline).toBe(OPEN + 15_000);
    expect(g.usedCards.CHOICE).toEqual(["CH01"]);
    expect((open(10, [0.99]).turn!.event as { cardId: string }).cardId).toBe("CH03");
  });

  it("gives the careful option its points", () => {
    const g = chooseOption(open(), "a", 1, 0, OPEN + 3000);
    expect(g.lastEvent).toEqual({ kind: "CHOICE", turnSeq: 1, playerId: "a", cardId: "CH01", option: 0, automatic: false, points: 1 });
    expect(scoreOf(g, "a")).toBe(11);
    expect(playerOf(g, "a").stats.choices).toEqual({ chosen: 1, defaulted: 0 });
    expect(g.turn).toMatchObject({ seq: 2, playerId: "b", event: null });
  });

  it("flips the risky option at the moment it is chosen", () => {
    const win = chooseOption(open(), "a", 1, 1, OPEN + 3000, { rng: () => 0.49 });
    expect(win.lastEvent).toMatchObject({ option: 1, points: 4 });
    expect(scoreOf(win, "a")).toBe(14);
    const lose = chooseOption(open(), "a", 1, 1, OPEN + 3000, { rng: () => 0.51 });
    expect(lose.lastEvent).toMatchObject({ option: 1, points: -2 });
    expect(scoreOf(lose, "a")).toBe(8);
  });

  it("rejects an option that does not exist or somebody else's tap", () => {
    const g = open();
    expectCode(() => chooseOption(g, "a", 1, 2 as 0, OPEN + 3000), "BAD_INPUT");
    expectCode(() => chooseOption(g, "b", 1, 0, OPEN + 3000), "NOT_YOUR_TURN");
  });

  it("applies the default option when time runs out, and counts a miss", () => {
    const g = tick(open(), OPEN + 15_000);
    expect(g.lastEvent).toMatchObject({ option: 0, automatic: true, points: 1 });
    expect(playerOf(g, "a").missedActions).toBe(1);
    expect(playerOf(g, "a").stats.choices).toEqual({ chosen: 0, defaulted: 1 });
  });

  it("does not repeat a card until all of them have come up", () => {
    let g = start(["a", "b"]);
    const seen: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const actor = g.turn!.playerId;
      const seq = g.turn!.seq;
      g = landOn(g, CHOICE, [0]);
      seen.push((g.turn!.event as { cardId: string }).cardId);
      g = chooseOption(g, actor, seq, 0, OPEN + 3000);
    }
    expect(seen.slice(0, 3).sort()).toEqual(["CH01", "CH02", "CH03"]);
    expect(["CH01", "CH02", "CH03"]).toContain(seen[3]);
  });
});

// ---------------------------------------------------------------------------
// Across events
// ---------------------------------------------------------------------------

describe("events and the turn (TN-3, TN-7, VI-5)", () => {
  it("keeps the turn: nobody else can roll and a repeated Roll changes nothing", () => {
    const g = landOn(start(["a", "b", "c"]), TRUTH_OR_DARE);
    expectCode(() => roll(g, "b", 1, OPEN + 500), "NOT_YOUR_TURN");
    expect(roll(g, "a", 1, OPEN + 500, { rng: () => face(6) })).toEqual(g);
  });

  it("rejects a command meant for another kind of event", () => {
    const onDuel = landOn(start(["a", "b", "c"]), DUEL);
    expectCode(() => voteTruthOrDare(onDuel, "b", 1, true, OPEN + 500), "WRONG_PHASE");
    expectCode(() => stopRoulette(onDuel, "a", 1, OPEN + 500), "WRONG_PHASE");
    expectCode(() => chooseOption(onDuel, "a", 1, 0, OPEN + 500), "WRONG_PHASE");
    const waiting = start(["a", "b", "c"]);
    expectCode(() => chooseTruthOrDare(waiting, "a", 1, "TRUTH", T0 + 10), "WRONG_PHASE");
    expectCode(() => answerDuel(waiting, "a", 1, 0, 20, T0 + 10), "WRONG_PHASE");
  });

  it("does not mutate its input", () => {
    const freeze = <T>(value: T): T => {
      if (value && typeof value === "object") {
        Object.values(value as object).forEach(freeze);
        Object.freeze(value);
      }
      return value;
    };
    const tod = freeze(landOn(start(["a", "b", "c"]), TRUTH_OR_DARE));
    expect(() => chooseTruthOrDare(tod, "a", 1, "TRUTH", OPEN + 2000)).not.toThrow();
    const voting = freeze(finishTruthOrDare(chooseTruthOrDare(tod, "a", 1, "TRUTH", OPEN + 2000), "a", 1, "DONE", OPEN + 3000));
    expect(() => voteTruthOrDare(voting, "b", 1, true, OPEN + 4000)).not.toThrow();
    const onDuel = freeze(landOn(start(["a", "b", "c"]), DUEL));
    expect(() => answerDuel(onDuel, "a", 1, 0, 2, OPEN + 6000)).not.toThrow();
    const onWheel = freeze(landOn(start(["a", "b", "c"]), ROULETTE));
    expect(() => stopRoulette(onWheel, "a", 1, OPEN + 450)).not.toThrow();
  });

  it("ends the game clean when the last turn closes on an event, and a repeat of that tap is harmless", () => {
    // two players, five rounds: bring the game to b's last turn
    const last = edit(start(["a", "b"]), (m) => {
      m.round = 5;
      m.turnIndex = 1;
      m.turnSeq = 10;
      m.turn = { ...m.turn!, seq: 10, round: 5, playerId: "b" };
      m.players[0].private = { noAlcohol: true };
    });
    const onWheel = landOn(last, ROULETTE, [0, 0.5]);
    expect(onWheel.status).toBe("PLAYING");
    const done = stopRoulette(onWheel, "b", 10, OPEN + 300);
    expect(done.status).toBe("FINISHED");
    expect(done.turn).toBeNull();
    expect(done.result!.winners).toEqual(["b"]);
    expect(JSON.stringify(done)).not.toContain('"secret"');
    expect(done.players.map((p) => p.private)).toEqual([{}, {}]); // VI-5
    expect(stopRoulette(done, "b", 10, OPEN + 950)).toEqual(done);
    expectCode(() => stopRoulette(done, "b", 11, OPEN + 950), "GAME_FINISHED");
  });
});
