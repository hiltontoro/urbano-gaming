import type { DailyPlay } from "../types";

export interface PalabraRepository {
  /** The word kept for that day, or null if none was chosen yet. */
  wordFor(day: string): Promise<string | null>;
  usedWords(): Promise<string[]>;
  /** Keeps the word for the day unless the day already has one, and answers with the day's word either way. */
  keepWord(day: string, word: string): Promise<string>;
  play(gamingMemberId: string, day: string): Promise<DailyPlay | null>;
  /** Adds one try, atomically. Null when it cannot be added: the game is over or that word was already tried. */
  addGuess(gamingMemberId: string, day: string, guess: string, solved: boolean): Promise<DailyPlay | null>;
  plays(gamingMemberId: string): Promise<DailyPlay[]>;
}
