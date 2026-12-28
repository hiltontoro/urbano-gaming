import type { PokerRepository } from "./db/pokerRepository";
import type { LeaveTableResult } from "./types";
import { PokerTableAccessDeniedError } from "./types";

/**
 * LEAVE_POKER_TABLE — a player takes their own seat away from a table that has not dealt its first hand.
 *
 * The seat is found by the seat's own token and never named in the request, so nobody can remove somebody else's seat, and the
 * creator's host token (which is not a seat) has nothing to leave. Everything that decides the answer — the table exists and is
 * open, no hand has been dealt, the token holds a seat — is checked by the repository in one step under the table's lock (the
 * one joining and dealing take), so a leave that races a deal is answered one way or the other, never both. Once the chair is
 * free the next player can take it; a member at a table with history may sit down again.
 */
export async function leaveTable(repo: PokerRepository, pokerTableId: string, bearerToken: string): Promise<LeaveTableResult> {
  if (typeof bearerToken !== "string" || bearerToken.trim() === "") throw new PokerTableAccessDeniedError();
  return repo.leaveSeat({ pokerTableId, participantToken: bearerToken });
}
