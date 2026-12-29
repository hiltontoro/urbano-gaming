import type { NextGameOffer, VsSide } from "../types";

export interface NextGameRepository {
  /** Replaces whatever the room had proposed before; the new proposal waits for an answer. */
  put(offer: Omit<NextGameOffer, "status" | "createdAt">): Promise<void>;
  find(fromCode: string): Promise<NextGameOffer | null>;
  /**
   * Answers the proposal, only for the other player, only while it waits and only if it is still the one they saw
   * (`toCode`). False when any of that no longer holds. One write, so two answers cannot both count.
   */
  answer(input: { fromCode: string; answerer: VsSide; toCode: string; accept: boolean }): Promise<boolean>;
}
