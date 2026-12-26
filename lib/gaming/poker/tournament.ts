import type { PokerRepository } from "./db/pokerRepository";
import type { PokerTableRecord } from "./types";
import { blindLevelIndexAt, blindsAtLevelIndex } from "./tournamentRules";
import { closeTable } from "./closeTable";
import { recordStandingsBestEffort } from "./standings";

/**
 * A TOURNAMENT table: an ordinary Poker table (and always a table with history) with three differences.
 *
 *   1. The blinds rise on a clock. The clock starts when the first hand is dealt and each level lasts `levelMinutes`. A hand is
 *      played at the blinds of the clock level that was in force when it was dealt, and never changes while it is being played:
 *      the table's own blinds are raised only between hands (prepareTournamentHand), and never lowered.
 *   2. Nobody sits out. A player who has stopped playing is still dealt in, posts the blinds and has the server act for them
 *      (check, else fold) the moment their turn comes, exactly as a table of casual players is never made to wait for them. At an
 *      ordinary table such a player is skipped and pays nothing (v1.2): at a tournament that would let a table never finish.
 *   3. The table ends by itself, at the end of a hand: when `advanceCount` players (or fewer) still hold chips, or when the time
 *      limit, if there is one, has run out. The places are then written like any table with history that is over: the players who
 *      went out by the hand in which they did, the ones still in by their stacks.
 *
 * Everything else (dealing, betting, the turn clock, the record of who finished where, no new player after the first hand) is the
 * table with history already in use. This module is the only place that knows the rules above.
 */

/**
 * Called by startHand once a hand is certain to be dealt (the players and the dealer have been checked). The first hand starts the
 * clock; every later hand is dealt at the blinds of the level the clock is at, which the table's own blinds are raised to. Raising
 * is guarded in the repository ("only if still lower"), so two requests dealing the same hand at once, or a late duplicate of an
 * earlier request, can never lower the blinds or move them while a hand is in play. A hand that is still open is never touched: the
 * repository refuses to deal over it anyway.
 */
export async function prepareTournamentHand(
  repo: PokerRepository,
  table: PokerTableRecord,
  previousHandCompleted: boolean,
  now: number
): Promise<void> {
  const config = table.tournament;
  if (!config) return;

  if (table.tournamentStartedAt === null) {
    await repo.markTournamentStarted(table.pokerTableId, new Date(now).toISOString());
    return; // the first hand is dealt at the first step of the ladder, which is what the table was created with
  }
  if (!previousHandCompleted) return;

  const target = blindsAtLevelIndex(config, blindLevelIndexAt(config, table.tournamentStartedAt, now));
  if (target.bigBlind > table.bigBlind) {
    await repo.raiseBlinds({ pokerTableId: table.pokerTableId, smallBlind: target.smallBlind, bigBlind: target.bigBlind });
  }
}

/**
 * Closes a tournament table that is over, between hands: enough players are out, or the time limit has run out. Does nothing at any
 * other table, while a hand is open, or before any hand was played. Safe to run any number of times and from any number of
 * requests: closing is idempotent. Returns true when the table is (now) closed by this rule.
 *
 * "Enough players are out" needs someone to have gone out: a table that never had more players than the advance count is not over
 * after its first hand.
 */
export async function endTournamentTableIfOver(
  repo: PokerRepository,
  table: PokerTableRecord,
  now: number = Date.now()
): Promise<boolean> {
  const config = table.tournament;
  if (!config) return false;
  if (table.closedAt !== null) return true;

  const hand = await repo.getMostRecentHandForTable(table.pokerTableId);
  if (!hand || hand.completedAt === null) return false;

  const seats = await repo.listSeatsForTable(table.pokerTableId);
  const holdingChips = seats.filter((s) => s.stack > 0).length;
  const someoneOut = seats.some((s) => s.stack <= 0);
  const timeUp =
    config.timeLimitMinutes !== null &&
    table.tournamentStartedAt !== null &&
    now >= Date.parse(table.tournamentStartedAt) + config.timeLimitMinutes * 60_000;

  const enoughOut = someoneOut && holdingChips <= config.advanceCount;
  if (!enoughOut && !timeUp) return false;

  await closeTable(repo, table.pokerTableId);
  return true;
}

/**
 * Everything that follows a hand that has just ended, for the callers that know a hand and not its table (a player's action, the
 * turn clock): who went out, and, at a tournament table, whether the table is over now. Bookkeeping about a game already played:
 * it never fails the move that triggered it. A table that should have closed and did not (a failed attempt) is closed by the next
 * hand request (startHand checks again) or by the host.
 */
export async function afterHandEnded(repo: PokerRepository, pokerHandId: string): Promise<void> {
  try {
    const hand = await repo.getHandById(pokerHandId);
    if (!hand) return;
    const table = await repo.getTableById(hand.pokerTableId);
    if (!table) return;
    await recordStandingsBestEffort(repo, hand.pokerTableId, { table });
    if (table.tournament) await endTournamentTableIfOver(repo, table);
  } catch (err) {
    console.error("POKER_TOURNAMENT end of hand not fully handled this time (the next hand request checks again):", err);
  }
}
