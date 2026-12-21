import type { PokerRepository } from "./db/pokerRepository";
import type { PokerSeatRecord, SitBackInResult } from "./types";
import { PokerTableAccessDeniedError, PokerTableClosedError, PokerTableNotFoundError } from "./types";
import { isAwaySeat } from "./pokerRules";

/**
 * Who is at the table and who has gone: the count of turns in a row the server had to play for a seat (poker_seats.missed_turns).
 * At POKER_AWAY_AFTER_TIMEOUTS the seat is away (pokerRules.isAwaySeat): it is not dealt into the next hands, and its turns in a
 * hand under way are played at once, so one person who has left no longer costs the table POKER_TURN_MS on every hand.
 *
 * The two bookkeeping functions never throw. They run after the move they note has been made, and a table must keep moving even if
 * the count cannot be written (a database that does not have the column yet, a dropped connection): the worst case is that someone
 * who has left is waited for one more turn.
 */

/** The seat made a move of its own: it is here. Costs nothing when the count is already 0, which is nearly always. */
export async function noteSeatPlayed(repo: PokerRepository, seat: Pick<PokerSeatRecord, "pokerTableId" | "seatNumber" | "missedTurns">): Promise<void> {
  if (seat.missedTurns <= 0) return;
  try {
    await repo.clearMissedTurns({ pokerTableId: seat.pokerTableId, seatNumber: seat.seatNumber });
  } catch (err) {
    console.error("Could not clear a seat's missed turns:", err);
  }
}

/**
 * The server just played this seat's turn because its time ran out. Counted once however many phones asked: the write only happens
 * while the count is still the one this caller read. A seat that is away already is not counted further.
 */
export async function noteSeatTimedOut(repo: PokerRepository, seat: Pick<PokerSeatRecord, "pokerTableId" | "seatNumber" | "missedTurns">): Promise<void> {
  if (isAwaySeat(seat)) return;
  try {
    await repo.recordMissedTurn({ pokerTableId: seat.pokerTableId, seatNumber: seat.seatNumber, previous: seat.missedTurns });
  } catch (err) {
    console.error("Could not count a missed turn:", err);
  }
}

/**
 * SIT_BACK_IN — "I'm back". The seat's own token (the person who has gone is the only one who can say they are back) sets the count
 * to 0. They are dealt into the next hand; one already under way is not rewound. Safe to repeat: a seat that was not away is told so.
 */
export async function sitBackIn(repo: PokerRepository, pokerTableId: string, bearerToken: string): Promise<SitBackInResult> {
  const table = await repo.getTableById(pokerTableId);
  if (!table) throw new PokerTableNotFoundError();

  const seat = (await repo.listSeatsForTable(pokerTableId)).find((s) => s.participantToken === bearerToken);
  if (!seat) throw new PokerTableAccessDeniedError();
  if (table.closedAt !== null) throw new PokerTableClosedError();

  const wasAway = isAwaySeat(seat);
  if (seat.missedTurns > 0) await repo.clearMissedTurns({ pokerTableId, seatNumber: seat.seatNumber });
  return { seatNumber: seat.seatNumber, wasAway };
}
