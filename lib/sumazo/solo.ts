/**
 * URBANO Sumazo for one player: the board and the moves of the group game (board.ts), dealt from a seed, so a phone and the
 * server can make the same numbers without sending them.
 *
 * LEVELS reach a number on one square within a limit of moves (public/niveles/sumazo.json). ENDLESS goes on until no two
 * equal neighbours are left, and the score is the sum of every join.
 *
 * public/sumazo-solo.js follows the same steps so the phone can move at once; __tests__/sumazoSolo.test.ts holds the two
 * together. A result is only ever worked out here, from the moves.
 */
import { dealNumber, hasPair, isAdjacent } from "./board";
import { CELLS, SIZE, SumazoError, type Move } from "./types";

/** A deal is named by a 32-bit number. */
export const isSeed = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/** A list of moves as a phone sends it: only the shape is checked here; whether each was possible is replaySolo's job. */
export const isPath = (value: unknown, maxMoves: number): value is Move[] =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= maxMoves &&
  value.every((move) => Array.isArray(move) && move.length === 2 && move.every((cell) => Number.isInteger(cell) && cell >= 0 && cell < CELLS));

function hash(seed: number, column: number, index: number): number {
  let x = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(column + 1, 0xc2b2ae35) ^ Math.imul(index + 1, 0x27d4eb2f);
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d);
  x ^= x >>> 12;
  x = Math.imul(x, 0x297a2d39);
  x ^= x >>> 15;
  return x >>> 0;
}

/** The `index`-th number that enters `column` in a deal. Column SIZE (there is none on the board) deals the starting board. */
export function soloValue(seed: number, column: number, index: number): number {
  return dealNumber({ rng: () => hash(seed, column, index) / 4294967296 });
}

/** The starting board of a deal, with at least one join to make. */
export function soloStart(seed: number): number[] {
  const board = (tryNumber: number) =>
    Array.from({ length: CELLS }, (_, cell) => soloValue(seed, SIZE, tryNumber * CELLS + cell));
  let cells = board(0);
  for (let tryNumber = 1; !hasPair(cells) && tryNumber < 100; tryNumber++) cells = board(tryNumber);
  return cells;
}

export interface SoloPlay {
  cells: number[];
  score: number;
  /** The biggest number on the board. */
  top: number;
  /** No two equal neighbours are left. */
  stuck: boolean;
}

/**
 * Plays `path` from the start of a deal. With a `goal`, the game is over at the move that reaches it, and a later move is
 * refused. Throws INVALID_MOVE at the first move that was not possible.
 */
export function replaySolo(seed: number, path: readonly Move[], options: { maxMoves: number; goal?: number }): SoloPlay {
  if (path.length > options.maxMoves) throw new SumazoError("INVALID_MOVE", "too many moves");
  const cells = soloStart(seed);
  const taken = new Array<number>(SIZE).fill(0);
  let score = 0;
  let top = Math.max(...cells);
  for (const [from, to] of path) {
    if (options.goal !== undefined && top >= options.goal) throw new SumazoError("INVALID_MOVE", "the goal was already reached");
    const inside = Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from < CELLS && to >= 0 && to < CELLS;
    if (!inside || !isAdjacent(from, to) || cells[from] !== cells[to]) throw new SumazoError("INVALID_MOVE");
    cells[to] *= 2;
    score += cells[to];
    top = Math.max(top, cells[to]);
    // The first square empties, what was above it falls, and a new number enters that column from the top.
    const column = from % SIZE;
    for (let at = from; at >= SIZE; at -= SIZE) cells[at] = cells[at - SIZE];
    cells[column] = soloValue(seed, column, taken[column]++);
  }
  return { cells, score, top, stuck: !hasPair(cells) };
}
