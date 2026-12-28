import type { ScoreRecord, SolvedLevel } from "../types";
import type { PuzzleProgressRepository } from "./puzzleProgressRepository";

export class InMemoryPuzzleProgressRepository implements PuzzleProgressRepository {
  private rows = new Map<string, SolvedLevel & { gamingMemberId: string }>();
  private records = new Map<string, ScoreRecord & { gamingMemberId: string }>();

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

  async listRecords(gamingMemberId: string): Promise<ScoreRecord[]> {
    return Array.from(this.records.values())
      .filter((row) => row.gamingMemberId === gamingMemberId)
      .map(({ game, bestScore, bestTile }) => ({ game, bestScore, bestTile }));
  }

  async recordScore(input: ScoreRecord & { gamingMemberId: string }): Promise<void> {
    const key = `${input.gamingMemberId}/${input.game}`;
    const known = this.records.get(key);
    this.records.set(key, {
      ...input,
      bestScore: Math.max(known?.bestScore ?? 0, input.bestScore),
      bestTile: Math.max(known?.bestTile ?? 0, input.bestTile),
    });
  }
}
