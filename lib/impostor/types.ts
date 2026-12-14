/**
 * URBANO Impostor domain types (Product/Impostor_Minigame.md, "IR-n").
 *
 * A match is one JSON document. It is born PLAYING: who plays and the
 * settings are chosen on the phone of whoever runs the room and arrive
 * together, so there is no setup state to store.
 */

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 20;
export const GUESS_OPTION_COUNT = 8;

export const CATEGORY_IDS = ["FOOD", "PLACES", "ANIMALS", "HOME", "JOBS", "HONDURAS"] as const;
export type CategoryId = (typeof CATEGORY_IDS)[number];

export type ImpostorStatus = "PLAYING" | "FINISHED" | "CANCELLED";
/** CLUES: words are being said. VOTE: phones are voting. GUESS: the last impostor's one guess. */
export type ImpostorPhase = "CLUES" | "VOTE" | "GUESS";
export type Winner = "GROUP" | "IMPOSTORS";
export type EndReason = "GUESSED" | "WRONG_GUESS" | "GUESS_SKIPPED" | "NO_LIVES";

export interface ImpostorPlayer {
  memberId: string;
  displayName: string;
  impostor: boolean;
  /** The vote that sent this player out, or null while still playing. */
  outAtVote: number | null;
}

export interface Vote {
  /** Identifies this ballot; a late tap for an earlier one does nothing. */
  seq: number;
  /** A second vote among the players who tied (IR-12). */
  runoff: boolean;
  candidateIds: string[];
  /** voter member id -> voted member id */
  ballots: Record<string, string>;
}

/** What happened in the latest resolved vote; public to the whole table (IR-10). */
export interface VoteResult {
  seq: number;
  ballots: Record<string, string>;
  /** Players who got the most votes. One of them left, unless this was a tie. */
  topIds: string[];
  outId: string | null;
  wasImpostor: boolean | null;
  lifeLost: boolean;
  /** A first tie: the same players are being voted again. */
  runoffNext: boolean;
}

export interface ImpostorMatch {
  id: string;
  roomId: string;
  status: ImpostorStatus;
  categoryId: CategoryId;
  wordId: string;
  /** The word among others of its category, fixed at the start (IR-13). */
  guessOptionIds: string[];
  players: ImpostorPlayer[];
  livesTotal: number;
  livesLeft: number;
  /** Round of words, from 1. */
  round: number;
  starterId: string;
  phase: ImpostorPhase;
  vote: Vote | null;
  voteCount: number;
  last: VoteResult | null;
  /** The impostor who has the guess, while phase is GUESS and afterwards. */
  guesserId: string | null;
  guessedWordId: string | null;
  winner: Winner | null;
  endReason: EndReason | null;
  /** The settings used, so "another round" can offer them again. */
  impostorCount: number;
  categoryIds: CategoryId[];
  createdAt: number;
  finishedAt: number | null;
}

export type ImpostorErrorCode =
  | "INVALID_PLAYERS"
  | "INVALID_CONFIG"
  | "NOT_HOST"
  | "NOT_A_PLAYER"
  | "PLAYER_OUT"
  | "INVALID_VOTE"
  | "ALREADY_VOTED"
  | "NO_VOTES"
  | "WRONG_PHASE"
  | "NOT_YOUR_GUESS"
  | "INVALID_GUESS"
  | "MATCH_CLOSED";

export class ImpostorError extends Error {
  readonly code: ImpostorErrorCode;

  constructor(code: ImpostorErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ImpostorError";
    this.code = code;
  }
}

export interface Deps {
  /** Uniform in [0, 1). */
  rng: () => number;
}

/** Who is asking. The room decides who runs it; the match never stores that. */
export interface Actor {
  memberId: string;
  isHost: boolean;
}

/** Own keys only: a member id from a request is never looked up on the prototype. */
export const hasKey = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);
