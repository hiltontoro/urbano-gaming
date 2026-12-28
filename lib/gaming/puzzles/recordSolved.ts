import { findSudokuLevel, solvedIn as sudokuSolvedIn } from "../../sudoku/levels";
import { findSumazoLevel, solvedIn } from "../../sumazo/levels";
import { replaySolo } from "../../sumazo/solo";
import { RUTAS_LEVELS } from "../rutas/scenarios";
import { TOWERS_LEVELS } from "../towers/scenarios";
import type { PuzzleProgressRepository } from "./db/puzzleProgressRepository";
import { MAX_RUN_MOVES, type CompletionClaim, type SumazoRunClaim } from "./types";

const LEVELS = {
  towers: new Set(TOWERS_LEVELS.map((level) => level.scenarioId)),
  rutas: new Set(RUTAS_LEVELS.map((level) => level.scenarioId)),
};

/** What is read from a game's attempt record. Both games' repositories already answer this. */
export interface AttemptReader {
  getAttempt(attemptId: string): Promise<{ scenarioId: string; outcome: string; moveCount: number } | null>;
}

/** The score and biggest number of an endless game, or null when its moves were not all possible. */
function runResult(claim: SumazoRunClaim): { score: number; tile: number } | null {
  try {
    const play = replaySolo(claim.seed, claim.path, { maxMoves: MAX_RUN_MOVES });
    return { score: play.score, tile: play.top };
  } catch {
    return null;
  }
}

/**
 * Saves what `claims` can prove for one member; anything that does not check out is skipped without saving. An attempt counts
 * when the game's own record says it was completed and its scenario is a level of the list; a Sumazo level when its moves,
 * played again, reach the goal within the limit; a Sudoku level when its numbers, put again, fill the board (its time, which
 * only decides the stars, is the phone's). A repeated claim changes nothing unless it was better. A storage failure throws, so the caller keeps its claims and
 * can send them again.
 */
export async function recordSolved(
  deps: { progress: PuzzleProgressRepository; attempts: Record<"towers" | "rutas", AttemptReader> },
  gamingMemberId: string,
  claims: CompletionClaim[]
): Promise<{ saved: number }> {
  let saved = 0;
  for (const claim of claims) {
    if (claim.game === "sudoku") {
      const level = findSudokuLevel(claim.levelId);
      const moves = level ? sudokuSolvedIn(level, claim.path, claim.seconds) : null;
      if (!level || moves === null) continue;
      await deps.progress.recordSolved({ gamingMemberId, game: "sudoku", levelId: level.scenarioId, bestMoves: moves });
      saved += 1;
      continue;
    }
    if (claim.game === "sumazo") {
      if ("levelId" in claim) {
        const level = findSumazoLevel(claim.levelId);
        const moves = level ? solvedIn(level, claim.path) : null;
        if (!level || moves === null) continue;
        await deps.progress.recordSolved({ gamingMemberId, game: "sumazo", levelId: level.scenarioId, bestMoves: moves });
      } else {
        const run = runResult(claim);
        if (!run || run.score <= 0) continue;
        await deps.progress.recordScore({ gamingMemberId, game: "sumazo", bestScore: run.score, bestTile: run.tile });
      }
      saved += 1;
      continue;
    }
    const attempt = await deps.attempts[claim.game].getAttempt(claim.attemptId);
    if (!attempt || attempt.outcome !== "COMPLETE" || !LEVELS[claim.game].has(attempt.scenarioId)) continue;
    await deps.progress.recordSolved({ gamingMemberId, game: claim.game, levelId: attempt.scenarioId, bestMoves: attempt.moveCount });
    saved += 1;
  }
  return { saved };
}
