import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { InMemoryPuzzleProgressRepository } from "../lib/gaming/puzzles/db/inMemoryPuzzleProgressRepository";
import { readClaims } from "../lib/gaming/puzzles/readClaims";
import { recordSolved } from "../lib/gaming/puzzles/recordSolved";
import { MAX_LEVEL_MOVES } from "../lib/gaming/puzzles/types";
import { findSudokuLevel, SUDOKU_LEVELS, solvedIn, type SudokuEntry, type SudokuLevel } from "../lib/sudoku/levels";

/** The 60 levels of URBANO Sudoku, and what the server takes as proof that one was solved. */

const generator = createRequire(import.meta.url)("../scripts/buildSudokuLevels.cjs");
const digits = (text: string) => text.split("").map(Number);
const UNITS = [...Array(9).keys()].flatMap((u) => [
  [...Array(9).keys()].map((n) => u * 9 + n),
  [...Array(9).keys()].map((n) => n * 9 + u),
  [...Array(9).keys()].map((n) => (Math.floor(u / 3) * 3 + Math.floor(n / 3)) * 9 + (u % 3) * 3 + (n % 3)),
]);

/** How many ways a board can be filled, up to two: written here on its own, so the list is not checked by its maker. */
function ways(values: number[]): number {
  let best = -1;
  let options: number[] = [];
  for (let i = 0; i < 81; i++) {
    if (values[i]) continue;
    const taken = new Set(UNITS.filter((unit) => unit.includes(i)).flatMap((unit) => unit.map((c) => values[c])));
    const free = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => !taken.has(d));
    if (best < 0 || free.length < options.length) [best, options] = [i, free];
    if (free.length < 2) break;
  }
  if (best < 0) return 1;
  let found = 0;
  for (const d of options) {
    values[best] = d;
    found += ways(values);
    values[best] = 0;
    if (found > 1) break;
  }
  return found;
}

const empties = (level: SudokuLevel) => digits(level.puzzle).map((d, i) => (d ? -1 : i)).filter((i) => i >= 0);
const right = (level: SudokuLevel, cell: number): SudokuEntry => [cell, Number(level.solution[cell])];
const wrong = (level: SudokuLevel, cell: number): SudokuEntry => [cell, (Number(level.solution[cell]) % 9) + 1];
const solve = (level: SudokuLevel): SudokuEntry[] => empties(level).map((cell) => right(level, cell));

describe("the list of levels", () => {
  it("has 60 different boards, in five tiers that only go up", () => {
    expect(SUDOKU_LEVELS.map((level) => level.scenarioId)).toEqual([...Array(60).keys()].map((n) => `sudoku-${String(n + 1).padStart(3, "0")}`));
    expect(SUDOKU_LEVELS.map((level) => level.tier)).toEqual(generator.TIERS.flatMap((tier: string) => Array(generator.SIZES[tier]).fill(tier)));
    expect(new Set(SUDOKU_LEVELS.map((level) => level.puzzle)).size).toBe(60);
    expect(new Set(SUDOKU_LEVELS.map((level) => level.knownMinimumMoves))).toEqual(new Set([1]));
  });

  it("each board has exactly one solution, the one it carries", () => {
    for (const level of SUDOKU_LEVELS) {
      expect(level.puzzle, level.scenarioId).toMatch(/^[0-9]{81}$/);
      expect(level.solution, level.scenarioId).toMatch(/^[1-9]{81}$/);
      const solution = digits(level.solution);
      for (const unit of UNITS) expect(new Set(unit.map((i) => solution[i])).size, level.scenarioId).toBe(9);
      digits(level.puzzle).forEach((d, i) => { if (d) expect(solution[i], level.scenarioId).toBe(d); });
      expect(ways(digits(level.puzzle)), level.scenarioId).toBe(1);
    }
  });

  it("each can be solved by thinking, never guessing, and takes what its tier says", () => {
    for (const level of SUDOKU_LEVELS) {
      const graded = generator.grade(digits(level.puzzle));
      expect(graded, level.scenarioId).not.toBeNull();
      expect(graded.tier, level.scenarioId).toBe(level.tier);
      // Every step the grader takes is true: it never rules out the number that goes in a square.
      const board = generator.board(digits(level.puzzle));
      while (board.values.includes(0)) {
        expect(generator.TECHNIQUES.some(([, , step]: [string, number, (b: unknown) => boolean]) => step(board)), level.scenarioId).toBe(true);
        const lost = [...level.solution].findIndex((d, i) => (board.values[i] ? board.values[i] !== Number(d) : !(board.cand[i] & (1 << (Number(d) - 1)))));
        expect(lost, `${level.scenarioId}: square ${lost}`).toBe(-1);
      }
    }
  });

  it("starts with many numbers given and ends with far fewer and harder steps", () => {
    const given = (level: SudokuLevel) => digits(level.puzzle).filter(Boolean).length;
    expect(given(SUDOKU_LEVELS[0])).toBeGreaterThanOrEqual(36);
    expect(Math.min(...SUDOKU_LEVELS.filter((level) => level.tier === "easy").map(given))).toBeGreaterThanOrEqual(33);
    expect(Math.max(...SUDOKU_LEVELS.slice(16).map(given))).toBeLessThanOrEqual(30);
    const last = generator.grade(digits(SUDOKU_LEVELS[59].puzzle));
    expect(["xWing", "xyWing", "swordfish"]).toContain(last.hardest);
  });
});

describe("what the server takes as a solved level", () => {
  const level = SUDOKU_LEVELS[0];
  const [first, second] = empties(level);

  it("counts 1 plus the mistakes made on the way, and no level finished with three of them", () => {
    expect(solvedIn(level, solve(level))).toBe(1);
    expect(solvedIn(level, [wrong(level, first), ...solve(level)])).toBe(2);
    expect(solvedIn(level, [wrong(level, first), wrong(level, second), ...solve(level)])).toBe(3);
    expect(solvedIn(level, [wrong(level, first), wrong(level, first), wrong(level, second), ...solve(level)])).toBeNull();
  });

  it("refuses a board left unfinished, a square that is already filled, a number after the end and numbers out of range", () => {
    expect(solvedIn(level, solve(level).slice(1))).toBeNull();
    const fixed = digits(level.puzzle).findIndex(Boolean);
    expect(solvedIn(level, [right(level, fixed), ...solve(level)])).toBeNull();
    expect(solvedIn(level, [right(level, first), ...solve(level)])).toBeNull();
    expect(solvedIn(level, [...solve(level), right(level, first)])).toBeNull();
    for (const bad of [[81, 1], [-1, 1], [first, 0], [first, 10], [first, 1.5]] as SudokuEntry[]) {
      expect(solvedIn(level, [bad, ...solve(level)]), String(bad)).toBeNull();
    }
  });

  it("reads a claim only in its full shape, and keeps only its fields", () => {
    const claim = { game: "sudoku", levelId: level.scenarioId, path: solve(level) };
    expect(readClaims({ claims: [{ ...claim, gamingMemberId: "other", bestMoves: 1 }] })).toEqual([claim]);
    for (const bad of [
      { game: "sudoku", path: claim.path }, { ...claim, levelId: "x".repeat(41) }, { ...claim, path: [] },
      { ...claim, path: [[0, 0]] }, { ...claim, path: [[81, 1]] }, { ...claim, path: [[0]] }, { ...claim, path: "1234" },
      { ...claim, path: Array(MAX_LEVEL_MOVES + 1).fill([0, 1]) },
    ]) {
      expect(readClaims({ claims: [bad] })).toBeNull();
    }
  });

  it("saves the level with its count, keeps the best one and skips what does not solve it", async () => {
    const progress = new InMemoryPuzzleProgressRepository();
    const none = { getAttempt: async () => null };
    const save = (path: SudokuEntry[], levelId = level.scenarioId) =>
      recordSolved({ progress, attempts: { towers: none, rutas: none } }, "ana", [{ game: "sudoku", levelId, path }]);

    expect(await save(solve(level).slice(1))).toEqual({ saved: 0 });
    expect(await save(solve(level), "sudoku-999")).toEqual({ saved: 0 });
    expect(await progress.listForMember("ana")).toEqual([]);

    expect(await save([wrong(level, first), ...solve(level)])).toEqual({ saved: 1 });
    expect(await progress.listForMember("ana")).toEqual([{ game: "sudoku", levelId: level.scenarioId, bestMoves: 2 }]);
    await save(solve(level));
    await save([wrong(level, first), wrong(level, second), ...solve(level)]);
    expect(await progress.listForMember("ana")).toEqual([{ game: "sudoku", levelId: level.scenarioId, bestMoves: 1 }]);
    expect(findSudokuLevel(level.scenarioId)).toBe(level);
  });
});
