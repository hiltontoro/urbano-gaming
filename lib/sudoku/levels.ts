import levels from "../../public/niveles/sudoku.json";

/** One level of URBANO Sudoku, as public/niveles/sudoku.json has it (scripts/buildSudokuLevels.cjs builds the list). */
export interface SudokuLevel {
  scenarioId: string;
  scenarioVersion: number;
  /** "easy", "medium", "hard", "expert" or "master". */
  tier: string;
  /** 81 digits, row by row; 0 is a square to fill. */
  puzzle: string;
  /** The only way to fill it. */
  solution: string;
  /** Solving within this many seconds wins the first star; without a wrong number too, the second. */
  starSeconds: number;
  /** 1: what the best solve is saved as (two stars). */
  knownMinimumMoves: number;
}

/** One number put on the board: the square (0 to 80, row by row) and the number (1 to 9). */
export type SudokuEntry = [number, number];

/** Each wrong number adds this to the time of a solve, so trying numbers one by one does not pay. public/sudoku.js too. */
export const MISTAKE_SECONDS = 30;
/** The longest time a phone reports; past a level's own time it only matters that it is past it. */
export const MAX_SECONDS = 999999;

export const SUDOKU_LEVELS: SudokuLevel[] = levels;

export const findSudokuLevel = (levelId: string): SudokuLevel | undefined =>
  SUDOKU_LEVELS.find((level) => level.scenarioId === levelId);

const isWhole = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/** 1 to `max` well-formed entries. Says nothing about whether they solve anything. */
export function isEntries(path: unknown, max: number): path is SudokuEntry[] {
  return Array.isArray(path) && path.length >= 1 && path.length <= max && path.every(
    (entry) => Array.isArray(entry) && entry.length === 2 && isWhole(entry[0], 0, 80) && isWhole(entry[1], 1, 9)
  );
}

/**
 * What a solve is saved as, or null when `path` does not solve the level: 1 for two stars (within the level's time and with no
 * wrong number), 2 for one (within the time), 3 for none. The numbers are put in the order given: a right one fills its square
 * for good, a wrong one is a mistake. `seconds` is what the phone's clock ran, without the mistakes' penalty, and is the
 * phone's word: nothing but the star hangs on it. Without it there is no star.
 */
export function solvedIn(level: SudokuLevel, path: readonly SudokuEntry[], seconds?: number): 1 | 2 | 3 | null {
  const filled = level.puzzle.split("").map(Number);
  let open = filled.filter((digit) => digit === 0).length;
  let mistakes = 0;
  for (const [cell, digit] of path) {
    if (!open || !isWhole(cell, 0, 80) || !isWhole(digit, 1, 9) || filled[cell]) return null;
    if (level.solution[cell] === String(digit)) {
      filled[cell] = digit;
      open -= 1;
    } else mistakes += 1;
  }
  if (open) return null;
  if (seconds === undefined || seconds + mistakes * MISTAKE_SECONDS > level.starSeconds) return 3;
  return mistakes ? 2 : 1;
}
