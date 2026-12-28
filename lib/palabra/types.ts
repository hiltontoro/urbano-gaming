/** URBANO Palabra: one five-letter word a day, the same for everybody, six tries, signed-in members only. */

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;

/** A letter in its place, a letter of the word in another place, or a letter the word does not have (as often). */
export type Mark = "hit" | "near" | "miss";

/** What one member tried on one day. Words are stored without accents. */
export interface DailyPlay {
  day: string; // YYYY-MM-DD in Honduras
  guesses: string[];
  solved: boolean;
}

export interface Stats {
  played: number; // games finished, won or lost
  won: number;
  streak: number; // days in a row solved, up to today (yesterday counts while today is open)
  best: number;
  distribution: number[]; // solved with 1, 2 … 6 tries
}

/** What the signed-in player's page shows. The word itself is only in it once their game of the day is over. */
export interface PalabraView {
  day: string;
  number: number;
  status: "playing" | "won" | "lost";
  rows: { word: string; marks: Mark[] }[];
  answer?: string;
  nextAt: string; // when the next word starts
  stats: Stats;
}

export type PalabraErrorCode = "NOT_A_WORD" | "ALREADY_TRIED" | "FINISHED" | "DAY_CHANGED";

export class PalabraError extends Error {
  constructor(public readonly code: PalabraErrorCode) {
    super(code);
    this.name = "PalabraError";
  }
}
