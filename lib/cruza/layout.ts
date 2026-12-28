/**
 * Makes a crossword out of a list of words, and checks that one is sound.
 *
 * The server never lays a crossword out: the content tool (lib/cruza/puzzleFile)
 * does it once, and what it writes is loaded into the database.
 */

import { wordCells } from "./rules";
import type { CruzaDirection, CruzaPuzzle, CruzaWord } from "./types";

/** What fits on a phone. The database checks the size too. */
export const CRUZA_GRID = { minSide: 3, maxRows: 10, maxCols: 9, maxClue: 70, maxTitle: 60 } as const;

export interface LayoutEntry {
  answer: string;
  clue: string;
}

export interface Layout {
  rows: number;
  cols: number;
  /** In reading order. */
  words: CruzaWord[];
  /** What did not fit. */
  left: LayoutEntry[];
}

/** Upper case without accents; the Ñ stays a letter of its own. */
export function normalizeAnswer(raw: string): string {
  return raw
    .trim()
    .normalize("NFC")
    .toUpperCase()
    .replace(/Ñ/g, "\u0000")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0000/g, "Ñ");
}

interface Square {
  letter: string;
  H: boolean;
  V: boolean;
}

interface Placed extends LayoutEntry {
  row: number;
  col: number;
  dir: CruzaDirection;
}

interface Board {
  squares: Map<string, Square>;
  placed: Placed[];
  top: number;
  bottom: number;
  left: number;
  right: number;
  crossings: number;
}

const key = (row: number, col: number) => `${row},${col}`;

/** How many words this one would cross there, or 0 if it cannot go there. */
function crossingsAt(board: Board, answer: string, row: number, col: number, dir: CruzaDirection): number {
  const down = dir === "V" ? 1 : 0;
  const along = dir === "H" ? 1 : 0;
  const length = answer.length;
  const has = (r: number, c: number) => board.squares.has(key(r, c));

  if (has(row - down, col - along) || has(row + down * length, col + along * length)) return 0;

  const height = Math.max(board.bottom, row + down * (length - 1)) - Math.min(board.top, row) + 1;
  const width = Math.max(board.right, col + along * (length - 1)) - Math.min(board.left, col) + 1;
  if (height > CRUZA_GRID.maxRows || width > CRUZA_GRID.maxCols) return 0;

  let crossings = 0;
  for (let i = 0; i < length; i++) {
    const r = row + down * i;
    const c = col + along * i;
    const square = board.squares.get(key(r, c));
    if (square) {
      if (square.letter !== answer[i] || square[dir]) return 0;
      crossings += 1;
    } else if (has(r + along, c + down) || has(r - along, c - down)) {
      return 0; // it would touch a word beside it
    }
  }
  return crossings < length ? crossings : 0;
}

function put(board: Board, entry: LayoutEntry, row: number, col: number, dir: CruzaDirection, crossings: number): void {
  const down = dir === "V" ? 1 : 0;
  const along = dir === "H" ? 1 : 0;
  for (let i = 0; i < entry.answer.length; i++) {
    const at = key(row + down * i, col + along * i);
    const square = board.squares.get(at) ?? { letter: entry.answer[i], H: false, V: false };
    square[dir] = true;
    board.squares.set(at, square);
  }
  board.top = Math.min(board.top, row);
  board.left = Math.min(board.left, col);
  board.bottom = Math.max(board.bottom, row + down * (entry.answer.length - 1));
  board.right = Math.max(board.right, col + along * (entry.answer.length - 1));
  board.crossings += crossings;
  board.placed.push({ ...entry, row, col, dir });
}

/** The best place for a word on the board: most crossings, then least growth. */
function placeOne(board: Board, entry: LayoutEntry, random: () => number): boolean {
  const area = (board.bottom - board.top + 1) * (board.right - board.left + 1);
  let best: { row: number; col: number; dir: CruzaDirection; crossings: number; score: number } | null = null;
  for (const [at, square] of board.squares) {
    if (square.H && square.V) continue;
    const dir: CruzaDirection = square.H ? "V" : "H";
    const [r, c] = at.split(",").map(Number);
    for (let i = 0; i < entry.answer.length; i++) {
      if (entry.answer[i] !== square.letter) continue;
      const row = dir === "V" ? r - i : r;
      const col = dir === "H" ? c - i : c;
      const crossings = crossingsAt(board, entry.answer, row, col, dir);
      if (!crossings) continue;
      const height = Math.max(board.bottom, dir === "V" ? row + entry.answer.length - 1 : row) - Math.min(board.top, row) + 1;
      const width = Math.max(board.right, dir === "H" ? col + entry.answer.length - 1 : col) - Math.min(board.left, col) + 1;
      const score = crossings * 40 - (height * width - area) + random() * 20;
      if (!best || score > best.score) best = { row, col, dir, crossings, score };
    }
  }
  if (!best) return false;
  put(board, entry, best.row, best.col, best.dir, best.crossings);
  return true;
}

function attempt(entries: LayoutEntry[], random: () => number): Board {
  const order = entries
    .map((entry) => ({ entry, weight: entry.answer.length + random() * 4 }))
    .sort((a, b) => b.weight - a.weight)
    .map((one) => one.entry);
  const board: Board = { squares: new Map(), placed: [], top: 0, bottom: 0, left: 0, right: 0, crossings: 0 };
  const first = order.shift()!;
  const dir: CruzaDirection = first.answer.length > CRUZA_GRID.maxCols || random() < 0.5 ? "V" : "H";
  put(board, first, 0, 0, dir, 0);

  let waiting = order;
  for (let progress = true; progress && waiting.length; ) {
    const before = waiting.length;
    waiting = waiting.filter((entry) => !placeOne(board, entry, random));
    progress = waiting.length < before;
  }
  return board;
}

/** The fullest, most crossed and smallest of many tries. */
export function layoutCrossword(entries: LayoutEntry[], random: () => number, attempts = 2500): Layout {
  let best: Board | null = null;
  let bestScore = -Infinity;
  for (let i = 0; i < attempts; i++) {
    const board = attempt(entries, random);
    const area = (board.bottom - board.top + 1) * (board.right - board.left + 1);
    const score = board.placed.length * 1000 + board.crossings * 30 - area;
    if (score > bestScore) {
      best = board;
      bestScore = score;
    }
  }
  const board = best!;
  const words = board.placed
    .map((w) => ({ answer: w.answer, clue: w.clue, row: w.row - board.top, col: w.col - board.left, dir: w.dir }))
    .sort((a, b) => a.row - b.row || a.col - b.col || a.dir.localeCompare(b.dir));
  return {
    rows: board.bottom - board.top + 1,
    cols: board.right - board.left + 1,
    words,
    left: entries.filter((entry) => !words.some((w) => w.answer === entry.answer)),
  };
}

/** A clue that says its own answer. */
function givesAway(clue: string, answer: string): boolean {
  return normalizeAnswer(clue)
    .split(/[^A-ZÑ]+/)
    .some((token) => token === answer || (answer.length >= 4 && token.startsWith(answer)));
}

/** Everything wrong with a crossword; an empty list when it is sound. */
export function checkPuzzle(puzzle: Omit<CruzaPuzzle, "id">): string[] {
  const { rows, cols, words, title } = puzzle;
  const problems: string[] = [];
  if (!title.trim() || title.length > CRUZA_GRID.maxTitle) problems.push("title");
  if (!(rows >= CRUZA_GRID.minSide && rows <= CRUZA_GRID.maxRows)) problems.push(`rows ${rows}`);
  if (!(cols >= CRUZA_GRID.minSide && cols <= CRUZA_GRID.maxCols)) problems.push(`cols ${cols}`);
  if (words.length < 2 || words.length > 40) problems.push("number of words");

  const squares = new Map<number, { letter: string; H: boolean; V: boolean }>();
  const seen = new Set<string>();
  for (const word of words) {
    const name = word.answer;
    if (!/^[A-ZÑ]{2,10}$/.test(name)) problems.push(`answer ${name}`);
    if (seen.has(name)) problems.push(`repeated ${name}`);
    seen.add(name);
    if (!word.clue.trim() || word.clue.length > CRUZA_GRID.maxClue) problems.push(`clue of ${name}`);
    if (givesAway(word.clue, name)) problems.push(`clue gives away ${name}`);
    if (word.dir !== "H" && word.dir !== "V") problems.push(`direction of ${name}`);
    const lastRow = word.row + (word.dir === "V" ? name.length - 1 : 0);
    const lastCol = word.col + (word.dir === "H" ? name.length - 1 : 0);
    if (word.row < 0 || word.col < 0 || lastRow >= rows || lastCol >= cols) {
      problems.push(`outside the grid ${name}`);
      continue;
    }
    wordCells(puzzle, word).forEach((cell, i) => {
      const square = squares.get(cell) ?? { letter: name[i], H: false, V: false };
      if (square.letter !== name[i]) problems.push(`crossing letters differ at ${name}`);
      if (square[word.dir]) problems.push(`two words over each other at ${name}`);
      square[word.dir] = true;
      squares.set(cell, square);
    });
  }
  if (problems.length) return problems;

  // Every run of two letters or more, across and down, has to be a word of the list.
  const listed = new Set(words.map((w) => `${w.dir}:${w.row * cols + w.col}:${w.answer}`));
  for (const dir of ["H", "V"] as const) {
    const lines = dir === "H" ? rows : cols;
    const length = dir === "H" ? cols : rows;
    for (let line = 0; line < lines; line++) {
      let start = 0;
      let run = "";
      for (let i = 0; i <= length; i++) {
        const cell = dir === "H" ? line * cols + i : i * cols + line;
        const square = i < length ? squares.get(cell) : undefined;
        if (square) {
          if (!run) start = dir === "H" ? line * cols + i : i * cols + line;
          run += square.letter;
        } else {
          if (run.length > 1 && !listed.has(`${dir}:${start}:${run}`)) problems.push(`stray word ${run}`);
          run = "";
        }
      }
    }
  }

  // All words hang together.
  const cellsOf = words.map((word) => new Set(wordCells(puzzle, word)));
  const reached = new Set([0]);
  const queue = [0];
  while (queue.length) {
    const from = cellsOf[queue.pop()!];
    cellsOf.forEach((cells, i) => {
      if (!reached.has(i) && [...cells].some((cell) => from.has(cell))) {
        reached.add(i);
        queue.push(i);
      }
    });
  }
  if (reached.size !== words.length) problems.push("some words are apart from the rest");
  return problems;
}
