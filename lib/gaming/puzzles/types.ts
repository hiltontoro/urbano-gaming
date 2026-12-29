/**
 * Saved progress of the level puzzles (URBANO Towers, URBANO Rutas, URBANO Sumazo for one player and URBANO Sudoku): which
 * levels a Gaming Member has solved, and their best Sumazo endless game.
 *
 * Towers and Rutas themselves stay open to guests; Sumazo and Sudoku need an account. This only keeps a signed-in member's
 * list. The browser never states a result: for Towers and Rutas it hands over the attemptId it played, and the server's own
 * attempt record must say COMPLETE; for Sumazo and Sudoku, played on the phone, it hands over the moves (Sudoku: the numbers
 * it put), and the server plays them again. A guest's browser keeps Towers and Rutas until a sign-in.
 *
 * Solving a level earns nothing: no points, XP or reward reads this.
 */
import type { SudokuEntry } from "../../sudoku/levels";
import type { Move } from "../../sumazo/types";

export const PUZZLE_GAMES = ["towers", "rutas", "sumazo", "sudoku"] as const;
export type PuzzleGame = (typeof PUZZLE_GAMES)[number];

export interface SolvedLevel {
  game: PuzzleGame;
  levelId: string;
  /** Fewest moves this member has solved it in; for Sudoku, the best of 1 (two stars), 2 (one star) and 3 (none). */
  bestMoves: number;
}

/** The best endless game of a member. */
export interface ScoreRecord {
  game: "sumazo";
  bestScore: number;
  /** The biggest number on the board in the games that were saved. */
  bestTile: number;
}

/** "I played this attempt to the end": checked against the game's own attempt record before anything is saved. */
export interface AttemptClaim {
  game: "towers" | "rutas";
  attemptId: string;
}
/** "These moves solve this Sumazo level": checked by playing them. */
export interface SumazoLevelClaim {
  game: "sumazo";
  levelId: string;
  path: Move[];
}
/** "These numbers, put in this order, solve this Sudoku level": checked by putting them. */
export interface SudokuLevelClaim {
  game: "sudoku";
  levelId: string;
  path: SudokuEntry[];
  /** What the phone's clock ran for this solve, for the star. */
  seconds?: number;
}
/** "This is an endless game I played": its score is worked out by playing the moves. */
export interface SumazoRunClaim {
  game: "sumazo";
  seed: number;
  path: Move[];
}
export type CompletionClaim = AttemptClaim | SumazoLevelClaim | SumazoRunClaim | SudokuLevelClaim;

/** The most claims one request may carry. A browser with more sends them in several. */
export const MAX_CLAIMS = 60;
/** No level allows more moves than this, and an endless game is counted up to this many. */
export const MAX_LEVEL_MOVES = 400;
export const MAX_RUN_MOVES = 20000;
