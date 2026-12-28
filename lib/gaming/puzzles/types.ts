/**
 * Saved progress of the level puzzles (URBANO Towers, URBANO Rutas and URBANO Sumazo for one player): which levels a Gaming
 * Member has solved, and their best Sumazo endless game.
 *
 * The games themselves stay open to guests. This only keeps a signed-in member's list. The browser never states a result:
 * for Towers and Rutas it hands over the attemptId it played, and the server's own attempt record must say COMPLETE; for
 * Sumazo, which is played on the phone, it hands over the moves, and the server plays them again. A guest's browser keeps
 * those until a sign-in.
 *
 * Solving a level earns nothing: no points, XP or reward reads this.
 */
import type { Move } from "../../sumazo/types";

export const PUZZLE_GAMES = ["towers", "rutas", "sumazo"] as const;
export type PuzzleGame = (typeof PUZZLE_GAMES)[number];

export interface SolvedLevel {
  game: PuzzleGame;
  levelId: string;
  /** Fewest moves this member has solved it in. */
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
/** "This is an endless game I played": its score is worked out by playing the moves. */
export interface SumazoRunClaim {
  game: "sumazo";
  seed: number;
  path: Move[];
}
export type CompletionClaim = AttemptClaim | SumazoLevelClaim | SumazoRunClaim;

/** The most claims one request may carry. A browser with more sends them in several. */
export const MAX_CLAIMS = 60;
/** No level allows more moves than this, and an endless game is counted up to this many. */
export const MAX_LEVEL_MOVES = 400;
export const MAX_RUN_MOVES = 20000;
