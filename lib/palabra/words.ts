import allowed from "./allowed.json";
import answers from "./answers.json";

/**
 * The word lists (built by scripts/buildPalabraWords.cjs from scripts/palabra/). They are read on the server only.
 * Which word belongs to which day is NOT here: it is chosen at random on the day and kept in the database, so reading
 * this public repository tells nobody today's word.
 */
export const ANSWERS: readonly string[] = answers;
const ALLOWED = new Set<string>(allowed);

/** Lowercase without accents or dieresis; ñ is its own letter. */
export function plain(word: string): string {
  return word.toLowerCase().replace(/ñ/g, "\u0001").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\u0001/g, "ñ");
}

export function isAllowed(guess: string): boolean {
  return ALLOWED.has(guess);
}
