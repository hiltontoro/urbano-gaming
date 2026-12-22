import { describe, expect, it } from "vitest";

import { DEALT, dealRound, hasPair, isAdjacent, replay } from "../lib/sumazo/board";
import {
  cancelSumazoMatch,
  createSumazoMatch,
  endNow,
  nextRound,
  playMoves,
  roundOver,
} from "../lib/sumazo/match";
import { projectSumazo } from "../lib/sumazo/projection";
import { SumazoError, type Actor, type Deps, type Move, type SumazoMatch } from "../lib/sumazo/types";

/** URBANO Sumazo rules (Product/Sumazo_Minigame.md, SZ-n). */

const seeded = (seed = 7): Deps => {
  let state = seed >>> 0;
  return { rng: () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32 };
};

const NOW = 1_000_000;
const HOST: Actor = { memberId: "m0", isHost: true };
const guest = (i: number): Actor => ({ memberId: `m${i}`, isHost: false });
const people = (n: number) => Array.from({ length: n }, (_, i) => ({ memberId: `m${i}`, displayName: `P${i}` }));
const deal = (n = 3, seed = 7) => createSumazoMatch({ id: "match-1", roomId: "room-1", players: people(n), now: NOW }, seeded(seed));
const code = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    if (err instanceof SumazoError) return err.code;
    throw err;
  }
  return null;
};

/** Every move the board allows. */
function legal(cells: number[]): Move[] {
  const out: Move[] = [];
  for (let a = 0; a < 25; a++) for (let b = 0; b < 25; b++) if (isAdjacent(a, b) && cells[a] === cells[b]) out.push([a, b]);
  return out;
}

/** `count` real moves from the start of the match's round, or as many as the board allows. */
function movesFor(match: SumazoMatch, count: number, pick = 0): Move[] {
  const moves: Move[] = [];
  while (moves.length < count) {
    const options = legal(replay(match.round!, moves).cells);
    if (!options.length) break;
    moves.push(options[Math.min(pick, options.length - 1)]);
  }
  return moves;
}

const startsAt = (m: SumazoMatch) => m.round!.startsAt;
const endsAt = (m: SumazoMatch) => m.round!.endsAt;

/** A board with known numbers: the first row is 2 2 4 8 1, the rest never pair; each column's new numbers are its own. */
const KNOWN = {
  cells: [2, 2, 4, 8, 1, 16, 32, 64, 128, 256, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 2, 4, 8, 16, 32],
  incoming: [[101, 102], [201, 202], [301, 302], [401, 402], [501, 502]],
};

describe("the board", () => {
  it("counts only up, down, left and right as neighbours", () => {
    expect(isAdjacent(0, 1)).toBe(true);
    expect(isAdjacent(0, 5)).toBe(true);
    expect(isAdjacent(4, 5)).toBe(false); // end of one row, start of the next
    expect(isAdjacent(0, 6)).toBe(false); // diagonal
    expect(isAdjacent(7, 7)).toBe(false);
  });

  it("SZ-4, SZ-6: joins two equal neighbours into their sum on the second square, and the column is filled from above", () => {
    // Left to right on the top row: the sum stays at 1, the new number enters where the first one was.
    const across = replay(KNOWN, [[0, 1]]);
    expect(across.cells.slice(0, 5)).toEqual([101, 4, 4, 8, 1]);
    expect(across.score).toBe(4);
    // Then 4 with 4, sideways again: points add up.
    const twice = replay(KNOWN, [[0, 1], [1, 2]]);
    expect(twice.cells.slice(0, 5)).toEqual([101, 201, 8, 8, 1]);
    expect(twice.score).toBe(4 + 8);
  });

  it("lets what was above fall, the sum included when the empty square was right under it", () => {
    const column = { cells: KNOWN.cells.slice(), incoming: KNOWN.incoming };
    column.cells[5] = 2; // column 0 reads 2, 2, 1, 32, 2 from the top
    // Tapping the upper one first: the sum is made below, the top is filled.
    expect(replay(column, [[0, 5]]).cells.filter((_, i) => i % 5 === 0)).toEqual([101, 4, 1, 32, 2]);
    // Tapping the lower one first: the sum is made above and falls into the hole, which looks the same.
    expect(replay(column, [[5, 0]]).cells.filter((_, i) => i % 5 === 0)).toEqual([101, 4, 1, 32, 2]);
    // From the middle of a column, everything above moves down one and only that column changes.
    const low = { cells: KNOWN.cells.slice(), incoming: KNOWN.incoming };
    low.cells[11] = 32; // row 2: 1, 32, ... under 32
    const after = replay(low, [[11, 6]]);
    expect(after.cells.filter((_, i) => i % 5 === 1)).toEqual([201, 2, 64, 64, 4]);
    expect(after.cells.filter((_, i) => i % 5 !== 1)).toEqual(KNOWN.cells.filter((_, i) => i % 5 !== 1));
  });

  it("refuses a move that could not be made", () => {
    for (const move of [[0, 2], [0, 6], [2, 3], [0, 0], [0, 25], [-1, 0]] as Move[]) {
      expect(code(() => replay(KNOWN, [move]))).toBe("INVALID_MOVE");
    }
    expect(code(() => replay(KNOWN, Array.from({ length: 31 }, () => [0, 1] as Move)))).toBe("INVALID_MOVE");
  });

  it("knows when no two equal neighbours are left", () => {
    expect(hasPair(KNOWN.cells)).toBe(true);
    const none = KNOWN.cells.slice();
    none[1] = 1024;
    expect(hasPair(none)).toBe(false);
    expect(replay({ cells: none, incoming: KNOWN.incoming }, []).stuck).toBe(true);
  });

  it("SZ-3: deals 1s, 2s and 4s with something to do, and enough numbers for every move of a round in each column", () => {
    const values = DEALT.map(([value]) => value);
    expect(values).toEqual([1, 2, 4]);
    for (let seed = 1; seed <= 200; seed++) {
      const { cells, incoming } = dealRound(seeded(seed));
      expect(cells).toHaveLength(25);
      expect(hasPair(cells)).toBe(true);
      expect(incoming).toHaveLength(5);
      expect(incoming.every((column) => column.length === 30)).toBe(true);
      expect([...cells, ...incoming.flat()].every((v) => values.includes(v))).toBe(true);
    }
    expect(dealRound(seeded(3))).toEqual(dealRound(seeded(3)));
    expect(dealRound(seeded(3))).not.toEqual(dealRound(seeded(4)));
  });
});

describe("a match", () => {
  it("SZ-1: is for 2 to 20 different people and opens the first round after a countdown", () => {
    for (const n of [1, 21]) expect(code(() => deal(n))).toBe("INVALID_PLAYERS");
    expect(code(() => createSumazoMatch({ id: "m", roomId: "r", players: [...people(2), people(1)[0]], now: NOW }, seeded()))).toBe("INVALID_PLAYERS");
    const match = deal(20);
    expect(match.status).toBe("PLAYING");
    expect(match.round).toMatchObject({ number: 1, startsAt: NOW + 4000, endsAt: NOW + 4000 + 120000, played: {} });
    expect(match.players.every((p) => p.scores.length === 0)).toBe(true);
  });

  it("SZ-8: works the points out itself from the moves sent, and keeps only ever more of them", () => {
    const match = deal();
    const all = movesFor(match, 5);
    const at = startsAt(match) + 1000;
    const first = playMoves(match, guest(1), { round: 1, moves: all.slice(0, 2) }, at);
    expect(first.round!.played.m1).toEqual({ moves: all.slice(0, 2), score: replay(match.round!, all.slice(0, 2)).score, stuck: false });
    const second = playMoves(first, guest(1), { round: 1, moves: all }, at);
    expect(second.round!.played.m1.score).toBe(replay(match.round!, all).score);
    // The same list again, or an older one, changes nothing.
    expect(playMoves(second, guest(1), { round: 1, moves: all }, at)).toBe(second);
    expect(playMoves(second, guest(1), { round: 1, moves: all.slice(0, 3) }, at)).toBe(second);
    // A list that rewrites what was counted is refused, and so is a move that could not be made.
    const other = movesFor(match, 6, 1);
    expect(other[0]).not.toEqual(all[0]);
    expect(code(() => playMoves(second, guest(1), { round: 1, moves: other }, at))).toBe("MOVES_OUT_OF_SYNC");
    expect(code(() => playMoves(second, guest(1), { round: 1, moves: [...all, [0, 6]] }, at))).toBe("INVALID_MOVE");
    for (const moves of [null, "0,1", [[0]], [[0, 1.5]], [[0, 25]], [[0, "1"]], Array.from({ length: 31 }, () => [0, 1])]) {
      expect(code(() => playMoves(match, guest(1), { round: 1, moves }, at))).toBe("INVALID_MOVE");
    }
    expect(match.round!.played).toEqual({});
  });

  it("takes moves only from its players, only of the round in course and only in time", () => {
    const match = deal(2);
    const moves = movesFor(match, 2);
    expect(code(() => playMoves(match, guest(5), { round: 1, moves }, startsAt(match)))).toBe("NOT_A_PLAYER");
    expect(playMoves(match, guest(1), { round: 2, moves }, startsAt(match))).toBe(match);
    expect(code(() => playMoves(match, guest(1), { round: 1, moves }, startsAt(match) - 1001))).toBe("ROUND_NOT_STARTED");
    expect(playMoves(match, guest(1), { round: 1, moves }, startsAt(match) - 1000)).not.toBe(match);
    // SZ-8: three seconds for a move on its way, no more.
    expect(playMoves(match, guest(1), { round: 1, moves }, endsAt(match) + 3000)).not.toBe(match);
    expect(playMoves(match, guest(1), { round: 1, moves }, endsAt(match) + 3001)).toBe(match);
  });

  it("SZ-7: a round is over once the time and its grace pass, or when everybody has nothing more to do", () => {
    let match = deal(2);
    const at = startsAt(match);
    expect(roundOver(match, at)).toBe(false);
    expect(roundOver(match, endsAt(match) + 3000)).toBe(false);
    expect(roundOver(match, endsAt(match) + 3001)).toBe(true);
    const full = movesFor(match, 30);
    expect(full.length).toBeGreaterThan(0);
    match = playMoves(match, guest(1), { round: 1, moves: full }, at);
    expect(match.round!.played.m1.moves.length === 30 || match.round!.played.m1.stuck).toBe(true);
    expect(roundOver(match, at)).toBe(false); // somebody has not finished
    match = playMoves(match, HOST, { round: 1, moves: full }, at);
    expect(roundOver(match, at)).toBe(true);
  });

  it("SZ-10: only the runner moves on, only from a round that is over, and a second tap does nothing", () => {
    let match = deal(3);
    const at = startsAt(match) + 500;
    match = playMoves(match, guest(1), { round: 1, moves: movesFor(match, 4) }, at);
    const over = endsAt(match) + 4000;
    expect(code(() => nextRound(match, guest(1), 1, over))).toBe("NOT_HOST");
    expect(nextRound(match, HOST, 1, at)).toBe(match);
    expect(nextRound(match, HOST, 2, over)).toBe(match);
    const second = nextRound(match, HOST, 1, over, seeded(99));
    expect(second.round).toMatchObject({ number: 2, startsAt: over + 4000, played: {} });
    expect(second.round!.cells).not.toEqual(match.round!.cells);
    expect(second.players.map((p) => p.scores)).toEqual([[0], [match.round!.played.m1.score], [0]]);
    expect(nextRound(second, HOST, 1, over)).toBe(second);
  });

  it("SZ-11: ends after three rounds with the highest total on top", () => {
    let match = deal(3);
    let at = startsAt(match);
    for (let number = 1; number <= 3; number++) {
      at = startsAt(match) + 100;
      match = playMoves(match, guest(1), { round: number, moves: movesFor(match, 6) }, at);
      match = playMoves(match, guest(2), { round: number, moves: movesFor(match, 2) }, at);
      at = endsAt(match) + 3001;
      match = nextRound(match, HOST, number, at, seeded(number + 10));
    }
    expect(match).toMatchObject({ status: "FINISHED", endReason: "COMPLETED", round: null, winnerIds: ["m1"], finishedAt: at });
    expect(match.players.every((p) => p.scores.length === 3)).toBe(true);
    expect(code(() => playMoves(match, guest(1), { round: 3, moves: [] }, at))).toBe("MATCH_CLOSED");
    expect(code(() => nextRound(match, HOST, 3, at))).toBe("MATCH_CLOSED");
    expect(endNow(match, HOST, 3, at)).toBe(match);
  });

  it("may be ended after a round's table, and says so; level on top, everybody wins together", () => {
    const match = deal(2);
    expect(endNow(match, HOST, 1, startsAt(match))).toBe(match);
    const ended = endNow(match, HOST, 1, endsAt(match) + 3001);
    expect(ended).toMatchObject({ status: "FINISHED", endReason: "ENDED_EARLY", winnerIds: ["m0", "m1"], round: null });
    expect(projectSumazo(ended, "m0", 0).tie).toBe(true);
    expect(code(() => endNow(match, guest(1), 1, endsAt(match) + 3001))).toBe("NOT_HOST");
  });

  it("can be cancelled by the runner, leaving no board", () => {
    const match = deal(2);
    expect(code(() => cancelSumazoMatch(match, guest(1), NOW))).toBe("NOT_HOST");
    const cancelled = cancelSumazoMatch(match, HOST, NOW);
    expect(cancelled).toMatchObject({ status: "CANCELLED", round: null });
    expect(cancelSumazoMatch(cancelled, HOST, NOW)).toBe(cancelled);
  });
});

describe("SZ-9: what a phone is sent", () => {
  function played() {
    let match = deal(3);
    const at = startsAt(match) + 500;
    const mine = movesFor(match, 3);
    match = playMoves(match, guest(1), { round: 1, moves: mine }, at);
    match = playMoves(match, guest(2), { round: 1, moves: movesFor(match, 30, 1) }, at);
    return { match, at, mine };
  }

  it("during a round: the board and its own moves, and nobody's points", () => {
    const { match, at, mine } = played();
    const view = projectSumazo(match, "m1", at);
    expect(view.round).toMatchObject({ number: 1, over: false, startsInMs: -500, endsInMs: 119500, movesAllowed: 30, doneIds: ["m2"] });
    expect(view.round!.board).toEqual({ cells: match.round!.cells, incoming: match.round!.incoming, moves: mine });
    expect(view.players.map((p) => [p.total, p.roundScore])).toEqual([[0, null], [0, null], [0, null]]);
    // Nobody else's moves leave the server.
    expect(match.round!.played.m2.moves.length).toBeGreaterThan(mine.length);
    expect(JSON.stringify(view)).not.toContain(JSON.stringify(match.round!.played.m2.moves).slice(1, -1));
    expect(projectSumazo(match, "m0", at).round!.board!.moves).toEqual([]);
  });

  it("gives somebody who is watching no board at all", () => {
    const { match, at } = played();
    const view = projectSumazo(match, "stranger", at);
    expect(view.you).toEqual({ memberId: "stranger", playing: false });
    expect(view.round!.board).toBeNull();
  });

  it("once the round is over: everybody's points for it, and no board", () => {
    const { match } = played();
    const view = projectSumazo(match, "m1", endsAt(match) + 3001);
    expect(view.round).toMatchObject({ over: true, board: null });
    expect(view.players.map((p) => p.roundScore)).toEqual([0, match.round!.played.m1.score, match.round!.played.m2.score]);
    expect(view.players.map((p) => p.total)).toEqual(view.players.map((p) => p.roundScore));
  });
});
