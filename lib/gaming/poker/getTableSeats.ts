import type { PokerRepository } from "./db/pokerRepository";
import type { PokerSeatsView } from "./types";
import { PokerTableNotFoundError } from "./types";
import { isPokerSeatNumber, seatCapacity } from "./pokerRules";

/**
 * GET_TABLE_SEATS — the chairs of an open table, for someone who has the
 * room code and has not sat down yet. There is no token to check, so the
 * answer is built field by field: a seat row carries participantToken and
 * stack, and must never be spread into the response.
 */
export async function getTableSeats(repo: PokerRepository, roomCode: string): Promise<PokerSeatsView> {
  const table = await repo.getActiveTableByRoomCode(roomCode.trim().toUpperCase());
  if (!table) {
    throw new PokerTableNotFoundError();
  }

  const seats = await repo.listSeatsForTable(table.pokerTableId);
  // Keys only a table with history has: an ordinary table's answer keeps exactly the shape it always had.
  const started = table.recordsHistory ? (await repo.getMostRecentHandForTable(table.pokerTableId)) !== null : false;

  return {
    maxSeats: seatCapacity(table.maxSeats),
    // A seat number outside the six chairs cannot exist; it is left out rather than drawn without a chair.
    seats: seats
      .filter((s) => isPokerSeatNumber(s.seatNumber))
      .map((s) => ({ seatNumber: s.seatNumber, displayName: s.displayName })),
    ...(table.recordsHistory ? { recordsHistory: true as const } : {}),
    ...(started ? { started: true as const } : {}),
    ...(table.tournament ? { tournament: true as const } : {}),
  };
}
