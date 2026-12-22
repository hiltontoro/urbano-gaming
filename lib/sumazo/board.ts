/**
 * The board of Sumazo (SZ-3 to SZ-6): what a move does. Pure and exact, because
 * the server works every score out again from the moves a phone sends (SZ-8).
 * public/sumazo.js follows the same steps so the phone can move at once;
 * __tests__/sumazoPage.test.ts holds the two together.
 */

import { CELLS, MOVES_PER_ROUND, SIZE, SumazoError, type Deps, type Move } from "./types";

/** SZ-3: the numbers that are dealt, and how often. */
export const DEALT: ReadonlyArray<readonly [value: number, weight: number]> = [
  [1, 45],
  [2, 35],
  [4, 20],
];

const TOTAL_WEIGHT = DEALT.reduce((sum, [, weight]) => sum + weight, 0);

export function dealNumber(deps: Deps): number {
  let at = deps.rng() * TOTAL_WEIGHT;
  for (const [value, weight] of DEALT) {
    at -= weight;
    if (at < 0) return value;
  }
  return DEALT[DEALT.length - 1][0];
}

/** Side by side on the same row or column; never diagonal. */
export function isAdjacent(a: number, b: number): boolean {
  const rows = Math.abs(Math.floor(a / SIZE) - Math.floor(b / SIZE));
  const cols = Math.abs((a % SIZE) - (b % SIZE));
  return rows + cols === 1;
}

export function hasPair(cells: readonly number[]): boolean {
  for (let i = 0; i < CELLS; i++) {
    if (i % SIZE < SIZE - 1 && cells[i] === cells[i + 1]) return true;
    if (i + SIZE < CELLS && cells[i] === cells[i + SIZE]) return true;
  }
  return false;
}

/** A starting board with something to do on it, and every column's line of numbers to come. */
export function dealRound(deps: Deps): { cells: number[]; incoming: number[][] } {
  const board = () => Array.from({ length: CELLS }, () => dealNumber(deps));
  let cells = board();
  // With three values on 25 squares this practically never repeats; the bound keeps a broken generator from hanging.
  for (let tries = 0; !hasPair(cells) && tries < 100; tries++) cells = board();
  // One number comes in per move, so no column can ever need more than the moves of a round.
  const incoming = Array.from({ length: SIZE }, () => Array.from({ length: MOVES_PER_ROUND }, () => dealNumber(deps)));
  return { cells, incoming };
}

export interface Replayed {
  cells: number[];
  score: number;
  stuck: boolean;
}

/** Plays `moves` from the start of a round. Throws INVALID_MOVE at the first one that was not possible. */
export function replay(start: { cells: readonly number[]; incoming: readonly number[][] }, moves: readonly Move[]): Replayed {
  if (moves.length > MOVES_PER_ROUND) throw new SumazoError("INVALID_MOVE", "too many moves");
  const cells = start.cells.slice();
  const taken = new Array<number>(SIZE).fill(0);
  let score = 0;
  for (const [from, to] of moves) {
    if (from < 0 || from >= CELLS || to < 0 || to >= CELLS || !isAdjacent(from, to) || cells[from] !== cells[to]) {
      throw new SumazoError("INVALID_MOVE");
    }
    cells[to] *= 2;
    score += cells[to];
    // SZ-4: the first square empties, what was above it falls, and a new number enters that column from the top.
    const col = from % SIZE;
    for (let at = from; at >= SIZE; at -= SIZE) cells[at] = cells[at - SIZE];
    cells[col] = start.incoming[col][taken[col]++];
  }
  return { cells, score, stuck: !hasPair(cells) };
}
