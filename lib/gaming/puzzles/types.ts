/**
 * Saved progress of the level puzzles (URBANO Towers and URBANO Rutas): which levels a Gaming Member has solved.
 *
 * The games themselves stay open to guests (see their attempt routes). This only keeps a signed-in member's list. A level
 * counts as solved when the server's own attempt record says COMPLETE: the browser hands over the attemptId it played, never
 * a result of its own. A guest's browser keeps those attemptIds and hands them over after signing in.
 *
 * Solving a level earns nothing: no points, XP or reward reads this.
 */

export const PUZZLE_GAMES = ["towers", "rutas"] as const;
export type PuzzleGame = (typeof PUZZLE_GAMES)[number];

export interface SolvedLevel {
  game: PuzzleGame;
  levelId: string;
  /** Fewest moves this member has solved it in. */
  bestMoves: number;
}

/** "I played this attempt to the end": checked against the game's own attempt record before anything is saved. */
export interface CompletionClaim {
  game: PuzzleGame;
  attemptId: string;
}

/** The most claims one request may carry. A browser with more sends them in several. */
export const MAX_CLAIMS = 60;
