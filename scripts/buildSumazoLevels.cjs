/**
 * Builds the level list of URBANO Sumazo for one player.
 *
 *   node scripts/buildSumazoLevels.cjs
 *
 * A level is a deal (named by its seed), a number to reach and a limit of moves. `knownMinimumMoves` is the fewest moves a
 * computer search found for that deal: the star asks for that or better. It is not proven to be the very fewest.
 *
 * APPEND-ONLY, like buildPuzzleLevels.cjs: a level already in public/niveles/sumazo.json is never rewritten, because players
 * keep their progress under its scenarioId. To add levels, extend TIERS and run this again. Replacing published levels takes
 * a new id prefix (and deleting both files).
 *
 * It writes:
 *   public/niveles/sumazo.json                  the levels, read by the server and by the page
 *   __tests__/fixtures/sumazoSolutions.json     the moves found for each level, replayed by the tests against the server's rules
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { fork } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT = {
  levels: path.join(ROOT, "public/niveles/sumazo.json"),
  solutions: path.join(ROOT, "__tests__/fixtures/sumazoSolutions.json"),
};

/**
 * [how many levels, number to reach, moves the search needs (first to last), limit as a multiple of that (first to last),
 * search width]. A player who only ever joins the biggest numbers almost never reaches the goal within these limits.
 */
const TIERS = [
  { count: 2, goal: 16, par: [4, 6], slack: [2, 2], width: 600, tries: 40 },
  { count: 6, goal: 32, par: [8, 14], slack: [1.9, 1.7], width: 1000, tries: 30 },
  { count: 12, goal: 64, par: [24, 34], slack: [1.8, 1.6], width: 1500, tries: 8 },
  { count: 20, goal: 128, par: [55, 85], slack: [1.7, 1.5], width: 1500, tries: 6 },
  { count: 20, goal: 256, par: [115, 150], slack: [1.6, 1.4], width: 1200, tries: 5 },
];

function specFor(number) {
  let first = 1;
  for (const tier of TIERS) {
    if (number < first + tier.count) {
      const at = tier.count === 1 ? 0 : (number - first) / (tier.count - 1);
      const between = ([a, b]) => a + (b - a) * at;
      return { goal: tier.goal, width: tier.width, tries: tier.tries, par: Math.round(between(tier.par)), slack: between(tier.slack) };
    }
    first += tier.count;
  }
  throw new Error("no plan for level " + number);
}
const TOTAL = TIERS.reduce((sum, tier) => sum + tier.count, 0);

// ---- the deal and the moves (the same as lib/sumazo/solo.ts and public/sumazo-solo.js) ----------------------------------

const SIZE = 5;
const CELLS = SIZE * SIZE;

function hash(seed, column, index) {
  let x = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(column + 1, 0xc2b2ae35) ^ Math.imul(index + 1, 0x27d4eb2f);
  x ^= x >>> 15; x = Math.imul(x, 0x2c1b3c6d); x ^= x >>> 12; x = Math.imul(x, 0x297a2d39); x ^= x >>> 15;
  return x >>> 0;
}
function value(seed, column, index) {
  const at = (hash(seed, column, index) / 4294967296) * 100;
  return at < 45 ? 1 : at < 80 ? 2 : 4;
}
const PAIRS = [];
for (let i = 0; i < CELLS; i++) {
  if (i % SIZE < SIZE - 1) PAIRS.push([i, i + 1], [i + 1, i]);
  if (i + SIZE < CELLS) PAIRS.push([i, i + SIZE], [i + SIZE, i]);
}
const hasPair = (cells) => PAIRS.some(([a, b]) => cells[a] === cells[b]);
function start(seed) {
  const board = (tryNumber) => Array.from({ length: CELLS }, (_, cell) => value(seed, SIZE, tryNumber * CELLS + cell));
  let cells = board(0);
  for (let tryNumber = 1; !hasPair(cells) && tryNumber < 100; tryNumber++) cells = board(tryNumber);
  return cells;
}

// A board in the search is one array: the 25 squares, then how many numbers each column has taken.
const WORTH = new Float64Array(4097); // a bigger number is worth more than the sum of its halves, so joining pays
for (let v = 1; v <= 4096; v *= 2) WORTH[v] = v * Math.sqrt(v);

/** The `keep`-th largest of `list` (which it reorders). */
function threshold(list, keep) {
  let lo = 0, hi = list.length - 1;
  const at = keep - 1;
  while (lo < hi) {
    const pivot = list[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (list[i] > pivot) i++;
      while (list[j] < pivot) j--;
      if (i <= j) { const t = list[i]; list[i++] = list[j]; list[j--] = t; }
    }
    if (at <= j) hi = j;
    else if (at >= i) lo = i;
    else break;
  }
  return list[at];
}

/** Beam search for the fewest moves to `goal`: keeps the `width` most promising boards at every depth. */
function solve(seed, goal, width, maxMoves) {
  const first = new Uint16Array(CELLS + SIZE);
  first.set(start(seed));
  if (first.some((v) => v >= goal)) return null;
  const from_ = PAIRS.map((p) => p[0]), to_ = PAIRS.map((p) => p[1]);
  const coming = Array.from({ length: SIZE }, () => []);
  const next = (column, index) => coming[column][index] || (coming[column][index] = value(seed, column, index));
  let beam = [{ board: first, parent: null, move: -1, score: 0 }];
  for (let depth = 1; depth <= maxMoves; depth++) {
    const seen = new Set();
    const children = [];
    for (const node of beam) {
      for (let m = 0; m < PAIRS.length; m++) {
        const from = from_[m], to = to_[m];
        if (node.board[from] !== node.board[to]) continue;
        const board = node.board.slice();
        const made = (board[to] *= 2);
        const column = from % SIZE;
        for (let at = from; at >= SIZE; at -= SIZE) board[at] = board[at - SIZE];
        board[column] = next(column, board[CELLS + column]++);
        if (made >= goal) {
          const moves = [PAIRS[m]];
          for (let n = node; n.parent; n = n.parent) moves.unshift(PAIRS[n.move]);
          return moves.map((p) => p.slice());
        }
        let a = 0, b = 0;
        for (let i = 0; i < CELLS + SIZE; i++) {
          a = (Math.imul(a, 31) + board[i]) | 0;
          b = (Math.imul(b, 1000003) ^ board[i]) | 0;
        }
        const key = (a >>> 0) * 2097152 + (b >>> 11);
        if (seen.has(key)) continue;
        seen.add(key);
        let score = 0, pairs = 0;
        for (let i = 0; i < CELLS; i++) {
          const v = board[i];
          score += WORTH[v];
          if (i % SIZE < SIZE - 1 && v === board[i + 1]) pairs++;
          if (i + SIZE < CELLS && v === board[i + SIZE]) pairs++;
        }
        if (!pairs) continue; // a dead end
        children.push({ board, parent: node, move: m, score: score + Math.min(pairs, 8) * goal * 0.15 });
      }
    }
    if (!children.length) return null;
    if (children.length <= width) beam = children;
    else {
      const least = threshold(children.map((c) => c.score), width);
      beam = [];
      for (const child of children) if (child.score >= least && beam.length < width) beam.push(child);
    }
  }
  return null;
}

/**
 * A deal for slot `slot` whose search result is close to what the plan asks for: the first within a twentieth, or the closest
 * of the tier's tries. The slot numbers the search, so the same plan always gives the same deals.
 */
function buildSlot(slot) {
  const spec = specFor(slot);
  const tolerance = Math.max(1, Math.round(spec.par * 0.05));
  let best = null;
  for (let attempt = 0; attempt < 400 && (attempt < spec.tries || !best); attempt++) {
    const seed = (Math.imul(slot, 1000003) + attempt * 7919) >>> 0;
    const solution = solve(seed, spec.goal, spec.width, Math.ceil(spec.par * 1.3));
    if (!solution) continue;
    if (!best || Math.abs(solution.length - spec.par) < Math.abs(best.solution.length - spec.par)) best = { seed, solution };
    if (Math.abs(solution.length - spec.par) <= tolerance) break;
  }
  if (!best) throw new Error(`no deal for slot ${slot}: ${JSON.stringify(spec)}`);
  return best;
}

/** The levels of one tier go from the shortest search result to the longest; the limit is set by the level's final place. */
function levelsFrom(slots, firstNumber) {
  return slots
    .slice()
    .sort((a, b) => a.solution.length - b.solution.length || a.slot - b.slot)
    .map(({ seed, solution }, i) => {
      const number = firstNumber + i;
      const { goal, slack } = specFor(number);
      return {
        level: {
          scenarioId: "sumazo-" + String(number).padStart(3, "0"),
          scenarioVersion: 1,
          seed,
          goal,
          limit: Math.ceil(solution.length * slack),
          knownMinimumMoves: solution.length,
        },
        solution,
      };
    });
}

// ---- write ---------------------------------------------------------------------------------------------------------------

const read = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = Array.isArray(value)
    ? "[\n" + value.map((v) => JSON.stringify(v)).join(",\n") + "\n]\n"
    : "{\n" + Object.keys(value).map((k) => JSON.stringify(k) + ":" + JSON.stringify(value[k])).join(",\n") + "\n}\n";
  fs.writeFileSync(file, body);
}

/** Slots depend only on their own number, so the missing ones are shared out over a few processes. */
function main() {
  const levels = read(OUT.levels, []);
  const solutions = read(OUT.solutions, {});
  const missing = [];
  for (let number = levels.length + 1; number <= TOTAL; number++) missing.push(number);
  if (!missing.length) return console.log(`sumazo: ${levels.length} levels, nothing to add`);
  const workers = Math.min(6, missing.length);
  const built = new Map();
  let running = workers;
  for (let w = 0; w < workers; w++) {
    const child = fork(__filename, ["worker", ...missing.filter((_, i) => i % workers === w).map(String)]);
    child.on("message", (result) => {
      built.set(result.slot, result);
      console.log(`slot ${result.slot}: found ${result.solution.length} moves (${result.ms} ms)`);
    });
    child.on("exit", (code) => {
      if (code) process.exitCode = 1;
      if (--running) return;
      if (missing.some((number) => !built.has(number))) return console.log("sumazo: a level is missing; nothing written");
      let first = 1;
      for (const tier of TIERS) {
        const slots = missing.filter((number) => number >= first && number < first + tier.count).map((number) => built.get(number));
        for (const { level, solution } of levelsFrom(slots, Math.max(first, levels.length + 1))) {
          levels.push(level);
          solutions[level.scenarioId] = solution;
        }
        first += tier.count;
      }
      write(OUT.levels, levels);
      write(OUT.solutions, solutions);
      console.log(`sumazo: ${levels.length} levels`);
    });
  }
}

module.exports = { solve, start, value, buildSlot, levelsFrom };
if (require.main === module) {
  if (process.argv[2] !== "worker") main();
  else {
    for (const slot of process.argv.slice(3).map(Number)) {
      const began = Date.now();
      const result = buildSlot(slot);
      process.send({ slot, ms: Date.now() - began, ...result });
    }
  }
}
