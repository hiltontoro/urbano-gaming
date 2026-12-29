/**
 * Poker Foundation (Phase 1) — Poker Table / seating / authoritative
 * deck / private hole cards / role-aware projection only. No betting,
 * no chips, no streets, no showdown — see
 * POKER_FOUNDATION_IMPLEMENTATION_RECORD.md for the exact phase
 * boundary and why this is a standalone module rather than a new
 * Session Engine.
 */

/** One step of a tournament's blind ladder. */
export interface PokerBlindLevel {
  smallBlind: number;
  bigBlind: number;
}

/**
 * What makes a table a TOURNAMENT table: blinds that rise on a clock, players who stay in until they are out (an absent player
 * still pays the blinds), and a table that ends by itself. Validated and defaulted in tournament.ts; stored as one json value.
 */
export interface PokerTournamentConfig {
  /** The ladder, lowest first. Past the last step the blinds keep rising (tournament.ts), so a table always finishes. */
  levels: PokerBlindLevel[];
  /** How long each level lasts, in minutes, counted from the first hand dealt. */
  levelMinutes: number;
  /** The table is over when this many players (or fewer) still hold chips. 1: the last player standing wins (sit and go). */
  advanceCount: number;
  /** The table is over at the end of the hand in which this many minutes have passed since its first hand; null: no limit. */
  timeLimitMinutes: number | null;
  /** How long the FIRST level lasts, when it is not `levelMinutes` (a round that is calm at first, then speeds up). */
  firstLevelMinutes?: number;
  /**
   * The only members who may sit at this table (a table of a multi-table tournament). Set by the server when it draws the
   * tables, never from a request, and never part of a table view.
   */
  allowedMemberIds?: string[];
}

export interface PokerTableRecord {
  pokerTableId: string;
  roomCode: string;
  hostToken: string;
  maxSeats: number;
  closedAt: string | null;
  createdAt: string;
  startingStack: number;
  smallBlind: number;
  bigBlind: number;
  /**
   * A table with history: every seat belongs to a signed-in URBANO Gaming member, so what is played at it can be kept against
   * that member's account. An ordinary table (false) seats guests and keeps nothing by account.
   */
  recordsHistory: boolean;
  /** Present, and not null, only at a tournament table (which is always a table with history). */
  tournament: PokerTournamentConfig | null;
  /** When the first hand of a tournament table was asked for; null before that and at every other table. */
  tournamentStartedAt: string | null;
}

export interface PokerSeatRecord {
  pokerSeatId: string;
  pokerTableId: string;
  seatNumber: number;
  displayName: string;
  normalizedDisplayName: string;
  participantToken: string;
  joinedAt: string;
  stack: number;
  /** The chair of the person who opened the table. At most one per table; never part of a table or seats view. */
  isHost: boolean;
  /**
   * How many turns in a row the server has had to play for this seat because its time ran out. Any move of the player's own sets it
   * back to 0, and so does sitting back in. At POKER_AWAY_AFTER_TIMEOUTS the seat is away (see pokerRules.isAwaySeat).
   */
  missedTurns: number;
  /**
   * The URBANO Gaming member who holds this seat; null for a guest at an ordinary table. Set only at a table with history, where
   * a member holds at most one seat. Never part of a table or seats view.
   */
  gamingMemberId: string | null;
  /**
   * Where this player finished at a table with history: 1 is the winner, and the first player out has the highest number (the
   * number of players who sat down). null while the player is still in, and for every seat of an ordinary table. Written once
   * (standings.ts) and never overwritten. Never part of a table or seats view.
   */
  finishPlace: number | null;
  /** The hand in which the player lost their last chip (the table's own hand number), when it is known; null otherwise. */
  bustedHandOrdinal: number | null;
}

/**
 * dealtSeatNumbers: the seats included in this Hand, in dealing order
 * (starting immediately after dealerSeatNumber, wrapping around) —
 * frozen at deal time per the "join between Hands only" rule. deckOrder
 * is the full authoritative 52-card shuffled permutation; it is
 * server-only state and must never appear in any client-facing
 * projection (see getTableState.ts). Hole cards for the player at
 * dealtSeatNumbers[i] are deckOrder[i] and deckOrder[dealtSeatNumbers.length + i]
 * — one card to each active player in turn, twice around, mirroring
 * real dealing order rather than dealing two consecutive cards to each
 * player.
 */
export type PokerStreet = "PRE_FLOP" | "FLOP" | "TURN" | "RIVER" | "SHOWDOWN" | "COMPLETE";

export interface PokerHandRecord {
  pokerHandId: string;
  pokerTableId: string;
  handOrdinal: number;
  dealerSeatNumber: number;
  dealtSeatNumbers: number[];
  deckOrder: string[];
  dealtAt: string;
  street: PokerStreet;
  smallBlindSeatNumber: number;
  bigBlindSeatNumber: number;
  currentBet: number;
  minRaiseAmount: number;
  lastRaiseWasFull: boolean;
  currentActorSeatNumber: number | null;
  completedAt: string | null;
}

/** Live, per-Hand betting state for one seat. Current in-hand chips = seat.stack - committedThisHand (derived). */
export interface PokerHandPlayerRecord {
  pokerHandId: string;
  seatNumber: number;
  committedThisHand: number;
  committedThisStreet: number;
  folded: boolean;
  allIn: boolean;
  actedThisStreet: boolean;
}

export type PokerActionType =
  | "POST_SMALL_BLIND"
  | "POST_BIG_BLIND"
  | "FOLD"
  | "CHECK"
  | "CALL"
  | "BET"
  | "RAISE"
  | "ALL_IN";

export interface PokerHandActionRecord {
  pokerHandActionId: string;
  pokerHandId: string;
  actionOrdinal: number;
  street: PokerStreet;
  seatNumber: number;
  actionType: PokerActionType;
  amount: number;
  idempotencyKey: string;
  createdAt: string;
}

export interface PokerHandResultRecord {
  pokerHandId: string;
  board: string[];
  pots: Array<{
    amount: number;
    eligibleSeatNumbers: number[];
    payouts: Array<{ seatNumber: number; amount: number }>;
  }>;
  // descr is optional: a hand settled before the Poker Playtest UX +
  // Showdown Transparency Slice persisted only rankName — real
  // existing rows in production have no descr field at all, and the
  // participant client falls back to rankName for those.
  showdownHands: Record<string, { cards: [string, string]; rankName: string; descr?: string }> | null;
  completedAt: string;
}

export interface CreatePokerTableResult {
  pokerTableId: string;
  roomCode: string;
  hostToken: string;
  maxSeats: number;
  startingStack: number;
  smallBlind: number;
  bigBlind: number;
  recordsHistory: boolean;
  /** Present only for a tournament table. */
  tournament?: PokerTournamentConfig;
}

export interface JoinPokerTableResult {
  pokerSeatId: string;
  pokerTableId: string;
  seatNumber: number;
  displayName: string;
  participantToken: string;
  stack: number;
  /**
   * Only at a table with history: true when the member already held a seat there and got that same seat back (another phone,
   * a lost page). Absent at an ordinary table, whose answer keeps exactly the shape it always had.
   */
  recovered?: boolean;
}

/**
 * Who is asking to sit at a table with history, as the route found out from the request. A table without history never asks
 * for this: nothing about the caller is looked up for it.
 */
export type PokerMemberIdentity =
  | { status: "member"; gamingMemberId: string; displayName: string }
  | { status: "guest" }
  | { status: "invalid_token" }
  | { status: "profile_incomplete" };

/**
 * One table a member sat at, as the repository reads it for the member's own history (a table with history only: it is the seats
 * tied to the member that say so). Nothing about the other players is in it, only how many there were.
 */
export interface PokerMemberHistoryRow {
  roomCode: string;
  /** When the member sat down. */
  joinedAt: string;
  /** When the table was ended; null while it is still open. */
  closedAt: string | null;
  maxSeats: number;
  startingStack: number;
  smallBlind: number;
  bigBlind: number;
  /** How many players sat at the table. */
  playersAtTable: number;
  /** The member's own chips as the last finished hand left them. */
  stack: number;
  /** Where the member finished (1 = winner); null while still in the game, or when the table ended before a place was kept. */
  finishPlace: number | null;
}

/** What GET_POKER_HISTORY answers: the signed-in member's own tables, newest first, and totals over the ones listed. */
export interface PokerMemberHistory {
  tables: Array<{
    roomCode: string;
    playedAt: string;
    /** "playing" while the table is open, "finished" once it was ended. */
    status: "playing" | "finished";
    players: number;
    finishPlace: number | null;
    finalStack: number;
    startingStack: number;
    smallBlind: number;
    bigBlind: number;
  }>;
  summary: {
    tablesPlayed: number;
    /** Finished tables where a place is kept. */
    placed: number;
    wins: number;
    /** The best (lowest) place kept, or null when none is. */
    bestPlace: number | null;
  };
  /** True when there are older tables than the ones listed. */
  truncated: boolean;
}

/**
 * What the account that opened a table gets back on another phone: the table's host token and, when that person had sat
 * down, their own seat with its token. Only RESUME answers with this.
 */
export interface ResumePokerTableResult {
  pokerTableId: string;
  roomCode: string;
  hostToken: string;
  seat: JoinPokerTableResult | null;
}

export interface DealPokerHandResult {
  pokerHandId: string;
  pokerTableId: string;
  handOrdinal: number;
  dealerSeatNumber: number;
  dealtSeatNumbers: number[];
  alreadyDealt: boolean;
}

export interface StartPokerHandResult {
  pokerHandId: string;
  pokerTableId: string;
  handOrdinal: number;
  dealerSeatNumber: number;
  dealtSeatNumbers: number[];
  smallBlindSeatNumber: number;
  bigBlindSeatNumber: number;
  currentActorSeatNumber: number | null;
  street: PokerStreet;
  alreadyStarted: boolean;
}

export interface CloseTableResult {
  pokerTableId: string;
  closedAt: string;
  alreadyClosed: boolean;
}

export interface PlayerActionResult {
  pokerHandId: string;
  street: PokerStreet;
  currentActorSeatNumber: number | null;
  currentBet: number;
  handOver: boolean;
  showdownReached: boolean;
  earlyWinWinnerSeatNumber: number | null;
  alreadyApplied: boolean;
}

/**
 * What anyone holding the room code may see before sitting down: which
 * chairs are taken and by what name. Deliberately nothing else — no
 * token, no card, no stack.
 */
export interface PokerSeatsView {
  maxSeats: number;
  seats: Array<{ seatNumber: number; displayName: string }>;
  /** Present, and true, only at a table with history: the seat needs a signed-in account. An ordinary table's answer has no such key. */
  recordsHistory?: true;
  /** Present, and true, only at a table with history whose first hand has been dealt: no new player may sit down. */
  started?: true;
  /** Present, and true, only at a tournament table. */
  tournament?: true;
}

/** A seat as exposed by GET_TABLE_STATE — no participantToken. */
export interface SeatSummary {
  seatNumber: number;
  displayName: string;
  isDealer: boolean;
  inCurrentHand: boolean;
  stack: number;
  committedThisHand: number;
  committedThisStreet: number;
  folded: boolean;
  allIn: boolean;
  isCurrentActor: boolean;
  /** True while this player is sitting out: their time ran out several turns in a row. They are not dealt in until they sit back in. */
  away: boolean;
  /**
   * Populated ONLY once poker_hand_results.showdown_hands legitimately
   * reveals this seat (the Hand reached a real Showdown and this seat
   * did not fold) — never for a live/in-progress Hand, never for a
   * folded seat at any point, never for an early-win (fold-to-one)
   * Hand. See getTableState.ts's own comment for the exact rule.
   */
  revealedHoleCards: [string, string] | null;
}

/**
 * The role-aware read projection. myHoleCards is populated only for
 * the calling participant's own seat, only once a Hand has been dealt
 * and their seat was included in it — never for the host, never for
 * any other seat. See getTableState.ts's own comment for the full
 * privacy rule and why the host does not automatically see hole cards.
 *
 * showdownHands mirrors poker_hand_results.showdown_hands exactly:
 * present only once a Hand has reached street = 'COMPLETE' via a real
 * Showdown, containing only the seats that did not fold — an early
 * win (fold-to-one) never populates this, per the chosen v1 reveal
 * rule (see POKER_GAMEPLAY_IMPLEMENTATION_RECORD.md).
 */
export interface GetTableStateResult {
  pokerTableId: string;
  roomCode: string;
  maxSeats: number;
  closedAt: string | null;
  startingStack: number;
  smallBlind: number;
  bigBlind: number;
  /** True at a table with history: sitting down needs a signed-in member. */
  recordsHistory: boolean;
  /** Present only at a tournament table: the blind clock and the rules that end the table. */
  tournament?: PokerTournamentView;
  /** Present only for a seated caller at a table with history: where that seat finished (1 = winner), null while still in. */
  myFinishPlace?: number | null;
  seats: SeatSummary[];
  currentHandId: string | null;
  currentHandOrdinal: number | null;
  street: PokerStreet | null;
  /** Milliseconds until a seated player may deal the next hand (0: now). null when that cannot happen as things stand. */
  continueAvailableInMs: number | null;
  /**
   * Milliseconds the player on turn has left before the server acts for them (0: their time is up and the next request that
   * asks for it will). null when nobody is to act, or the table has ended.
   */
  turnRemainingMs: number | null;
  board: string[];
  pot: number;
  myHoleCards: [string, string] | null;
  myLegalActions: import("./pokerRules").LegalActions | null;
  handResult: PokerHandResultRecord | null;
}

/** What a tournament table tells everyone about its clock. smallBlind/bigBlind of the table are the blinds of the hand in play. */
export interface PokerTournamentView {
  levelMinutes: number;
  advanceCount: number;
  timeLimitMinutes: number | null;
  /** False until the first hand is dealt: the clock has not started. */
  started: boolean;
  /** The ladder step the clock is at now (1 = lowest). The next hand is dealt at this step's blinds. */
  level: number;
  /** The blinds of the next hand, when they are higher than those of the hand in play; null otherwise. */
  pendingBlinds: PokerBlindLevel | null;
  /** The step after this one: what the blinds will be, and how long until the clock gets there. null before the first hand. */
  nextLevelBlinds: PokerBlindLevel;
  nextLevelInMs: number | null;
  /** Milliseconds until the time limit ends the table (0: it ends with the hand in play); null: no limit, not started, or over. */
  timeLeftMs: number | null;
}

/** What sitting back in did. wasAway: the seat really was sitting out (false: nothing had to change). */
export interface SitBackInResult {
  seatNumber: number;
  wasAway: boolean;
}

/** What asking for a turn timeout did. applied: the server folded or checked for the player whose time was up. */
export type TimeOutTurnResult =
  | { applied: true; seatNumber: number; actionType: "CHECK" | "FOLD" }
  | { applied: false; reason: "TABLE_CLOSED" | "NO_TURN" | "NOT_EXPIRED" | "ALREADY_MOVED"; remainingMs: number | null };

// --- Errors -------------------------------------------------------------

export class PokerRoomCodeCollisionError extends Error {
  constructor() {
    super("Room code collision against an active poker table.");
    this.name = "PokerRoomCodeCollisionError";
  }
}

export class PokerTableNotFoundError extends Error {
  constructor() {
    super("No poker table exists for this id.");
    this.name = "PokerTableNotFoundError";
  }
}

export class PokerTableClosedError extends Error {
  constructor() {
    super("This poker table is closed.");
    this.name = "PokerTableClosedError";
  }
}

export class PokerTableFullError extends Error {
  constructor() {
    super("This poker table already has the maximum number of seats filled.");
    this.name = "PokerTableFullError";
  }
}

export class PokerSeatTakenError extends Error {
  constructor() {
    super("That seat is already taken.");
    this.name = "PokerSeatTakenError";
  }
}

export class PokerInvalidSeatError extends Error {
  constructor() {
    super("That seat does not exist at this table.");
    this.name = "PokerInvalidSeatError";
  }
}

export class PokerDisplayNameTakenError extends Error {
  constructor() {
    super("This display name is already seated at this table.");
    this.name = "PokerDisplayNameTakenError";
  }
}

export class PokerEmptyDisplayNameError extends Error {
  constructor() {
    super("Display name cannot be empty.");
    this.name = "PokerEmptyDisplayNameError";
  }
}

export class PokerNameNotAllowedError extends Error {
  constructor() {
    super("That name is not allowed. Choose another.");
    this.name = "PokerNameNotAllowedError";
  }
}

export class PokerAccountRequiredError extends Error {
  constructor() {
    super("Sign in with your URBANO Gaming account to sit at this table.");
    this.name = "PokerAccountRequiredError";
  }
}

export class PokerTableStartedError extends Error {
  constructor() {
    super("This table keeps a record and its game has already started: no new players can sit down.");
    this.name = "PokerTableStartedError";
  }
}

export class PokerProfileIncompleteError extends Error {
  constructor() {
    super("Finish your URBANO Gaming profile before taking a seat at this table.");
    this.name = "PokerProfileIncompleteError";
  }
}

export class PokerDisplayNameTooLongError extends Error {
  constructor() {
    super("Display name cannot exceed 40 characters.");
    this.name = "PokerDisplayNameTooLongError";
  }
}

export class PokerTableAccessDeniedError extends Error {
  constructor() {
    super("This token does not grant access to this poker table.");
    this.name = "PokerTableAccessDeniedError";
  }
}

/** A seat can be left only until the table's first hand is dealt; after that it is part of a game. */
export class PokerSeatLockedError extends Error {
  constructor() {
    super("The first hand has been dealt, so this seat can no longer be left.");
    this.name = "PokerSeatLockedError";
  }
}

/** What leaving a table answers: the chair that is free again. */
export interface LeaveTableResult {
  seatNumber: number;
}

export class PokerHostDealsNextHandError extends Error {
  constructor() {
    super("The host can still deal the next hand.");
    this.name = "PokerHostDealsNextHandError";
  }
}

export class PokerDealerSeatError extends Error {
  constructor() {
    super("Pick a seated player to deal first.");
    this.name = "PokerDealerSeatError";
  }
}

/** Somebody else's table, an unknown id and a closed table all answer with this, so none can be told apart. */
export class PokerNoOpenTableError extends Error {
  constructor() {
    super("You have no open table with that id.");
    this.name = "PokerNoOpenTableError";
  }
}

export class NotEnoughSeatedPlayersError extends Error {
  constructor() {
    super("At least two seated players are required to deal a hand.");
    this.name = "NotEnoughSeatedPlayersError";
  }
}

/** Enough players hold chips, but too many are away: the next hand waits until they sit back in. */
export class PokerPlayersAwayError extends Error {
  constructor() {
    super("Players who are away must tap I'm back before the next hand can be dealt.");
    this.name = "PokerPlayersAwayError";
  }
}

/**
 * Raised only by a database that does not yet have 20261219140000 (before it, a table could not be closed mid-hand). The code
 * itself no longer refuses; the type stays so that such a database answers "a hand is in progress" instead of a server error.
 */
export class PokerTableHasActiveHandError extends Error {
  constructor() {
    super("This poker table has a hand in progress and cannot be closed until it finishes.");
    this.name = "PokerTableHasActiveHandError";
  }
}

export class InvalidDeckError extends Error {
  constructor() {
    super("The supplied deck is not a valid 52-card permutation.");
    this.name = "InvalidDeckError";
  }
}

export class PokerHandNotFoundError extends Error {
  constructor() {
    super("No poker hand exists for this id.");
    this.name = "PokerHandNotFoundError";
  }
}

export class HandNotAcceptingActionsError extends Error {
  constructor() {
    super("This hand is no longer accepting actions.");
    this.name = "HandNotAcceptingActionsError";
  }
}

export class NotYourTurnError extends Error {
  constructor() {
    super("It is not this seat's turn to act.");
    this.name = "NotYourTurnError";
  }
}

export class SeatNotInHandError extends Error {
  constructor() {
    super("This seat is not part of this hand.");
    this.name = "SeatNotInHandError";
  }
}

export class SeatNotEligibleToActError extends Error {
  constructor() {
    super("This seat has already folded or is already all-in.");
    this.name = "SeatNotEligibleToActError";
  }
}

export class IllegalActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IllegalActionError";
  }
}

export class InvalidActionAmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidActionAmountError";
  }
}

export class HandNotAtShowdownError extends Error {
  constructor() {
    super("This hand has not reached showdown.");
    this.name = "HandNotAtShowdownError";
  }
}

export class ChipConservationViolationError extends Error {
  constructor() {
    super("Total payouts do not match total committed chips.");
    this.name = "ChipConservationViolationError";
  }
}

/** A table of a multi-table tournament seats only the players drawn to it. */
export class PokerNotAssignedToTableError extends Error {
  constructor() {
    super("This tournament table is for other players.");
    this.name = "PokerNotAssignedToTableError";
  }
}
