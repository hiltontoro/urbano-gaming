import { createHmac } from "crypto";
import type { PokerRepository } from "./db/pokerRepository";
import type { PokerHandRecord, StartPokerHandResult } from "./types";
import { PokerTableNotFoundError, NotEnoughSeatedPlayersError, PokerDealerSeatError, PokerPlayersAwayError } from "./types";
import { buildStandardDeck, shuffleDeck } from "./deck";
import { recordStandingsBestEffort } from "./standings";
import {
  computeDealerSeatNumber,
  computeDealingOrder,
  computeBlindSeats,
  computePreFlopFirstActor,
  isAwaySeat,
} from "./pokerRules";

/**
 * START_HAND command handler — supersedes Phase 1's dealHand.ts for
 * real gameplay (dealHand.ts itself is untouched, still exercised by
 * the Poker Foundation's own tests). Computes dealer rotation, dealing
 * order, and blind seats in the domain layer from currently-seated
 * players (stack > 0 only — a broke seat cannot play the next Hand,
 * per the chosen v1 rule — and not away: a player whose time ran out
 * several turns in a row sits out, posts no blinds and is dealt no cards
 * until they tap "I'm back") and the table's own most recent Hand,
 * mirroring exactly how Phase 1's dealHand.ts computed its own dealing
 * order before handing it to an atomic function. The shuffle happens
 * here (crypto.randomInt — see deck.ts), never client-supplied.
 *
 * dealerSeatNumber picks who deals the table's FIRST hand and must be a
 * seated player with chips; on any later hand it is ignored and the
 * button rotates from the previous dealer. previousHand is the most recent
 * hand as the caller already read it (requestHand judged that one).
 */
export async function startHand(
  repo: PokerRepository,
  pokerTableId: string,
  options: { dealerSeatNumber?: number; previousHand?: PokerHandRecord | null } = {}
): Promise<StartPokerHandResult> {
  const table = await repo.getTableById(pokerTableId);
  if (!table) {
    throw new PokerTableNotFoundError();
  }

  // Before the next hand is dealt (so a failed attempt after the last one is made up for): who has gone out, and where they finished.
  await recordStandingsBestEffort(repo, pokerTableId, { table });

  const seats = await repo.listSeatsForTable(pokerTableId);
  const withChips = seats.filter((s) => s.stack > 0);
  const eligibleSeatNumbers = withChips.filter((s) => !isAwaySeat(s)).map((s) => s.seatNumber);
  if (eligibleSeatNumbers.length < 2) {
    // Told apart so the table can say who it is waiting for: players who have gone, not a table that is short of people.
    throw withChips.length >= 2 ? new PokerPlayersAwayError() : new NotEnoughSeatedPlayersError();
  }

  const mostRecentHand =
    options.previousHand !== undefined ? options.previousHand : await repo.getMostRecentHandForTable(pokerTableId);
  const previousDealer = mostRecentHand ? mostRecentHand.dealerSeatNumber : null;

  const chosenDealer = mostRecentHand ? undefined : options.dealerSeatNumber;
  if (chosenDealer !== undefined && !eligibleSeatNumbers.includes(chosenDealer)) {
    throw new PokerDealerSeatError();
  }

  const dealerSeatNumber = chosenDealer ?? computeDealerSeatNumber(eligibleSeatNumbers, previousDealer);
  const dealingOrder = computeDealingOrder(eligibleSeatNumbers, dealerSeatNumber);
  const { smallBlindSeat, bigBlindSeat } = computeBlindSeats(dealingOrder, dealerSeatNumber);
  const preFlopFirstActorSeatNumber = computePreFlopFirstActor(dealingOrder, smallBlindSeat, bigBlindSeat);

  const deckOrder = shuffleDeck(buildStandardDeck());

  const { hand, alreadyStarted } = await repo.startHand({
    pokerHandId: handIdAfter(table.hostToken, mostRecentHand?.pokerHandId ?? null),
    pokerTableId,
    dealerSeatNumber,
    dealtSeatNumbers: dealingOrder,
    smallBlindSeatNumber: smallBlindSeat,
    bigBlindSeatNumber: bigBlindSeat,
    preFlopFirstActorSeatNumber,
    deckOrder,
  });

  return {
    pokerHandId: hand.pokerHandId,
    pokerTableId: hand.pokerTableId,
    handOrdinal: hand.handOrdinal,
    dealerSeatNumber: hand.dealerSeatNumber,
    dealtSeatNumbers: hand.dealtSeatNumbers,
    smallBlindSeatNumber: hand.smallBlindSeatNumber,
    bigBlindSeatNumber: hand.bigBlindSeatNumber,
    currentActorSeatNumber: hand.currentActorSeatNumber,
    street: hand.street,
    alreadyStarted,
  };
}

/**
 * The id of the hand that follows previousHandId (null: the table's first). It is derived, not random: two requests that
 * set out to deal the same next hand ask for the same row, so the one that arrives late can never add a hand of its own,
 * not even when the other's hand has already ended. Keyed with the table's own secret, so no player can work it out.
 */
function handIdAfter(tableSecret: string, previousHandId: string | null): string {
  const hex = createHmac("sha256", tableSecret).update(`poker-hand:${previousHandId ?? "first"}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
