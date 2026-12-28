import type {
  PokerTableRecord,
  PokerSeatRecord,
  PokerHandRecord,
  PokerHandPlayerRecord,
  PokerHandActionRecord,
  PokerHandResultRecord,
  PokerActionType,
  PokerStreet,
  PokerMemberHistoryRow,
} from "../types";

/**
 * Poker Foundation persistence boundary — its own interface, parallel
 * to lib/session/db/sessionRepository.ts and
 * lib/gaming/predictions/db/predictionsRepository.ts, never merged
 * with either.
 */
export interface PokerRepository {
  createTable(record: PokerTableRecord): Promise<void>;
  getTableById(pokerTableId: string): Promise<PokerTableRecord | null>;
  getActiveTableByRoomCode(roomCode: string): Promise<PokerTableRecord | null>;

  /**
   * Atomic seat assignment: validates the table is open and not full,
   * gives the requested chair (or, when none is requested, the lowest
   * free one of 0 to 5) and enforces per-table normalized-display-name
   * uniqueness, all under a lock on the table row.
   * No idempotent-return path — mirrors joinSession's own documented
   * behavior exactly: a genuine retry with the same display name is
   * rejected as PokerDisplayNameTakenError, not silently deduplicated.
   *
   * isHost asks for the chair to be marked as the creator's; a table that
   * already has such a chair seats the player unmarked. The returned
   * record does not say which it was: listSeatsForTable does.
   *
   * gamingMemberId is the signed-in member sitting down. A table with history requires it (PokerAccountRequiredError without
   * it) and keeps the seat against it, one seat per member per table: a member who already holds a seat there is answered
   * with THAT seat, token included, and nothing is added. Without it the join is as it always was (an ordinary table).
   */
  joinTable(input: {
    pokerTableId: string;
    displayName: string;
    normalizedDisplayName: string;
    participantToken: string;
    seatNumber?: number;
    isHost?: boolean;
    gamingMemberId?: string;
  }): Promise<Omit<PokerSeatRecord, "isHost" | "gamingMemberId">>;

  listSeatsForTable(pokerTableId: string): Promise<PokerSeatRecord[]>;

  /**
   * Atomic: takes the seat this token holds out of the table, so its chair is free for the next player (and, at a table with
   * history, the member may sit again). The seat is found BY the token, never named, so nobody can remove another's seat. Under the
   * same lock as joinTable and dealHand, and only until the table has a first hand: PokerTableNotFoundError, PokerTableClosedError,
   * PokerSeatLockedError (a hand exists), PokerTableAccessDeniedError (the token holds no seat here).
   */
  leaveSeat(input: { pokerTableId: string; participantToken: string }): Promise<{ seatNumber: number }>;

  /**
   * Writes where players finished at a table with history. A seat that already has its place keeps it: the first write wins, so
   * the same result may be sent again (and by two requests at once) without changing anything.
   */
  recordStandings(input: {
    pokerTableId: string;
    standings: Array<{ seatNumber: number; finishPlace: number; bustedHandOrdinal: number | null }>;
  }): Promise<void>;

  /**
   * The tables a member sat at (only tables with history tie a seat to a member), newest seat first, at most `limit` of them.
   * Nothing about any other player is returned, only how many sat down. A database without the member column answers [].
   */
  listMemberHistory(gamingMemberId: string, limit: number): Promise<PokerMemberHistoryRow[]>;

  /**
   * Counts one more turn the server had to play for this seat — but only while the count is still `previous`, so two requests that
   * both saw the same count cannot count the same turn twice. Returns whether this call counted it.
   */
  recordMissedTurn(input: { pokerTableId: string; seatNumber: number; previous: number }): Promise<boolean>;

  /** Sets the seat's count of missed turns back to 0 (it moved, or sat back in). Returns whether anything changed: false when it was 0 already. */
  clearMissedTurns(input: { pokerTableId: string; seatNumber: number }): Promise<boolean>;

  /**
   * TOURNAMENT TABLES. Starts the blind clock: sets the table's start time, but only while it is still null, so two requests that
   * both set out to deal the first hand leave the first one's time in place. Never touches any other table's row.
   */
  markTournamentStarted(pokerTableId: string, startedAt: string): Promise<void>;

  /**
   * TOURNAMENT TABLES. Raises the table's blinds to these, but only while its big blind is still LOWER than the new one (compare and
   * set in one statement): a late or repeated request can never lower the blinds, nor move them to what they already are. Returns
   * whether it changed anything.
   */
  raiseBlinds(input: { pokerTableId: string; smallBlind: number; bigBlind: number }): Promise<boolean>;

  /**
   * Atomic hand creation: idempotent per table for this phase — a
   * table may have at most one Hand until the gameplay phase adds
   * hand-completion/next-hand semantics (see 0071's migration comment).
   * A second call returns the existing Hand with alreadyDealt: true,
   * mirroring finalizeMatchResult's own already-finalized idempotency
   * convention, so a double-tapped "Deal" is always safe.
   */
  dealHand(input: {
    pokerTableId: string;
    dealerSeatNumber: number;
    dealtSeatNumbers: number[];
    deckOrder: string[];
  }): Promise<{ hand: PokerHandRecord; alreadyDealt: boolean }>;

  getCurrentHandForTable(pokerTableId: string): Promise<PokerHandRecord | null>;
  getHandById(pokerHandId: string): Promise<PokerHandRecord | null>;
  getMostRecentHandForTable(pokerTableId: string): Promise<PokerHandRecord | null>;

  /**
   * Posts blinds and begins a new Hand — supersedes dealHand for real
   * gameplay (0071/dealHand.ts are left untouched, still exercised by
   * the Poker Foundation's own tests). Idempotent per table: if the
   * table's most recent Hand is not yet street='COMPLETE', that Hand
   * is returned unchanged with alreadyStarted: true. The same goes for a
   * pokerHandId that already exists, whatever that hand's street: no
   * second hand is created. Without one, the id is random.
   */
  startHand(input: {
    pokerHandId?: string;
    pokerTableId: string;
    dealerSeatNumber: number;
    dealtSeatNumbers: number[];
    smallBlindSeatNumber: number;
    bigBlindSeatNumber: number;
    preFlopFirstActorSeatNumber: number;
    deckOrder: string[];
  }): Promise<{ hand: PokerHandRecord; alreadyStarted: boolean }>;

  getHandPlayers(pokerHandId: string): Promise<PokerHandPlayerRecord[]>;
  getHandPlayer(pokerHandId: string, seatNumber: number): Promise<PokerHandPlayerRecord | null>;

  /**
   * The single authoritative command for every player action. Stops
   * at street='SHOWDOWN' without settling (no hand evaluator in SQL) —
   * the caller (applyPlayerAction.ts) detects showdownReached and
   * calls settleShowdown next. Idempotent on a repeated idempotencyKey.
   */
  applyPlayerAction(input: {
    pokerHandId: string;
    seatNumber: number;
    actionType: PokerActionType;
    amount: number | null;
    idempotencyKey: string;
  }): Promise<{
    pokerHandId: string;
    street: PokerStreet;
    currentActorSeatNumber: number | null;
    currentBet: number;
    handOver: boolean;
    showdownReached: boolean;
    earlyWinWinnerSeatNumber: number | null;
    alreadyApplied: boolean;
  }>;

  listActionsForHand(pokerHandId: string): Promise<PokerHandActionRecord[]>;

  /**
   * Settles a Hand that has reached street='SHOWDOWN' — applies the
   * caller-computed pot payouts atomically, independently re-verifying
   * chip conservation (total payouts must equal total committed) before
   * trusting them. Idempotent: re-calling on an already-COMPLETE Hand
   * returns the existing result without paying out twice.
   */
  settleShowdown(input: {
    pokerHandId: string;
    board: string[];
    pots: PokerHandResultRecord["pots"];
    showdownHands: PokerHandResultRecord["showdownHands"];
  }): Promise<{ alreadySettled: boolean }>;

  getHandResult(pokerHandId: string): Promise<PokerHandResultRecord | null>;

  /**
   * Poker End Table Lifecycle Slice. Legal at any moment, a hand in
   * progress included (a table nobody can act at could otherwise never
   * be ended): that hand is left as it is, with no result, and moves no
   * chips. Idempotent per table (mirrors startHand's own alreadyStarted and
   * settleShowdown's own alreadySettled convention): a repeat call on
   * an already-closed table returns alreadyClosed: true rather than
   * throwing. Never mutates poker_hands/poker_hand_players/
   * poker_hand_actions/poker_hand_results — full Hand history remains
   * queryable indefinitely.
   */
  closeTable(pokerTableId: string): Promise<{ closedAt: string; alreadyClosed: boolean }>;
}
