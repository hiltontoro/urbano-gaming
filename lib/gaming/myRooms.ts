/** LIST_MY_ROOMS and CLOSE_MY_ROOM: only the account that opened a room sees it or closes it here. No host token ever leaves the server. */
import { completeSession } from "@/lib/session/completeSession";
import type { SessionRepository } from "@/lib/session/db/sessionRepository";
import { SessionAlreadyCompleteError } from "@/lib/session/types";
import { closeTable } from "@/lib/gaming/poker/closeTable";
import type { PokerRepository } from "@/lib/gaming/poker/db/pokerRepository";
import { PokerTableHasActiveHandError } from "@/lib/gaming/poker/types";
import { listedExperience, type RoomOwnerRepository, type RoomRef } from "./roomOwners";

export type CloseOutcome = "CLOSED" | "NOT_FOUND" | "HAND_IN_PROGRESS";

export async function closeMyRoom(
  repos: { owners: RoomOwnerRepository; sessions: SessionRepository; poker: PokerRepository },
  authUserId: string,
  room: RoomRef
): Promise<CloseOutcome> {
  // A room of someone else and a room that does not exist answer the same.
  if ((await repos.owners.owner(room)) !== authUserId) return "NOT_FOUND";
  if (room.kind === "POKER_TABLE") {
    try {
      await closeTable(repos.poker, room.id);
      return "CLOSED";
    } catch (err) {
      if (err instanceof PokerTableHasActiveHandError) return "HAND_IN_PROGRESS";
      throw err;
    }
  }
  const session = await repos.sessions.getSessionById(room.id);
  if (!session || !listedExperience(session.declaredCapabilities)) return "NOT_FOUND";
  try {
    await completeSession(repos.sessions, session.sessionId, session.hostToken);
  } catch (err) {
    if (!(err instanceof SessionAlreadyCompleteError)) throw err;
  }
  return "CLOSED";
}
