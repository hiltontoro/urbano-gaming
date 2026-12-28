/**
 * From a list of themes and words to the SQL that loads the crosswords.
 *
 * The words and clues are not kept in this repository (it is public, and they
 * are the answers). scripts/buildCruzaPuzzles.ts turns the private list into
 * the loading file.
 */

import { CRUZA_GRID, checkPuzzle, layoutCrossword, normalizeAnswer } from "./layout";
import type { CruzaPuzzle } from "./types";

export interface SourcePuzzle {
  slug: string;
  title: string;
  /** [answer, clue] */
  words: [string, string][];
}

export interface BuiltPuzzle {
  slug: string;
  puzzle: Omit<CruzaPuzzle, "id">;
  /** Words that did not fit. */
  left: string[];
}

export function parseSource(text: string): SourcePuzzle[] {
  const list = JSON.parse(text) as SourcePuzzle[];
  if (!Array.isArray(list)) throw new Error("the source must be a list");
  const slugs = new Set<string>();
  for (const one of list) {
    if (!/^[a-z0-9-]{1,60}$/.test(one.slug) || slugs.has(one.slug)) throw new Error(`slug: ${one.slug}`);
    slugs.add(one.slug);
    if (!one.title || !Array.isArray(one.words) || one.words.some((w) => !Array.isArray(w) || w.length !== 2)) {
      throw new Error(`puzzle: ${one.slug}`);
    }
  }
  return list;
}

/** The same numbers every time for the same name, so a crossword is rebuilt as it was. */
export function seededRandom(seed: string): () => number {
  let state = 2166136261;
  for (const ch of seed) state = Math.imul(state ^ ch.codePointAt(0)!, 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildPuzzle(source: SourcePuzzle, minWords = 8): BuiltPuzzle {
  const entries = source.words.map(([answer, clue]) => ({ answer: normalizeAnswer(answer), clue: clue.trim() }));
  const { rows, cols, words, left } = layoutCrossword(entries, seededRandom(source.slug));
  const puzzle = { title: source.title, rows, cols, words };
  const problems = checkPuzzle(puzzle);
  if (words.length < minWords) problems.push(`only ${words.length} words fit`);
  if (problems.length) throw new Error(`${source.slug}: ${problems.join(", ")}`);
  return { slug: source.slug, puzzle, left: left.map((entry) => entry.answer) };
}

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** Paste after the migration. Loading it again changes nothing already there. */
export function loadSql(built: BuiltPuzzle[]): string {
  const rows = built.map(({ slug, puzzle }) => {
    const words = JSON.stringify(puzzle.words);
    if (words.includes("$cruza$")) throw new Error(`${slug}: a clue cannot be quoted`);
    return `  (${quote(slug)}, ${quote(puzzle.title)}, ${puzzle.rows}, ${puzzle.cols}, $cruza$${words}$cruza$::jsonb)`;
  });
  return [
    "-- URBANO Cruza: crosswords. Paste into the Supabase SQL editor AFTER the migration.",
    "-- Safe to paste again: a crossword that is already there is not touched.",
    "insert into public.cruza_puzzles (slug, title, grid_rows, grid_cols, words) values",
    rows.join(",\n"),
    "on conflict (slug) do nothing;",
    "",
    "select count(*) as crucigramas from public.cruza_puzzles where active;",
    "",
  ].join("\n");
}

/** The solved grid as text, to read it over. */
export function drawGrid(puzzle: Omit<CruzaPuzzle, "id">): string {
  const grid = Array.from({ length: puzzle.rows }, () => Array<string>(puzzle.cols).fill("·"));
  for (const word of puzzle.words) {
    [...word.answer].forEach((letter, i) => {
      grid[word.row + (word.dir === "V" ? i : 0)][word.col + (word.dir === "H" ? i : 0)] = letter;
    });
  }
  return grid.map((row) => row.join(" ")).join("\n");
}

export const CRUZA_LIMITS = CRUZA_GRID;
