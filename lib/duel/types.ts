/**
 * Host-less 1-vs-1 quiz duel: shared types.
 *
 * Everything here is the SERVER's picture of a room. It holds correct answers
 * and both players' choices, so none of it is ever sent to a client as is:
 * lib/duel/projection.ts decides what each player may see.
 *
 * Times are epoch milliseconds.
 */

export type DuelSide = "HOME" | "AWAY";
export type DuelRoomStatus = "WAITING_OPPONENT" | "CONFIRMING" | "PLAYING" | "FINISHED";
export type DuelMatchStatus = "PLAYING" | "FINISHED" | "VOIDED";
export type DuelPhase = "STANDARD" | "SUDDEN_DEATH";
/** CHOICE: the answer is an option index. NUMBER: the answer is the number. */
export type DuelAnswerType = "CHOICE" | "NUMBER";

export interface DuelPlayer {
  side: DuelSide;
  displayName: string;
  confirmed: boolean;
  rematchRequested: boolean;
  seriesWins: number;
}

export interface DuelAnswer {
  side: DuelSide;
  value: number;
  correct: boolean;
}

export interface DuelRound {
  id: string;
  number: number;
  phase: DuelPhase;
  answerType: DuelAnswerType;
  /** The bank question it came from; null for a generated challenge. */
  questionId: string | null;
  prompt: string;
  /** Already shuffled; null when answerType is NUMBER. */
  options: string[] | null;
  /** File name of the question's picture (lib/duel/images.ts), or null. */
  image: string | null;
  correctAnswer: number;
  opensAt: number;
  closesAt: number;
  resolvedAt: number | null;
  answers: DuelAnswer[];
}

export interface DuelMatch {
  number: number;
  category: string;
  status: DuelMatchStatus;
  score: Record<DuelSide, number>;
  winner: DuelSide | null;
  rounds: DuelRound[];
}

export interface DuelRoomData {
  id: string;
  code: string;
  /** What the next match will use. */
  category: string;
  /** Questions per match before sudden death: chosen at creation and kept by every rematch. */
  questionCount: number;
  status: DuelRoomStatus;
  /** HOME first. */
  players: DuelPlayer[];
  /** The latest match, or null before the first one. */
  match: DuelMatch | null;
}

/** What the code alone gives access to, before anybody takes the second seat. */
export interface DuelPreview {
  challenger: string;
  category: string;
  questionCount: number;
  /** Whether the second seat is still free. */
  open: boolean;
}

/** A room brought up to date, with the time at which that was true. */
export interface DuelSnapshot {
  now: number;
  room: DuelRoomData;
}

export type DuelErrorCode =
  | "INVALID_NAME"
  | "NAME_NOT_ALLOWED"
  | "INVALID_CATEGORY"
  | "CATEGORY_UNAVAILABLE"
  | "INVALID_QUESTION_COUNT"
  | "NAME_TAKEN"
  | "ROOM_NOT_FOUND"
  | "ROOM_CLOSED"
  | "ROOM_FULL"
  | "PLAYER_NOT_FOUND"
  | "NOT_READY"
  | "MATCH_IN_PROGRESS"
  | "STALE_MATCH"
  | "CATEGORY_CHANGED"
  | "ROUND_NOT_FOUND"
  | "ROUND_NOT_OPEN"
  | "ROUND_CLOSED"
  | "ALREADY_ANSWERED"
  | "INVALID_ANSWER"
  | "NOT_REPORTABLE"
  | "INVALID_TOKEN"
  | "CODE_ALLOCATION_FAILED";

export class DuelError extends Error {
  readonly code: DuelErrorCode;

  constructor(code: DuelErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "DuelError";
    this.code = code;
  }
}
