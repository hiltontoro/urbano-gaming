import type { PokerRepository } from "./db/pokerRepository";
import type { TimeOutTurnResult } from "./types";
import {
  HandNotAcceptingActionsError,
  NotYourTurnError,
  PokerTableNotFoundError,
  SeatNotEligibleToActError,
  SeatNotInHandError,
} from "./types";
import { applyPlayerAction } from "./applyPlayerAction";
import { computeLegalActions, isAwaySeat, turnRemainingMs } from "./pokerRules";
import { noteSeatTimedOut } from "./seatPresence";

/**
 * TIME_OUT_TURN command handler. A player who has stopped playing (closed the page, lost the signal, walked away) would hold the
 * whole table for ever: nobody else can act for them. Once the clock in pokerRules.turnRemainingMs has run out, this acts for them
 * through the one authoritative path every action takes (applyPlayerAction): CHECK when that costs nothing, otherwise FOLD. It never
 * puts chips in.
 *
 * Nothing wakes the server by itself, so the phones at the table ask (the route lets any seat, or the host, ask). The server decides:
 * a request that arrives early changes nothing and says how long is left. Many phones asking at once is the normal case, and safe:
 * the action's idempotency key names the hand and how many actions it already has, so the same turn is acted for once, and a request
 * that loses to the player's own move (or to another phone's request) finds it is no longer that seat's turn and does nothing.
 *
 * Each turn played this way is counted against the seat (seatPresence.noteSeatTimedOut). After POKER_AWAY_AFTER_TIMEOUTS in a row the
 * seat is away: its time is up the moment its turn comes (turnRemainingMs, actorAway), so the table is not made to wait for it again.
 */
export async function timeOutTurn(
  repo: PokerRepository,
  pokerTableId: string,
  options: { pokerHandId?: string; now?: number } = {}
): Promise<TimeOutTurnResult> {
  const now = options.now ?? Date.now();

  const table = await repo.getTableById(pokerTableId);
  if (!table) throw new PokerTableNotFoundError();
  if (table.closedAt !== null) return { applied: false, reason: "TABLE_CLOSED", remainingMs: null };

  const hand = await repo.getMostRecentHandForTable(pokerTableId);
  const actor = hand ? hand.currentActorSeatNumber : null;
  // A phone that asks about the hand before this one (it has not refreshed yet) is told there is nothing to do.
  if (!hand || actor === null || (options.pokerHandId !== undefined && options.pokerHandId !== hand.pokerHandId)) {
    return { applied: false, reason: "NO_TURN", remainingMs: null };
  }

  const seat = (await repo.listSeatsForTable(pokerTableId)).find((s) => s.seatNumber === actor);
  const actions = await repo.listActionsForHand(hand.pokerHandId);
  const remainingMs = turnRemainingMs(hand, actions, now, seat !== undefined && isAwaySeat(seat));
  if (remainingMs === null) return { applied: false, reason: "NO_TURN", remainingMs: null };
  if (remainingMs > 0) return { applied: false, reason: "NOT_EXPIRED", remainingMs };

  const handPlayer = await repo.getHandPlayer(hand.pokerHandId, actor);
  if (!handPlayer || !seat) return { applied: false, reason: "NO_TURN", remainingMs: null };

  const legal = computeLegalActions({
    currentBet: hand.currentBet,
    minRaiseAmount: hand.minRaiseAmount,
    committedThisStreet: handPlayer.committedThisStreet,
    remainingStack: seat.stack - handPlayer.committedThisHand,
    lastRaiseWasFull: hand.lastRaiseWasFull,
    actedThisStreet: handPlayer.actedThisStreet,
    configuredBigBlind: table.bigBlind,
  });
  const actionType = legal.canCheck ? "CHECK" : "FOLD";

  try {
    const result = await applyPlayerAction(repo, {
      pokerHandId: hand.pokerHandId,
      seatNumber: actor,
      actionType,
      amount: null,
      idempotencyKey: `timeout:${hand.pokerHandId}:${actions.length}`,
    });
    if (result.alreadyApplied) return { applied: false, reason: "ALREADY_MOVED", remainingMs: null };
    await noteSeatTimedOut(repo, seat);
    return { applied: true, seatNumber: actor, actionType };
  } catch (err) {
    // The player (or another phone) got there first: the turn has moved on, so there is nothing to act for.
    if (
      err instanceof NotYourTurnError ||
      err instanceof HandNotAcceptingActionsError ||
      err instanceof SeatNotInHandError ||
      err instanceof SeatNotEligibleToActError
    ) {
      return { applied: false, reason: "ALREADY_MOVED", remainingMs: null };
    }
    throw err;
  }
}
