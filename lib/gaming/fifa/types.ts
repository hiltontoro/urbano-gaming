/**
 * A FIFA (1 v 1) tournament, direct elimination: players sign up with their account under one code, the organizer draws the
 * bracket and records each score. The bracket is not stored: it follows from the draw order and the scores (bracket.ts).
 */
export interface FifaTournamentRecord {
  tournamentId: string;
  code: string;
  hostAuthUserId: string;
  name: string;
  playerLimit: number;
  /** APPROVAL: the organizer accepts each player. DIRECT: signing up is enough. */
  entryMode: FifaEntryMode;
  /** false while people may still sign up. */
  drawn: boolean;
  /** Moves with every write, so a decision made on an old picture is refused. */
  version: number;
  createdAt: string;
  /** When it starts; the draw cannot be made before. null on tournaments made before start times. */
  startsAt: string | null;
  /** Set when URBANO cancels it: nothing more can be done with it. */
  cancelledAt: string | null;
  cancelReason: string | null;
}

export type FifaEntryMode = "APPROVAL" | "DIRECT";
export type FifaRequestStatus = "PENDING" | "REJECTED";
/** Someone who asked and is not in the tournament. It takes no place and is not in the draw. */
export interface FifaRequest {
  requestId: string;
  gamingMemberId: string;
  displayName: string;
  status: FifaRequestStatus;
}

export class FifaRequestNotFoundError extends Error {
  constructor() { super("That request is no longer there."); this.name = "FifaRequestNotFoundError"; }
}

export interface FifaEntry {
  gamingMemberId: string;
  displayName: string;
  registeredAt: string;
  /** The player's place in the draw, from 1; null before it. */
  drawPosition: number | null;
}

/** The day a round has to be played by, set by the organizer. The two players agree the time; nothing happens on its own when it passes. */
export interface FifaDeadline {
  round: number;
  /** YYYY-MM-DD */
  dueOn: string;
}

export interface FifaResult {
  round: number;
  match: number;
  goalsA: number;
  goalsB: number;
  /** Only when the goals are level. */
  penaltiesA: number | null;
  penaltiesB: number | null;
}

/**
 * What one player says a match ended as, with the photo that proves it. It is not the result: that is recorded when both
 * players report the same score, or when the organizer confirms one.
 */
export interface FifaReport extends FifaResult {
  gamingMemberId: string;
  /** Who they played; a report about another pairing (after a correction) no longer counts. */
  opponentMemberId: string;
  photoPath: string;
}

export class FifaNotYourMatchError extends Error {
  constructor() { super("Only the players of this match may do that."); this.name = "FifaNotYourMatchError"; }
}
export class FifaPhotoNotFoundError extends Error {
  constructor() { super("There is no photo for that."); this.name = "FifaPhotoNotFoundError"; }
}
export type FifaPlatform = "PS5" | "XBOX";
/** How to find a player on the console. Kept on the account, used for every tournament. */
export interface FifaGamertag {
  platform: FifaPlatform;
  gamertag: string;
}

export class FifaGamertagRequiredError extends Error {
  constructor() { super("Save your gamertag before signing up."); this.name = "FifaGamertagRequiredError"; }
}
export class FifaTournamentNotFoundError extends Error {
  constructor() { super("No tournament has that code."); this.name = "FifaTournamentNotFoundError"; }
}
export class FifaTournamentFullError extends Error {
  constructor() { super("This tournament is full."); this.name = "FifaTournamentFullError"; }
}
export class FifaRegistrationClosedError extends Error {
  constructor() { super("Registration for this tournament is closed."); this.name = "FifaRegistrationClosedError"; }
}
export class FifaAccessDeniedError extends Error {
  constructor() { super("Only the organizer of this tournament may do that."); this.name = "FifaAccessDeniedError"; }
}
export class FifaTooFewPlayersError extends Error {
  constructor() { super("At least 2 registered players are needed to draw the bracket."); this.name = "FifaTooFewPlayersError"; }
}
/** The match does not exist, is not ready, or the next one has already been played. */
export class FifaMatchNotOpenError extends Error {
  constructor() { super("That match cannot take a result now."); this.name = "FifaMatchNotOpenError"; }
}
export class FifaChangedError extends Error {
  constructor() { super("The tournament changed. Try again."); this.name = "FifaChangedError"; }
}
export class FifaCancelledError extends Error {
  constructor() { super("This tournament was cancelled."); this.name = "FifaCancelledError"; }
}
export class FifaNotStartedError extends Error {
  constructor() { super("The draw cannot be made before the tournament starts."); this.name = "FifaNotStartedError"; }
}
export class FifaCodeCollisionError extends Error {}
export class FifaInputError extends Error {}
