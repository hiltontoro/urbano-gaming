import { describe, expect, it } from "vitest";

import {
  cancelPuraPajaMatch,
  castVote,
  closeVoting,
  createPuraPajaMatch,
  endNow,
  nextTurn,
  skipTurn,
  startTurns,
  writeStatements,
} from "../lib/purapaja/match";
import { projectPuraPaja } from "../lib/purapaja/projection";
import { PuraPajaError, type Actor, type Deps, type PuraPajaMatch } from "../lib/purapaja/types";

/** The rules of URBANO Pura Paja (Product/Pura_Paja_Minigame.md). */

const NOW = 1_800_000_000_000;

/** Every shuffle keeps the order it was given: j is always i. */
const keepOrder: Deps = { rng: () => 0.999999 };

function people(n: number) {
  return Array.from({ length: n }, (_, i) => ({ memberId: `m${i}`, displayName: `P${i}` }));
}

const match = (n = 4) => createPuraPajaMatch({ id: "match-1", roomId: "room-1", players: people(n), now: NOW });
const who = (i: number): Actor => ({ memberId: `m${i}`, isHost: i === 0 });
const host = who(0);

const texts = (i: number) => ({ truth1: `verdad A de ${i}`, truth2: `verdad B de ${i}`, lie: `paja de ${i}` });

function written(n = 4, writers: number[] = Array.from({ length: n }, (_, i) => i)) {
  let m = match(n);
  for (const i of writers) m = writeStatements(m, who(i), texts(i));
  return m;
}

const started = (n = 4, writers?: number[]) => startTurns(written(n, writers), host, keepOrder);

/** Which position holds the lie in the open turn, and one that does not. */
const lieAt = (m: PuraPajaMatch) => m.open!.lieIndex;
const truthAt = (m: PuraPajaMatch) => (m.open!.lieIndex + 1) % 3;

function code(run: () => unknown) {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(PuraPajaError);
    return (err as PuraPajaError).code;
  }
  return "no error";
}

describe("dealing (PP-2)", () => {
  it("takes 3 to 20 different people and starts with everybody writing", () => {
    expect(match(3)).toMatchObject({ status: "PLAYING", phase: "WRITE", submissions: {}, order: [], open: null });
    expect(match(20).players).toHaveLength(20);
    expect(code(() => match(2))).toBe("INVALID_PLAYERS");
    expect(code(() => match(21))).toBe("INVALID_PLAYERS");
    const twice = [...people(3), people(1)[0]];
    expect(code(() => createPuraPajaMatch({ id: "x", roomId: "r", players: twice, now: NOW }))).toBe("INVALID_PLAYERS");
  });
});

describe("writing (PP-3 to PP-6)", () => {
  it("keeps each text tidied and lets it be changed until the turns start", () => {
    let m = writeStatements(match(), who(1), { truth1: "  Tengo   dos\nperros ", truth2: "Ca\u200bnto", lie: "Nunca vi el mar" });
    expect(m.submissions.m1).toEqual({ truth1: "Tengo dos perros", truth2: "Canto", lie: "Nunca vi el mar" });
    m = writeStatements(m, who(1), texts(1));
    expect(m.submissions.m1).toEqual(texts(1));
  });

  it("asks for three different texts of at most 100 characters as a person counts them", () => {
    const m = match();
    const send = (over: Record<string, unknown>) => code(() => writeStatements(m, who(1), { ...texts(1), ...over }));
    expect(send({ lie: "   " })).toBe("INVALID_STATEMENT");
    expect(send({ lie: "\u200b\u2060" })).toBe("INVALID_STATEMENT");
    expect(send({ lie: 7 })).toBe("INVALID_STATEMENT");
    expect(send({ lie: undefined })).toBe("INVALID_STATEMENT");
    expect(send({ lie: "a\u0007b" })).toBe("INVALID_STATEMENT");
    expect(send({ lie: "x".repeat(101) })).toBe("INVALID_STATEMENT");
    expect(send({ lie: "😀".repeat(100) })).toBe("no error");
    expect(send({ truth2: "  VERDAD a de 1 " })).toBe("REPEATED_STATEMENT");
    expect(send({ lie: "Vérdad A de 1" })).toBe("REPEATED_STATEMENT");
  });

  it("is only for people in the match, and closes when the turns start", () => {
    expect(code(() => writeStatements(match(), who(9), texts(9)))).toBe("NOT_A_PLAYER");
    expect(code(() => writeStatements(started(), who(1), texts(1)))).toBe("WRITING_CLOSED");
  });

  it("lets whoever runs the room start with two writers or more", () => {
    expect(code(() => startTurns(written(4, [1]), host, keepOrder))).toBe("NOT_ENOUGH_WRITERS");
    expect(code(() => startTurns(written(), who(1), keepOrder))).toBe("NOT_HOST");
    const m = started(4, [1, 3]);
    expect(m).toMatchObject({ phase: "VOTE", order: ["m1", "m3"] });
    expect(m.open).toMatchObject({ seq: 1, authorId: "m1", votes: {} });
    // a second tap does nothing
    expect(startTurns(m, host, keepOrder)).toBe(m);
  });
});

describe("a turn (PP-7 to PP-12)", () => {
  it("puts the three on the table in a shuffled order and remembers which is the lie", () => {
    const positions = new Set<number>();
    for (let seed = 0; seed < 60; seed++) {
      let step = seed;
      const rng = () => ((step = (step * 137 + 71) % 1009) / 1009);
      const m = startTurns(written(), host, { rng });
      const author = m.open!.authorId;
      const mine = m.submissions[author];
      expect([...m.open!.statements].sort()).toEqual([mine.truth1, mine.truth2, mine.lie].sort());
      expect(m.open!.statements[m.open!.lieIndex]).toBe(mine.lie);
      positions.add(m.open!.lieIndex);
    }
    expect([...positions].sort()).toEqual([0, 1, 2]);
  });

  it("takes a secret vote from everybody but the author, changeable until it is closed", () => {
    let m = started();
    expect(code(() => castVote(m, who(0), { seq: 1, choice: 0 }))).toBe("OWN_TURN");
    expect(code(() => castVote(m, who(9), { seq: 1, choice: 0 }))).toBe("NOT_A_PLAYER");
    for (const choice of [-1, 3, 1.5, "1", null]) expect(code(() => castVote(m, who(1), { seq: 1, choice }))).toBe("INVALID_VOTE");
    m = castVote(m, who(1), { seq: 1, choice: 0 });
    expect(m.open!.votes).toEqual({ m1: 0 });
    expect(castVote(m, who(1), { seq: 1, choice: 0 })).toBe(m);
    m = castVote(m, who(1), { seq: 1, choice: 2 });
    expect(m.open!.votes).toEqual({ m1: 2 });
    // a tap aimed at another turn does nothing
    expect(castVote(m, who(2), { seq: 2, choice: 0 })).toBe(m);
  });

  it("gives 1 point for spotting the lie and 1 to the author for each person fooled (PP-13)", () => {
    let m = started(5); // m0 is the author
    m = castVote(m, who(1), { seq: 1, choice: lieAt(m) });
    m = castVote(m, who(2), { seq: 1, choice: truthAt(m) });
    m = castVote(m, who(3), { seq: 1, choice: truthAt(m) });
    expect(code(() => closeVoting(m, who(1), 1))).toBe("NOT_HOST");
    const done = closeVoting(m, host, 1); // m4 did not vote
    expect(done.phase).toBe("REVEAL");
    expect(done.open).toBeNull();
    expect(done.players.map((p) => [p.points, p.fooled, p.spotted])).toEqual([
      [2, 2, 0],
      [1, 0, 1],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]);
    expect(done.last).toMatchObject({ seq: 1, authorId: "m0", spottedIds: ["m1"], fooledIds: ["m2", "m3"], lieIndex: m.open!.lieIndex });
    // the same tap again gives no more points
    expect(closeVoting(done, host, 1)).toBe(done);
  });

  it("lets whoever runs the room skip somebody who is not there, with no points (PP-12)", () => {
    let m = started();
    m = castVote(m, who(1), { seq: 1, choice: truthAt(m) });
    expect(code(() => skipTurn(m, who(1), 1, NOW, keepOrder))).toBe("NOT_HOST");
    expect(skipTurn(m, host, 2, NOW, keepOrder)).toBe(m);
    const skipped = skipTurn(m, host, 1, NOW, keepOrder);
    expect(skipped.open).toMatchObject({ seq: 2, authorId: "m1", votes: {} });
    expect(skipped.players.map((p) => p.points)).toEqual([0, 0, 0, 0]);
    expect(skipTurn(skipped, host, 1, NOW, keepOrder)).toBe(skipped);
  });

  it("moves on only from a reveal, once", () => {
    const m = started();
    expect(nextTurn(m, host, 1, NOW, keepOrder)).toBe(m);
    const shown = closeVoting(m, host, 1);
    expect(code(() => nextTurn(shown, who(2), 1, NOW, keepOrder))).toBe("NOT_HOST");
    const next = nextTurn(shown, host, 1, NOW, keepOrder);
    expect(next).toMatchObject({ phase: "VOTE", last: null });
    expect(next.open!.seq).toBe(2);
    expect(nextTurn(next, host, 1, NOW, keepOrder)).toBe(next);
  });
});

/** Plays every turn; `votes(turnNumber, voter)` says whether that voter spots the lie, or null for no vote. */
function playAll(m: PuraPajaMatch, votes: (turn: number, voter: number) => boolean | null) {
  while (m.status === "PLAYING") {
    const seq = m.open!.seq;
    m.players.forEach((p, i) => {
      if (p.memberId === m.open!.authorId) return;
      const spots = votes(seq, i);
      if (spots === null) return;
      m = castVote(m, who(i), { seq, choice: spots ? lieAt(m) : truthAt(m) });
    });
    m = closeVoting(m, host, seq);
    m = nextTurn(m, host, seq, NOW + seq, keepOrder);
  }
  return m;
}

const nothingWritten = (m: PuraPajaMatch) => {
  expect(m.submissions).toEqual({});
  expect(m.open).toBeNull();
  expect(m.last).toBeNull();
  expect(JSON.stringify(m)).not.toMatch(/verdad|paja de/i);
};

describe("the end (PP-14, PP-15, PP-17)", () => {
  it("ends when everyone who wrote has had a turn, names the winners and erases what was written", () => {
    // only m2 spots lies: 3 points for that, and 3 more for fooling everybody on their own turn
    const done = playAll(started(4), (_turn, voter) => voter === 2);
    expect(done).toMatchObject({ status: "FINISHED", endReason: "COMPLETED", winnerIds: ["m2"] });
    expect(done.players.map((p) => p.points)).toEqual([2, 2, 6, 2]);
    nothingWritten(done);
    const view = projectPuraPaja(done, "m1");
    expect(view.tie).toBe(false);
    expect(view.mostFooled).toEqual({ ids: ["m2"], count: 3 });
    expect(view.mostSpotted).toEqual({ ids: ["m2"], count: 3 });
  });

  it("names everybody on top, and says only «empate» when all end level", () => {
    let m = started(4);
    m = castVote(m, who(1), { seq: 1, choice: lieAt(m) });
    m = castVote(m, who(2), { seq: 1, choice: lieAt(m) });
    const two = endNow(closeVoting(m, host, 1), host, 1, NOW);
    expect(two).toMatchObject({ status: "FINISHED", endReason: "ENDED_EARLY", winnerIds: ["m1", "m2"] });
    expect(projectPuraPaja(two, "m0").tie).toBe(false);
    expect(projectPuraPaja(two, "m0").mostSpotted).toEqual({ ids: ["m1", "m2"], count: 1 });
    nothingWritten(two);

    let level = started(3, [1, 2]);
    level = skipTurn(skipTurn(level, host, 1, NOW, keepOrder), host, 2, NOW, keepOrder);
    expect(level).toMatchObject({ status: "FINISHED", endReason: "COMPLETED" });
    expect(projectPuraPaja(level, "m0")).toMatchObject({ tie: true, mostFooled: null, mostSpotted: null });
    nothingWritten(level);
  });

  it("may be ended after any reveal, and only then", () => {
    const m = started();
    expect(endNow(m, host, 1, NOW)).toBe(m);
    const shown = closeVoting(m, host, 1);
    expect(code(() => endNow(shown, who(1), 1, NOW))).toBe("NOT_HOST");
    const done = endNow(shown, host, 1, NOW);
    expect(done.endReason).toBe("ENDED_EARLY");
    expect(endNow(done, host, 1, NOW)).toBe(done);
  });

  it("lets someone who did not write vote and win, with no turn of their own", () => {
    const done = playAll(started(3, [0, 1]), (_turn, voter) => voter === 2);
    expect(done.winnerIds).toEqual(["m2"]);
    expect(done.players[2]).toMatchObject({ points: 2, spotted: 2 });
  });

  it("can be cancelled by whoever runs the room, erasing what was written", () => {
    expect(code(() => cancelPuraPajaMatch(started(), who(1), NOW))).toBe("NOT_HOST");
    const cancelled = cancelPuraPajaMatch(started(), host, NOW);
    expect(cancelled.status).toBe("CANCELLED");
    nothingWritten(cancelled);
    expect(cancelPuraPajaMatch(cancelled, host, NOW)).toBe(cancelled);
    expect(code(() => castVote(cancelled, who(1), { seq: 1, choice: 0 }))).toBe("MATCH_CLOSED");
    expect(code(() => writeStatements(cancelled, who(1), texts(1)))).toBe("MATCH_CLOSED");
  });

  it("plays out with twenty people", () => {
    const done = playAll(started(20), (turn, voter) => (turn + voter) % 3 === 0);
    expect(done.status).toBe("FINISHED");
    expect(done.players.reduce((sum, p) => sum + p.points, 0)).toBe(20 * 19);
  });

  it("never changes the match it was given", () => {
    const m = started();
    const before = JSON.stringify(m);
    closeVoting(castVote(m, who(1), { seq: 1, choice: 0 }), host, 1);
    skipTurn(m, host, 1, NOW, keepOrder);
    cancelPuraPajaMatch(m, host, NOW);
    expect(JSON.stringify(m)).toBe(before);
  });
});

describe("what each phone receives (PP-16)", () => {
  const wire = (m: PuraPajaMatch, i: number) => JSON.stringify(projectPuraPaja(m, `m${i}`));

  it("while writing, only your own text and who has finished", () => {
    const m = written(4, [1, 2]);
    expect(wire(m, 0)).not.toContain("paja de");
    expect(wire(m, 1)).toContain("paja de 1");
    expect(wire(m, 1)).not.toContain("paja de 2");
    expect(projectPuraPaja(m, "m3").wroteIds).toEqual(["m1", "m2"]);
  });

  it("during a turn, the three texts of that person only, no lie position and nobody's vote", () => {
    let m = started();
    m = castVote(m, who(1), { seq: 1, choice: 2 });
    m = castVote(m, who(2), { seq: 1, choice: 1 });
    for (let i = 0; i < 4; i++) {
      const sent = wire(m, i);
      expect(sent).not.toContain("lieIndex");
      expect(sent).not.toContain('"votes"');
      expect(sent).not.toContain("paja de 1");
      expect(sent).not.toContain("paja de 2");
    }
    expect(projectPuraPaja(m, "m1").turn).toMatchObject({ yourVote: 2, votedIds: ["m1", "m2"], voterCount: 3 });
    expect(projectPuraPaja(m, "m3").turn!.yourVote).toBeNull();
    // the author receives no more than anybody else
    expect(projectPuraPaja(m, "m0").turn).toEqual(projectPuraPaja(m, "m3").turn);
  });

  it("after the reveal, everybody the same", () => {
    const m = closeVoting(started(), host, 1);
    for (let i = 0; i < 4; i++) expect(projectPuraPaja(m, `m${i}`).last).toMatchObject({ lieIndex: m.last!.lieIndex, total: 4 });
    expect(wire(m, 2)).not.toContain("paja de 1");
  });
});
