/**
 * URBANO Confesiones domain types (Product/Confesiones_Minigame.md, "CF-n").
 *
 * A match is one JSON document. It is born PLAYING: who plays and the spice
 * level are chosen on the phone of whoever runs the room and arrive together,
 * so there is no setup state to store.
 */

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 20;
/** CF-3 */
export const PHRASES_PER_MATCH = 10;
/** CF-6: each "yo sí lo he hecho" gives the next letter; with the last one you are out. */
export const PENALTY_WORD = "PECADO";
/** CF-7 */
export const ANSWER_SECONDS = 20;

/** CF-4: 1 Suave, 2 Picante, 3 Muy picante. */
export const SPICE_LEVELS = [1, 2, 3] as const;
export type SpiceLevel = (typeof SPICE_LEVELS)[number];

export type ConfesionesStatus = "PLAYING" | "FINISHED" | "CANCELLED";
/** ANSWER: phones are answering. REVEAL: the phrase is over and the table sees who got a letter. */
export type ConfesionesPhase = "ANSWER" | "REVEAL";
export type Answer = "YES" | "NO";
/** COMPLETED: all the phrases were played. ONE_LEFT / NONE_LEFT: nobody else is still in (CF-9). */
export type EndReason = "COMPLETED" | "ONE_LEFT" | "NONE_LEFT";

export interface ConfesionesPlayer {
  memberId: string;
  displayName: string;
  /** How many letters of PENALTY_WORD this player has (CF-6). */
  letters: number;
  /** The phrase after which this player went out, or null while still in (CF-8). */
  outAtPhrase: number | null;
}

/** The phrase on the table while phones answer. */
export interface OpenPhrase {
  /** Starts at 1; identifies this phrase so a late tap for an earlier one does nothing. */
  seq: number;
  phraseId: string;
  level: SpiceLevel;
  /** Server clock, in ms (CF-7). */
  closesAt: number;
  /** member id -> secret answer; nobody else's phone receives it before the reveal (CF-14). */
  answers: Record<string, Answer>;
}

/** What the last finished phrase did; public to the whole table (CF-15). */
export interface PhraseResult {
  seq: number;
  phraseId: string;
  level: SpiceLevel;
  /** Answered «Yo sí lo he hecho»: got a letter. */
  yesIds: string[];
  /** Did not answer in time: counted as «sí», got a letter (CF-7). */
  lateIds: string[];
  /** Went out with that letter (CF-8). */
  outIds: string[];
}

export interface ConfesionesMatch {
  id: string;
  roomId: string;
  status: ConfesionesStatus;
  phase: ConfesionesPhase;
  players: ConfesionesPlayer[];
  /** The level the next phrase is dealt from; whoever runs the room may change it between phrases (CF-4). */
  level: SpiceLevel;
  open: OpenPhrase | null;
  last: PhraseResult | null;
  /** Phrases already dealt in this match, so none repeats (CF-4). */
  usedPhraseIds: string[];
  /** The previous match's phrases, avoided while there are others (CF-13). */
  previousPhraseIds: string[];
  /** How many people confessed each phrase (only «sí», not the late ones), for the final screen (CF-10). */
  confessed: Array<{ phraseId: string; count: number }>;
  /** The players with the fewest letters when the match ends (CF-10). */
  winnerIds: string[];
  endReason: EndReason | null;
  /** The level the match started with, so "another round" can offer it again. */
  startLevel: SpiceLevel;
  createdAt: number;
  finishedAt: number | null;
}

export type ConfesionesErrorCode =
  | "INVALID_PLAYERS"
  | "INVALID_CONFIG"
  | "INVALID_ANSWER"
  | "NOT_HOST"
  | "NOT_A_PLAYER"
  | "PLAYER_OUT"
  | "ALREADY_ANSWERED"
  | "MATCH_CLOSED";

export class ConfesionesError extends Error {
  readonly code: ConfesionesErrorCode;

  constructor(code: ConfesionesErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ConfesionesError";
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
