import type { PokerRepository } from "./db/pokerRepository";
import type { PokerSeatRecord, PokerTableRecord } from "./types";

/**
 * WHO FINISHED WHERE, at a table with history. Place 1 is the winner; the first player out holds the highest number (the number of
 * players who sat down). Only a table with history keeps this: an ordinary table never looks.
 *
 * Chips move into a seat's stack only when a hand ends (a fold-out in apply_player_action_atomically, a showdown in
 * settleShowdown), and a seat whose stack is 0 is never dealt in again. So "stack 0, no place yet" is exactly "went out in the hand
 * that has just ended". The place is the number of players still holding chips, plus one: with five left, the player who goes out is
 * sixth.
 *
 * Players who go out in the SAME hand are told apart by the chips they started it with, those with more finishing higher (they
 * lasted against a bigger stack); a tie goes to the lower seat number. That last step is a plain, documented rule, not a ruling on
 * who "really" lost first: a recorded draw is an open decision (see the tournament plan).
 *
 * The record is written ONCE per player and never changed (repo.recordStandings keeps the first write), so running this again, or
 * from two requests at once, is harmless, and a failed attempt is made up for by the next one: it runs when a hand ends, before
 * the next hand is dealt, and when the table is closed.
 *
 * The table's winner is recorded as soon as one player holds every chip. That is safe because a table with history takes no new
 * player once its first hand is dealt (joinTable), so nobody can arrive and play on after the winner is written. A table closed
 * with several players still in ranks them by their stacks, the same way.
 */

export interface PlacedSeat {
  seatNumber: number;
  finishPlace: number;
  bustedHandOrdinal: number | null;
}

/** What each seat put into the most recent hand, and that hand's own number. */
export interface LastHandCommitments {
  handOrdinal: number;
  committedBySeat: Map<number, number>;
}

/** Larger first; equal stacks go to the lower seat number. */
function byStackThenSeat(startOf: (seat: PokerSeatRecord) => number) {
  return (a: PokerSeatRecord, b: PokerSeatRecord) => startOf(b) - startOf(a) || a.seatNumber - b.seatNumber;
}

export function computeStandings(input: {
  seats: PokerSeatRecord[];
  lastHand: LastHandCommitments | null;
  /** The table is over (closed) AFTER a game was played: every player still holding chips is placed too, by stack. */
  tableOver: boolean;
}): PlacedSeat[] {
  const { seats, lastHand } = input;
  const holdingChips = seats.filter((s) => s.stack > 0);
  const placed: PlacedSeat[] = [];

  // Players who went out in the hand that has just ended: the chips they started it with are what they put in (they lost them all).
  const out = seats.filter((s) => s.finishPlace === null && s.stack <= 0);
  const started = (seat: PokerSeatRecord) => (lastHand ? lastHand.committedBySeat.get(seat.seatNumber) ?? 0 : 0);
  out.sort(byStackThenSeat(started));
  out.forEach((seat, index) => {
    placed.push({
      seatNumber: seat.seatNumber,
      finishPlace: holdingChips.length + 1 + index,
      bustedHandOrdinal: lastHand && lastHand.committedBySeat.has(seat.seatNumber) ? lastHand.handOrdinal : null,
    });
  });

  // Those still holding chips: the sole survivor of a game that was played is its winner; a table that is over ranks them by stack.
  const stillIn = holdingChips.filter((s) => s.finishPlace === null);
  const gameWon = holdingChips.length === 1 && seats.length >= 2;
  if (input.tableOver || gameWon) {
    stillIn.sort(byStackThenSeat((s) => s.stack));
    stillIn.forEach((seat, index) => {
      placed.push({ seatNumber: seat.seatNumber, finishPlace: 1 + index, bustedHandOrdinal: null });
    });
  }
  return placed;
}

/**
 * Reads the table and writes whatever places are now settled. Does nothing at an ordinary table. `table` may be passed when the caller
 * has just read it.
 */
export async function recordStandings(
  repo: PokerRepository,
  pokerTableId: string,
  options: { table?: PokerTableRecord; tableOver?: boolean } = {}
): Promise<void> {
  const table = options.table ?? (await repo.getTableById(pokerTableId));
  if (!table || !table.recordsHistory) return;

  const seats = await repo.listSeatsForTable(pokerTableId);
  if (seats.length === 0 || seats.every((s) => s.finishPlace !== null)) return;

  const hand = await repo.getMostRecentHandForTable(pokerTableId);
  let lastHand: LastHandCommitments | null = null;
  if (hand) {
    const players = await repo.getHandPlayers(hand.pokerHandId);
    lastHand = { handOrdinal: hand.handOrdinal, committedBySeat: new Map(players.map((p) => [p.seatNumber, p.committedThisHand])) };
  }

  // Was a hand ever played to its end? The most recent hand is still open only while it is the table's first one; any later hand was
  // dealt after the one before it had ended. Closing in the middle of the first hand leaves every stack as it started: no result.
  const played = hand !== null && (hand.completedAt !== null || hand.handOrdinal > 1);
  const standings = computeStandings({
    seats,
    lastHand,
    // A table closed before any hand was played ranks nobody: the stacks are all still the starting one, so "places" would only be the
    // seat order dressed up as a result (and a winner who never won anything).
    tableOver: (options.tableOver === true || table.closedAt !== null) && played,
  });
  if (standings.length > 0) await repo.recordStandings({ pokerTableId, standings });
}

/**
 * The record is bookkeeping about a game that has already been played: it must never fail the move, the deal or the close that
 * triggered it. A failure is logged and the next trigger (the next hand, or closing the table) writes what is missing.
 */
export async function recordStandingsBestEffort(
  repo: PokerRepository,
  pokerTableId: string,
  options: { table?: PokerTableRecord; tableOver?: boolean } = {}
): Promise<void> {
  try {
    await recordStandings(repo, pokerTableId, options);
  } catch (err) {
    console.error("POKER_STANDINGS not recorded this time (the next hand, or closing the table, records it):", err);
  }
}

/** For the places that know a hand and not its table (a player's action): the hand's table, then the same as above. */
export async function recordStandingsAfterHand(repo: PokerRepository, pokerHandId: string): Promise<void> {
  try {
    const hand = await repo.getHandById(pokerHandId);
    if (hand) await recordStandings(repo, hand.pokerTableId);
  } catch (err) {
    console.error("POKER_STANDINGS not recorded this time (the next hand, or closing the table, records it):", err);
  }
}
