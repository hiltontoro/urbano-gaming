import type { PokerRepository } from "./db/pokerRepository";
import type { PokerMemberHistory, PokerMemberIdentity } from "./types";
import { PokerAccountRequiredError, PokerProfileIncompleteError } from "./types";

/**
 * GET_POKER_HISTORY — the tables a signed-in member has played at a table with history, newest first, with where they finished.
 *
 * This is the member's OWN history only: the answer is built from the seats tied to the caller's account and says nothing about
 * anybody else but how many sat down. Who may read ANOTHER player's history (an organizer checking a player, for instance) is
 * not decided yet, so nothing here can be asked for by anyone but the member.
 *
 * The caller must be a signed-in member (resolveMember is the route's reading of the request): without one the answer is a
 * refusal, never an empty list, so a page can tell "sign in" from "nothing played yet".
 */

/** How many tables one answer lists; older ones are reported only as `truncated`. */
export const POKER_HISTORY_LIMIT = 50;

export async function getMemberHistory(
  repo: PokerRepository,
  resolveMember: () => Promise<PokerMemberIdentity>
): Promise<PokerMemberHistory> {
  const identity = await resolveMember();
  if (identity.status === "profile_incomplete") throw new PokerProfileIncompleteError();
  if (identity.status !== "member") throw new PokerAccountRequiredError();

  // One more than the limit is asked for, to know whether there is more.
  const rows = await repo.listMemberHistory(identity.gamingMemberId, POKER_HISTORY_LIMIT + 1);
  const truncated = rows.length > POKER_HISTORY_LIMIT;
  const shown = rows.slice(0, POKER_HISTORY_LIMIT);

  const tables = shown.map((row) => ({
    roomCode: row.roomCode,
    playedAt: row.joinedAt,
    status: row.closedAt === null ? ("playing" as const) : ("finished" as const),
    players: row.playersAtTable,
    finishPlace: row.finishPlace,
    finalStack: row.stack,
    startingStack: row.startingStack,
    smallBlind: row.smallBlind,
    bigBlind: row.bigBlind,
  }));

  // A place only counts once its table is over: while the table is open a place can still be a survivor's provisional one.
  const placedTables = tables.filter((t) => t.status === "finished" && t.finishPlace !== null);
  const places = placedTables.map((t) => t.finishPlace as number);
  return {
    tables,
    summary: {
      tablesPlayed: tables.length,
      placed: placedTables.length,
      wins: places.filter((place) => place === 1).length,
      bestPlace: places.length > 0 ? Math.min(...places) : null,
    },
    truncated,
  };
}
