import type { ScoreRecord, SolvedLevel } from "../types";

export interface PuzzleProgressRepository {
  listForMember(gamingMemberId: string): Promise<SolvedLevel[]>;

  /** Marks a level solved. Solving it again keeps the fewest moves; the call is safe to repeat. */
  recordSolved(input: SolvedLevel & { gamingMemberId: string }): Promise<void>;

  listRecords(gamingMemberId: string): Promise<ScoreRecord[]>;

  /** Keeps the best score and the biggest number, each on its own; the call is safe to repeat. */
  recordScore(input: ScoreRecord & { gamingMemberId: string }): Promise<void>;
}
