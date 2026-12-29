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
  /** 1: a solve counts 1 plus its mistakes, and one without any earns the star. */
  knownMinimumMoves: number;
}

/** One number put on the board: the square (0 to 80, row by row) and the number (1 to 9). */
export type SudokuEntry = [number, number];

/** With this many wrong numbers the level is lost. public/sudoku.js counts the same. */
export const MAX_MISTAKES = 3;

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
 * What a level was solved in, as the list counts it (1 plus the wrong numbers), or null when `path` does not solve it.
 * The numbers are put in the order given: a right one fills its square for good, a wrong one is a mistake, and the third
 * mistake ends the level.
 */
export function solvedIn(level: SudokuLevel, path: readonly SudokuEntry[]): number | null {
  const filled = level.puzzle.split("").map(Number);
  let open = filled.filter((digit) => digit === 0).length;
  let mistakes = 0;
  for (const [cell, digit] of path) {
    if (!open || !isWhole(cell, 0, 80) || !isWhole(digit, 1, 9) || filled[cell]) return null;
    if (level.solution[cell] === String(digit)) {
      filled[cell] = digit;
      open -= 1;
    } else if (++mistakes >= MAX_MISTAKES) return null;
  }
  return open === 0 ? 1 + mistakes : null;
}
