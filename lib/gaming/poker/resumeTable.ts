import type { RoomOwnerRepository } from "../roomOwners";
import type { PokerRepository } from "./db/pokerRepository";
import type { ResumePokerTableResult } from "./types";
import { PokerNoOpenTableError } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * RESUME_TABLE — the creator on another phone. authUserId is an account the
 * route has already verified; only the one recorded as having opened this
 * table gets its host token back, with the creator's own seat if they had
 * sat down. The answer carries tokens, so it is built field by field.
 */
export async function resumeTable(
  repos: { owners: Pick<RoomOwnerRepository, "owner">; poker: PokerRepository },
  authUserId: string,
  pokerTableId: string
): Promise<ResumePokerTableResult> {
  // Not an id at all would reach the database as an error rather than as "no such table".
  if (!UUID.test(pokerTableId)) {
    throw new PokerNoOpenTableError();
  }
  // Ownership first: nothing about somebody else's table is even read.
  if ((await repos.owners.owner({ kind: "POKER_TABLE", id: pokerTableId })) !== authUserId) {
    throw new PokerNoOpenTableError();
  }
  const table = await repos.poker.getTableById(pokerTableId);
  if (!table || table.closedAt !== null) {
    throw new PokerNoOpenTableError();
  }

  const seat = (await repos.poker.listSeatsForTable(pokerTableId)).find((s) => s.isHost);

  return {
    pokerTableId: table.pokerTableId,
    roomCode: table.roomCode,
    hostToken: table.hostToken,
    seat: seat
      ? {
          pokerSeatId: seat.pokerSeatId,
          pokerTableId: seat.pokerTableId,
          seatNumber: seat.seatNumber,
          displayName: seat.displayName,
          participantToken: seat.participantToken,
          stack: seat.stack,
        }
      : null,
  };
}
