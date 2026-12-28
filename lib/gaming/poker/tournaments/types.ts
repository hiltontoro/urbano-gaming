/**
 * A multi-table Poker tournament: players sign up with their account under one tournament code, then the organizer draws the
 * tables. Each table is an ordinary tournament table (../tournament.ts) with its own room code, and seats only its own players.
 */
export type PokerTournamentStatus = "REGISTRATION" | "SEATING" | "SEATED" | "FINISHED";

export interface PokerTournamentRecord {
  tournamentId: string;
  code: string;
  hostAuthUserId: string;
  name: string;
  playerLimit: number;
  startingStack: number;
  /** A round before the final: the first blind level holds this long, then the blinds rise every few minutes. */
  roundMinutes: number;
  /** The final table: how long every blind level lasts. It has no time limit. */
  finalLevelMinutes: number;
  status: PokerTournamentStatus;
  seatingClaimedAt: string | null;
  /** 0 until the first draw; then the round being played (the last one, once finished). */
  currentRound: number;
  /** The winner's name once FINISHED; null before, or when nobody was left to win. */
  winnerName: string | null;
  createdAt: string;
}

export interface PokerTournamentEntry {
  gamingMemberId: string;
  displayName: string;
  registeredAt: string;
  /** The table in the current round; null before the draw and once out. */
  tableNumber: number | null;
  /** The round the player went out in; null while still in. */
  eliminatedRound: number | null;
}

export interface PokerTournamentTableRecord {
  round: number;
  tableNumber: number;
  pokerTableId: string;
  advanceCount: number;
}

export class PokerTournamentNotFoundError extends Error {
  constructor() {
    super("No tournament has that code.");
    this.name = "PokerTournamentNotFoundError";
  }
}
export class PokerTournamentFullError extends Error {
  constructor() {
    super("This tournament is full.");
    this.name = "PokerTournamentFullError";
  }
}
export class PokerTournamentRegistrationClosedError extends Error {
  constructor() {
    super("Registration for this tournament is closed.");
    this.name = "PokerTournamentRegistrationClosedError";
  }
}
export class PokerTournamentAccessDeniedError extends Error {
  constructor() {
    super("Only the organizer of this tournament may do that.");
    this.name = "PokerTournamentAccessDeniedError";
  }
}
export class PokerTournamentTooFewPlayersError extends Error {
  constructor() {
    super("At least 2 registered players are needed to draw the tables.");
    this.name = "PokerTournamentTooFewPlayersError";
  }
}
export class PokerTournamentCodeCollisionError extends Error {}
/** Its message starts "Poker tournament": the route answers it as a 400 the host can read. */
export class PokerTournamentInputError extends Error {}
