import { RUTAS_LEVELS } from "../rutas/scenarios";
import { TOWERS_LEVELS } from "../towers/scenarios";
import type { PuzzleProgressRepository } from "./db/puzzleProgressRepository";
import type { CompletionClaim, PuzzleGame } from "./types";

const LEVELS: Record<PuzzleGame, ReadonlySet<string>> = {
  towers: new Set(TOWERS_LEVELS.map((level) => level.scenarioId)),
  rutas: new Set(RUTAS_LEVELS.map((level) => level.scenarioId)),
};

/** What is read from a game's attempt record. Both games' repositories already answer this. */
export interface AttemptReader {
  getAttempt(attemptId: string): Promise<{ scenarioId: string; outcome: string; moveCount: number } | null>;
}

/**
 * Saves the levels behind `claims` for one member. A claim is saved only when the game's own record of that attempt says it was
 * completed and its scenario is a level of the list; anything else is skipped without saving. A repeated claim changes nothing
 * unless it was solved in fewer moves. A storage failure throws, so the caller keeps its claims and can send them again.
 */
export async function recordSolved(
  deps: { progress: PuzzleProgressRepository; attempts: Record<PuzzleGame, AttemptReader> },
  gamingMemberId: string,
  claims: CompletionClaim[]
): Promise<{ saved: number }> {
  let saved = 0;
  for (const claim of claims) {
    const attempt = await deps.attempts[claim.game].getAttempt(claim.attemptId);
    if (!attempt || attempt.outcome !== "COMPLETE" || !LEVELS[claim.game].has(attempt.scenarioId)) continue;
    await deps.progress.recordSolved({ gamingMemberId, game: claim.game, levelId: attempt.scenarioId, bestMoves: attempt.moveCount });
    saved += 1;
  }
  return { saved };
}
