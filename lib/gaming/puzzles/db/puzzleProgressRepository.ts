import type { SolvedLevel } from "../types";

export interface PuzzleProgressRepository {
  listForMember(gamingMemberId: string): Promise<SolvedLevel[]>;

  /** Marks a level solved. Solving it again keeps the fewest moves; the call is safe to repeat. */
  recordSolved(input: SolvedLevel & { gamingMemberId: string }): Promise<void>;
}
