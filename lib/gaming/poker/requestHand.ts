import type { PokerRepository } from "./db/pokerRepository";
import type { StartPokerHandResult } from "./types";
import {
  PokerTableNotFoundError,
  PokerTableAccessDeniedError,
  PokerTableClosedError,
  PokerHostDealsNextHandError,
} from "./types";
import { continueWaitMs } from "./pokerRules";
import { startHand } from "./startHand";

/**
 * REQUEST_HAND — who may deal, and when.
 *
 * The host token deals whenever the engine allows, and alone may say who
 * deals the first hand. A seated player's token only keeps the game going:
 * the last hand is over and the host has let 30 seconds pass. It never
 * deals the first hand.
 *
 * The most recent hand is read once and handed to startHand, so the rule
 * judged here and the hand that gets dealt follow the same previous hand:
 * several people pressing at once get one hand between them.
 */
export async function requestHand(
  repo: PokerRepository,
  pokerTableId: string,
  bearerToken: string,
  options: { dealerSeatNumber?: unknown; now?: number } = {}
): Promise<StartPokerHandResult> {
  const table = await repo.getTableById(pokerTableId);
  if (!table) {
    throw new PokerTableNotFoundError();
  }

  const isHost = bearerToken === table.hostToken;
  if (!isHost && !(await repo.listSeatsForTable(pokerTableId)).some((s) => s.participantToken === bearerToken)) {
    throw new PokerTableAccessDeniedError();
  }
  if (table.closedAt !== null) {
    throw new PokerTableClosedError();
  }

  const previousHand = await repo.getMostRecentHandForTable(pokerTableId);
  if (!isHost && continueWaitMs(previousHand, options.now ?? Date.now()) !== 0) {
    throw new PokerHostDealsNextHandError();
  }

  // As the request sent it: anything that is not a number names no chair, and startHand refuses it on a first hand.
  const asked = isHost ? options.dealerSeatNumber : undefined;
  const dealerSeatNumber =
    asked === undefined || asked === null ? undefined : typeof asked === "number" ? asked : Number.NaN;

  return startHand(repo, pokerTableId, { previousHand, dealerSeatNumber, now: options.now });
}
