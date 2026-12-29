// URBANO Sudoku: builds public/niveles/sudoku.json, 60 levels that get harder.
//
// Every level has exactly one solution and can be finished by logic, without guessing. What makes it hard is the hardest
// technique a person needs, and the list goes up in five tiers (a short easy one, then longer ones):
//   easy    only "this number can only go here" in a box, row or column, with many numbers given
//   medium  also cells where only one number is left, with fewer numbers given
//   hard    also candidates locked in a line or box, or a naked pair
//   expert  also a hidden pair or a triple
//   master  also an X-wing, an XY-wing or a swordfish
// Seeded, so the same command writes the same file:   node scripts/buildSudokuLevels.cjs
"use strict";

const { writeFileSync } = require("node:fs");
const path = require("node:path");

const CELLS = 81;
const rowOf = (i) => Math.floor(i / 9);
const colOf = (i) => i % 9;
const boxOf = (i) => 3 * Math.floor(i / 27) + Math.floor((i % 9) / 3);
const bit = (d) => 1 << (d - 1);

const ROWS = [], COLS = [], BOXES = [];
for (let u = 0; u < 9; u++) {
  ROWS.push([...Array(CELLS).keys()].filter((i) => rowOf(i) === u));
  COLS.push([...Array(CELLS).keys()].filter((i) => colOf(i) === u));
  BOXES.push([...Array(CELLS).keys()].filter((i) => boxOf(i) === u));
}
const UNITS = [...ROWS, ...COLS, ...BOXES];
const PEERS = [...Array(CELLS).keys()].map((i) =>
  [...Array(CELLS).keys()].filter((j) => j !== i && (rowOf(j) === rowOf(i) || colOf(j) === colOf(i) || boxOf(j) === boxOf(i))));
const COUNT = [...Array(512).keys()].map((mask) => mask.toString(2).split("1").length - 1);
const DIGITS = [...Array(512).keys()].map((mask) => [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => mask & bit(d)));

/** A small seeded generator, so the list can be built again exactly. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(list, next) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/**
 * Fills the empty cells (0) of `values` in place, stopping at `limit` solutions; returns how many it found. With `next`, the
 * numbers are tried in a random order and `values` is left holding the first solution.
 */
function search(values, limit, next) {
  const rows = new Array(9).fill(0), cols = new Array(9).fill(0), boxes = new Array(9).fill(0);
  const empty = [];
  for (let i = 0; i < CELLS; i++) {
    const d = values[i];
    if (!d) { empty.push(i); continue; }
    if ((rows[rowOf(i)] | cols[colOf(i)] | boxes[boxOf(i)]) & bit(d)) return 0;
    rows[rowOf(i)] |= bit(d); cols[colOf(i)] |= bit(d); boxes[boxOf(i)] |= bit(d);
  }
  let found = 0;
  const go = (at) => {
    if (at === empty.length) return ++found >= limit;
    let best = at, bestMask = 0, bestCount = 10;
    for (let k = at; k < empty.length; k++) {
      const i = empty[k];
      const mask = 511 & ~(rows[rowOf(i)] | cols[colOf(i)] | boxes[boxOf(i)]);
      if (COUNT[mask] < bestCount) { best = k; bestMask = mask; bestCount = COUNT[mask]; if (bestCount < 2) break; }
    }
    [empty[at], empty[best]] = [empty[best], empty[at]];
    const i = empty[at];
    const options = next ? shuffle(DIGITS[bestMask].slice(), next) : DIGITS[bestMask];
    for (const d of options) {
      values[i] = d;
      rows[rowOf(i)] |= bit(d); cols[colOf(i)] |= bit(d); boxes[boxOf(i)] |= bit(d);
      const stop = go(at + 1);
      rows[rowOf(i)] &= ~bit(d); cols[colOf(i)] &= ~bit(d); boxes[boxOf(i)] &= ~bit(d);
      if (stop && next) return true; // keep the filled grid
      values[i] = 0;
      if (stop) return true;
    }
    return false;
  };
  go(0);
  return found;
}
const countSolutions = (values, limit = 2) => search(values.slice(), limit);

/** A full solved grid. */
function solvedGrid(next) {
  const values = new Array(CELLS).fill(0);
  search(values, 1, next);
  return values;
}

/** Takes numbers away, two at a time and symmetrically, while the solution stays the only one, down to `target` given. */
function makePuzzle(next, target = 0) {
  const solution = solvedGrid(next);
  const puzzle = solution.slice();
  let given = CELLS;
  for (const i of shuffle([...Array(41).keys()], next)) {
    const pair = i === 40 ? [40] : [i, 80 - i];
    if (given - pair.length < target) continue;
    const kept = pair.map((c) => puzzle[c]);
    pair.forEach((c) => { puzzle[c] = 0; });
    if (countSolutions(puzzle) === 1) given -= pair.length;
    else pair.forEach((c, k) => { puzzle[c] = kept[k]; });
    if (given === target) break;
  }
  return { puzzle, solution, givens: given };
}

// ---- solving like a person -------------------------------------------------------------------------------------------

function combinations(list, size) {
  if (size === 0) return [[]];
  const out = [];
  for (let i = 0; i <= list.length - size; i++) for (const rest of combinations(list.slice(i + 1), size - 1)) out.push([list[i], ...rest]);
  return out;
}

function board(puzzle) {
  const values = puzzle.slice();
  const cand = values.map((d, i) => (d ? 0 : PEERS[i].reduce((mask, p) => (values[p] ? mask & ~bit(values[p]) : mask), 511)));
  return {
    values,
    cand,
    place(i, d) {
      values[i] = d;
      cand[i] = 0;
      for (const p of PEERS[i]) cand[p] &= ~bit(d);
    },
    /** Removes `mask` from the candidates of `cells`; true when something was there to remove. */
    drop(cells, mask) {
      let changed = false;
      for (const i of cells) if (cand[i] & mask) { cand[i] &= ~mask; changed = true; }
      return changed;
    },
  };
}

function hiddenSingle(b, units) {
  for (const unit of units) {
    for (let d = 1; d <= 9; d++) {
      let at = -1, seen = 0;
      for (const i of unit) if (b.cand[i] & bit(d)) { at = i; seen++; }
      if (seen === 1) { b.place(at, d); return true; }
    }
  }
  return false;
}
function nakedSingle(b) {
  for (let i = 0; i < CELLS; i++) if (COUNT[b.cand[i]] === 1) { b.place(i, DIGITS[b.cand[i]][0]); return true; }
  return false;
}
function locked(b) {
  for (let d = 1; d <= 9; d++) {
    for (const box of BOXES) {
      const at = box.filter((i) => b.cand[i] & bit(d));
      if (at.length < 2) continue;
      for (const [of, lines] of [[rowOf, ROWS], [colOf, COLS]]) {
        const line = of(at[0]);
        if (at.every((i) => of(i) === line) && b.drop(lines[line].filter((i) => !box.includes(i)), bit(d))) return true;
      }
    }
    for (const line of [...ROWS, ...COLS]) {
      const at = line.filter((i) => b.cand[i] & bit(d));
      if (at.length < 2) continue;
      const box = boxOf(at[0]);
      if (at.every((i) => boxOf(i) === box) && b.drop(BOXES[box].filter((i) => !line.includes(i)), bit(d))) return true;
    }
  }
  return false;
}
function nakedSubset(b, size) {
  for (const unit of UNITS) {
    const open = unit.filter((i) => b.cand[i]);
    for (const set of combinations(open.filter((i) => COUNT[b.cand[i]] <= size), size)) {
      const mask = set.reduce((all, i) => all | b.cand[i], 0);
      if (COUNT[mask] === size && b.drop(open.filter((i) => !set.includes(i)), mask)) return true;
    }
  }
  return false;
}
function hiddenSubset(b, size) {
  for (const unit of UNITS) {
    const places = (d) => unit.filter((i) => b.cand[i] & bit(d));
    const free = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((d) => places(d).length >= 1 && places(d).length <= size);
    for (const set of combinations(free, size)) {
      const at = [...new Set(set.flatMap(places))];
      const mask = set.reduce((all, d) => all | bit(d), 0);
      if (at.length === size && b.drop(at, 511 & ~mask)) return true;
    }
  }
  return false;
}
/** X-wing (two lines) and swordfish (three): a number confined to the same few crossing lines leaves the rest of them. */
function fish(b, size) {
  for (let d = 1; d <= 9; d++) {
    for (const [lines, crossOf, cross] of [[ROWS, colOf, COLS], [COLS, rowOf, ROWS]]) {
      const spots = lines.map((line) => line.filter((i) => b.cand[i] & bit(d)));
      const usable = [...Array(9).keys()].filter((n) => spots[n].length >= 2 && spots[n].length <= size);
      for (const set of combinations(usable, size)) {
        const across = [...new Set(set.flatMap((n) => spots[n].map(crossOf)))];
        if (across.length !== size) continue;
        const elsewhere = across.flatMap((c) => cross[c]).filter((i) => !set.some((n) => lines[n].includes(i)));
        if (b.drop(elsewhere, bit(d))) return true;
      }
    }
  }
  return false;
}
function xyWing(b) {
  const two = [...Array(CELLS).keys()].filter((i) => COUNT[b.cand[i]] === 2);
  for (const pivot of two) {
    const near = two.filter((i) => PEERS[pivot].includes(i) && COUNT[b.cand[i] & b.cand[pivot]] === 1);
    for (const [one, other] of combinations(near, 2)) {
      const z = b.cand[one] & ~b.cand[pivot];
      if (z !== (b.cand[other] & ~b.cand[pivot]) || (b.cand[one] & b.cand[pivot]) === (b.cand[other] & b.cand[pivot])) continue;
      if (b.drop(PEERS[one].filter((i) => i !== pivot && i !== other && PEERS[other].includes(i)), z)) return true;
    }
  }
  return false;
}

/** From the easiest to spot to the hardest: [name, weight, step]. */
const TECHNIQUES = [
  ["hiddenInBox", 1, (b) => hiddenSingle(b, BOXES)],
  ["hiddenInLine", 2, (b) => hiddenSingle(b, [...ROWS, ...COLS])],
  ["nakedSingle", 3, nakedSingle],
  ["locked", 12, locked],
  ["nakedPair", 16, (b) => nakedSubset(b, 2)],
  ["hiddenPair", 24, (b) => hiddenSubset(b, 2)],
  ["nakedTriple", 30, (b) => nakedSubset(b, 3)],
  ["hiddenTriple", 40, (b) => hiddenSubset(b, 3)],
  ["xWing", 60, (b) => fish(b, 2)],
  ["xyWing", 70, xyWing],
  ["swordfish", 90, (b) => fish(b, 3)],
];
const TIERS = ["easy", "medium", "hard", "expert", "master"];
const tierOfTechnique = [0, 0, 1, 2, 2, 3, 3, 3, 4, 4, 4];

/**
 * Solves `puzzle` as a person would, always taking the easiest step there is. Returns how hard it was, or null when the steps
 * run out and only guessing would go on.
 */
function grade(puzzle) {
  const b = board(puzzle);
  const uses = {};
  let hardest = 0, score = 0;
  while (b.values.includes(0)) {
    const at = TECHNIQUES.findIndex(([, , step]) => step(b));
    if (at < 0) return null;
    const [name, weight] = TECHNIQUES[at];
    uses[name] = (uses[name] || 0) + 1;
    hardest = Math.max(hardest, at);
    score += weight;
  }
  return { tier: TIERS[tierOfTechnique[hardest]], hardest: TECHNIQUES[hardest][0], score: score + (CELLS - puzzle.filter(Boolean).length), uses, solution: b.values };
}

// ---- the list ----------------------------------------------------------------------------------------------------------

const SIZES = { easy: 6, medium: 10, hard: 16, expert: 14, master: 14 };
// Finishing within this wins the first star: a first guess per tier, to be adjusted by how long people really take.
const STAR_SECONDS = { easy: 8 * 60, medium: 12 * 60, hard: 18 * 60, expert: 25 * 60, master: 35 * 60 };
// How many numbers the easy and medium levels start with; the other tiers have as few as their puzzle allows.
const GIVENS = {
  easy: [38, 37, 36, 35, 34, 33],
  medium: [32, 31, 30, 30, 29, 29, 28, 28, 27, 26],
};
const POOL = 24000; // puzzles with as few numbers as they allow, sorted into the three upper tiers

function build(seed = 20261228) {
  const next = random(seed);
  const chosen = { easy: [], medium: [], hard: [], expert: [], master: [] };

  for (const tier of ["easy", "medium"]) {
    for (const givens of GIVENS[tier]) {
      for (let tries = 0; ; tries++) {
        if (tries > 4000) throw new Error(`no ${tier} puzzle with ${givens} numbers`);
        const made = makePuzzle(next, givens);
        if (made.givens !== givens) continue;
        const result = grade(made.puzzle);
        if (!result || result.tier !== tier) continue;
        chosen[tier].push({ ...made, ...result });
        break;
      }
    }
  }

  const pool = { hard: [], expert: [], master: [] };
  for (let n = 0; n < POOL; n++) {
    const made = makePuzzle(next);
    const result = grade(made.puzzle);
    if (result && pool[result.tier]) pool[result.tier].push({ ...made, ...result });
  }
  for (const tier of ["hard", "expert", "master"]) {
    const found = pool[tier].sort((a, b) => a.score - b.score);
    const size = SIZES[tier];
    if (found.length < size) throw new Error(`only ${found.length} ${tier} puzzles; raise POOL`);
    // Spread over the tier, from its gentler end to its hard one, without its strangest few at the very ends.
    for (let i = 0; i < size; i++) chosen[tier].push(found[Math.round((0.08 + (0.87 * i) / (size - 1)) * (found.length - 1))]);
  }

  const levels = TIERS.flatMap((tier) => chosen[tier].sort((a, b) => a.score - b.score));
  return {
    levels: levels.map((made, i) => ({
      scenarioId: `sudoku-${String(i + 1).padStart(3, "0")}`,
      scenarioVersion: 1,
      tier: made.tier,
      puzzle: made.puzzle.join(""),
      solution: made.solution.join(""),
      starSeconds: STAR_SECONDS[made.tier],
      // What a solve is saved as: 1 two stars, 2 one, 3 none. 1 is the best there is.
      knownMinimumMoves: 1,
    })),
    report: levels.map((made, i) => `${i + 1} ${made.tier} givens=${made.givens} hardest=${made.hardest} score=${made.score}`),
    found: Object.fromEntries(Object.entries(pool).map(([tier, list]) => [tier, list.length])),
  };
}

module.exports = { board, build, grade, TECHNIQUES, TIERS, SIZES, STAR_SECONDS };

if (require.main === module) {
  const { levels, report, found } = build();
  const file = path.join(__dirname, "..", "public", "niveles", "sudoku.json");
  writeFileSync(file, "[\n" + levels.map((level) => JSON.stringify(level)).join(",\n") + "\n]\n");
  console.log(report.join("\n"));
  console.log("pool:", JSON.stringify(found));
}
