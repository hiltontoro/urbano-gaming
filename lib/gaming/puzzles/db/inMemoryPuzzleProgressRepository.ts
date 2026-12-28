import type { SolvedLevel } from "../types";
import type { PuzzleProgressRepository } from "./puzzleProgressRepository";

export class InMemoryPuzzleProgressRepository implements PuzzleProgressRepository {
  private rows = new Map<string, SolvedLevel & { gamingMemberId: string }>();

  async listForMember(gamingMemberId: string): Promise<SolvedLevel[]> {
    return Array.from(this.rows.values())
      .filter((row) => row.gamingMemberId === gamingMemberId)
      .map(({ game, levelId, bestMoves }) => ({ game, levelId, bestMoves }));
  }

  async recordSolved(input: SolvedLevel & { gamingMemberId: string }): Promise<void> {
    const key = `${input.gamingMemberId}/${input.game}/${input.levelId}`;
    const known = this.rows.get(key);
    this.rows.set(key, { ...input, bestMoves: known ? Math.min(known.bestMoves, input.bestMoves) : input.bestMoves });
  }
}
