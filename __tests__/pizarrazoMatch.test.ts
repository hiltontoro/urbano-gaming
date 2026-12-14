import { describe, expect, it } from "vitest";

import { cancelPizarrazoMatch, createPizarrazoMatch, endTurn, markGuessed, startTurn, tick, undoGuess } from "../lib/pizarrazo/match";
import { projectPizarrazo } from "../lib/pizarrazo/projection";
import { PizarrazoError, type Actor, type PizarrazoMatch } from "../lib/pizarrazo/types";
import { findWord, WORDS } from "../lib/pizarrazo/words";

const members = ["a", "b", "c", "d", "e"].map((id) => ({ memberId: id, displayName: id.toUpperCase() }));
const deps = { rng: () => 0 }; // always the first word not yet dealt
const host: Actor = { memberId: "a", isHost: true };
const as = (memberId: string): Actor => ({ memberId, isHost: memberId === "a" });
const T0 = 1_000_000;

function match(input: Partial<Parameters<typeof createPizarrazoMatch>[0]> = {}): PizarrazoMatch {
  return createPizarrazoMatch({ id: "m1", roomId: "r1", members, teams: [["a", "b", "e"], ["c", "d"]], now: T0, ...input });
}

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof PizarrazoError) return err.code;
    throw err;
  }
  return "OK";
};

/** A turn started by whoever has the pencil. */
const started = (m: PizarrazoMatch, at = T0) => startTurn(m, as(m.turn.drawerId), m.turn.seq, at, deps);
const got = (m: PizarrazoMatch, at: number) => markGuessed(m, as(m.turn.drawerId), m.turn.seq, m.turn.wordId, at, deps);

describe("starting a match", () => {
  it("takes the teams as chosen, and the first of the first team draws", () => {
    const m = match();
    expect(m.players.map((p) => [p.memberId, p.teamIndex])).toEqual([["a", 0], ["b", 0], ["e", 0], ["c", 1], ["d", 1]]);
    expect(m.turn).toMatchObject({ seq: 1, teamIndex: 0, drawerId: "a", phase: "READY", endsAt: null, wordId: null });
    expect(m).toMatchObject({ teamCount: 2, turnSeconds: 60, turnsPerTeam: 3, scores: [0, 0] });
  });

  it("people left out of every team just do not play", () => {
    expect(match({ teams: [["a", "b"], ["c", "d"]] }).players).toHaveLength(4);
  });

  it.each([
    ["one team", [["a", "b", "c", "d"]]],
    ["a team of one", [["a", "b", "c"], ["d"]]],
    ["somebody twice", [["a", "b"], ["b", "c"]]],
    ["somebody not in the room", [["a", "b"], ["c", "zz"]]],
    ["five teams", [["a", "b"], ["c", "d"], ["e"], ["a"], ["b"]]],
    ["not a list", "a,b"],
    ["a team that is not a list", [["a", "b"], "cd"]],
  ])("refuses %s", (_name, teams) => {
    expect(code(() => match({ teams }))).toBe("INVALID_TEAMS");
  });

  it.each([{ turnSeconds: 10 }, { turnSeconds: "60" }, { turnsPerTeam: 0 }, { turnsPerTeam: 7 }, { turnsPerTeam: 1.5 }])(
    "refuses the setting %o",
    (setting) => {
      expect(code(() => match(setting))).toBe("INVALID_CONFIG");
    }
  );
});

describe("a turn", () => {
  it("only the drawer starts it, and the clock and the word begin together", () => {
    expect(code(() => startTurn(match(), as("b"), 1, T0, deps))).toBe("NOT_YOUR_TURN");
    expect(code(() => startTurn(match(), host, 2, T0, deps))).toBe("STALE_TURN");
    const m = started(match());
    expect(m.turn).toMatchObject({ phase: "DRAWING", endsAt: T0 + 60_000, wordId: "W1" });
    // A second tap changes neither the word nor the clock.
    expect(startTurn(m, as("a"), 1, T0 + 5_000, deps).turn).toEqual(m.turn);
  });

  it("each word the team gets counts and brings a new one", () => {
    let m = got(started(match()), T0 + 1_000);
    expect(m.turn).toMatchObject({ guessedIds: ["W1"], wordId: "W2" });
    m = got(m, T0 + 2_000);
    expect(m.turn).toMatchObject({ guessedIds: ["W1", "W2"], wordId: "W3" });
    // The same press arriving twice does not count twice.
    expect(markGuessed(m, as("a"), 1, "W2", T0 + 2_100, deps).turn).toEqual(m.turn);
    expect(code(() => markGuessed(m, as("a"), 1, "W99", T0 + 2_100, deps))).toBe("STALE_WORD");
    expect(code(() => markGuessed(m, as("b"), 1, "W3", T0 + 2_100, deps))).toBe("NOT_YOUR_TURN");
  });

  it("when the time is up the word on the pencil still counts for five seconds, and then no more", () => {
    const m = got(started(match()), T0 + 1_000);
    expect(tick(m, T0 + 59_999).turn.phase).toBe("DRAWING");
    expect(tick(m, T0 + 60_000).turn.phase).toBe("REVIEW");
    const late = got(m, T0 + 65_000);
    expect(late.turn).toMatchObject({ phase: "REVIEW", guessedIds: ["W1", "W2"], wordId: null });
    expect(code(() => got(m, T0 + 65_001))).toBe("WRONG_PHASE");
  });

  it("the last word marked can be taken back, and returns to the pencil", () => {
    const two = got(got(started(match()), T0 + 1_000), T0 + 2_000);
    expect(code(() => undoGuess(two, as("a"), 1, "W1", T0 + 3_000))).toBe("STALE_WORD");
    const one = undoGuess(two, as("a"), 1, "W2", T0 + 3_000);
    expect(one.turn).toMatchObject({ guessedIds: ["W1"], wordId: "W2" });
    expect(code(() => undoGuess(started(match()), as("a"), 1, "W1", T0))).toBe("WRONG_PHASE");
  });

  it("the drawer closes it only after the time; whoever runs the room, at any moment", () => {
    const m = got(started(match({ teams: [["b", "a"], ["c", "d"]] })), T0 + 1_000);
    expect(code(() => endTurn(m, as("b"), 1, T0 + 2_000))).toBe("WRONG_PHASE");
    expect(code(() => endTurn(m, as("c"), 1, T0 + 70_000))).toBe("NOT_YOUR_TURN");
    for (const next of [endTurn(m, as("b"), 1, T0 + 60_000), endTurn(m, host, 1, T0 + 2_000)]) {
      expect(next.scores).toEqual([1, 0]);
      expect(next.turn).toMatchObject({ seq: 2, teamIndex: 1, drawerId: "c", phase: "READY", guessedIds: [] });
    }
  });
});

describe("the whole match", () => {
  it("teams take turns, the pencil goes around inside each, and the most points win", () => {
    let m = match({ turnsPerTeam: 4 });
    const drawers: string[] = [];
    let at = T0;
    while (m.status === "PLAYING") {
      drawers.push(m.turn.drawerId);
      m = started(m, at);
      // Team 1 gets one word each turn, team 2 none.
      if (m.turn.teamIndex === 0) m = got(m, at + 1_000);
      m = endTurn(m, host, m.turn.seq, at + 2_000);
      at += 10_000;
    }
    expect(drawers).toEqual(["a", "c", "b", "d", "e", "c", "a", "d"]);
    expect(m).toMatchObject({ status: "FINISHED", scores: [4, 0], winners: [0] });
    expect(m.finishedAt).not.toBeNull();
    expect(code(() => endTurn(m, host, m.turn.seq, at))).toBe("MATCH_CLOSED");
  });

  it("a tie has two winners", () => {
    let m = match({ turnsPerTeam: 1 });
    for (let i = 0; i < 2; i++) m = endTurn(got(started(m), T0 + 1), host, m.turn.seq, T0 + 2);
    expect(m).toMatchObject({ status: "FINISHED", winners: [0, 1] });
  });

  it("words do not repeat, in the match or in the next one, until all have been seen", () => {
    let m = got(got(started(match()), T0 + 1), T0 + 2);
    expect(m.usedWordIds).toEqual(["W1", "W2", "W3"]);
    const next = match({ usedWordIds: m.usedWordIds });
    expect(started(next).turn.wordId).toBe("W4");
    const all = match({ usedWordIds: WORDS.map((w) => w.id) });
    expect(started(all)).toMatchObject({ usedWordIds: ["W1"] });
  });

  it("only whoever runs the room cancels", () => {
    expect(code(() => cancelPizarrazoMatch(match(), as("b"), T0))).toBe("NOT_HOST");
    expect(cancelPizarrazoMatch(match(), host, T0).status).toBe("CANCELLED");
  });
});

describe("what each phone receives", () => {
  const m = got(started(match()), T0 + 1_000);

  it("the word on the pencil goes to the drawer and to nobody else", () => {
    expect(projectPizarrazo(m, "a", T0 + 2_000).turn.word).toEqual(findWord("W2"));
    for (const viewer of ["b", "c", "somebody-else"]) {
      const view = projectPizarrazo(m, viewer, T0 + 2_000);
      expect(view.turn.word).toBeNull();
      expect(JSON.stringify(view)).not.toContain(findWord("W2").es);
      expect(view).not.toHaveProperty("usedWordIds");
    }
  });

  it("counts the seconds left and the points of the turn being played", () => {
    expect(projectPizarrazo(m, "c", T0 + 12_000)).toMatchObject({ scores: [1, 0], turn: { msLeft: 48_000, phase: "DRAWING", late: false } });
    expect(projectPizarrazo(m, "a", T0 + 61_000).turn).toMatchObject({ msLeft: 0, phase: "REVIEW", late: true });
    expect(projectPizarrazo(m, "a", T0 + 66_000).turn.late).toBe(false);
  });
});

describe("the words", () => {
  it("there are enough, each in both languages and none twice", () => {
    expect(WORDS.length).toBeGreaterThanOrEqual(120);
    for (const word of WORDS) expect([word.es.trim(), word.en.trim()].every(Boolean)).toBe(true);
    expect(new Set(WORDS.map((w) => w.es.toLowerCase())).size).toBe(WORDS.length);
  });
});
