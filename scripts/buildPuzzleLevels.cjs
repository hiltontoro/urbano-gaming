/**
 * Builds the level lists of URBANO Towers and URBANO Rutas.
 *
 *   node scripts/buildPuzzleLevels.cjs
 *
 * APPEND-ONLY. A level that already exists in public/niveles/*.json is never rewritten: players keep their progress under its
 * scenarioId, and old attempts are replayed against it. To add levels, add entries to the plans below and run this again.
 * Replacing levels that were already published takes a new ID_GENERATION (and deleting the three files), so that nobody's
 * progress or stars carry over to a different puzzle. v2 is the steeper curve that followed the first day of play.
 *
 * It writes:
 *   public/niveles/towers.json, public/niveles/rutas.json    the levels, read by the server and by the pages
 *   __tests__/fixtures/rutasSolutions.json                   one shortest solution per Rutas level, replayed by the tests
 *                                                            against the server's own rules
 *
 * The levels are fixed data once written; nothing is generated while somebody plays.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const OUT = {
  towers: path.join(ROOT, "public/niveles/towers.json"),
  rutas: path.join(ROOT, "public/niveles/rutas.json"),
  solutions: path.join(ROOT, "__tests__/fixtures/rutasSolutions.json"),
};

/** A small seeded generator, so that a level number always yields the same level. */
function random(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
const between = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
function shuffled(rnd, list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// ---------------------------------------------------------------------------------------------------------------- Towers

const TOWER_IDS = ["T1", "T2", "T3"];

const ID_GENERATION = "v2";
const levelId = (game, number) => `${game}-${ID_GENERATION}-${String(number).padStart(3, "0")}`;

/**
 * [pieces, fewest moves] by level; "classic" is the whole stack on the first tower. Only the first few are gentle: the moves
 * about double every ten to twenty levels, up to the longest an eight-piece puzzle can be.
 */
const TOWERS_PLAN = [
  [3, 7, "classic"], [4, 9], [4, 12], [4, 15, "classic"], [5, 17], [5, 20], [5, 23], [5, 26], [5, 28], [5, 31, "classic"],
  [6, 33], [6, 36], [6, 39], [6, 42], [6, 45], [6, 48], [6, 51], [6, 55], [6, 59], [6, 63, "classic"],
  [7, 65], [7, 68], [7, 71], [7, 74], [7, 77], [7, 80], [7, 83], [7, 86], [7, 89], [7, 92],
  [7, 95], [7, 98], [7, 101], [7, 104], [7, 108], [7, 112], [7, 115], [7, 118], [7, 122], [7, 127, "classic"],
  [8, 130], [8, 135], [8, 140], [8, 145], [8, 150], [8, 155], [8, 160], [8, 166], [8, 172], [8, 178],
  [8, 185], [8, 190], [8, 196], [8, 202], [8, 209], [8, 216], [8, 224], [8, 232], [8, 242], [8, 255, "classic"],
];

/** A Towers position is which tower each piece is on: piece r (1 = smallest) is digit r-1 in base 3. */
function towerStacks(code, pieces) {
  const stacks = { T1: [], T2: [], T3: [] };
  for (let rank = pieces; rank >= 1; rank--) stacks[TOWER_IDS[Math.floor(code / 3 ** (rank - 1)) % 3]].push(rank);
  return stacks;
}

/** Fewest moves from every position to the whole stack on tower `goal` (moves reverse, so search outwards from the goal). */
function towerDistances(pieces, goal) {
  const size = 3 ** pieces;
  let start = 0;
  for (let r = 0; r < pieces; r++) start += goal * 3 ** r;
  const distance = new Array(size).fill(-1);
  distance[start] = 0;
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const code = queue[head];
    const top = [0, 0, 0]; // smallest piece on each tower, 0 = none
    for (let r = pieces; r >= 1; r--) top[Math.floor(code / 3 ** (r - 1)) % 3] = r;
    for (let from = 0; from < 3; from++) {
      if (!top[from]) continue;
      for (let to = 0; to < 3; to++) {
        if (to === from || (top[to] && top[to] < top[from])) continue;
        const next = code + (to - from) * 3 ** (top[from] - 1);
        if (distance[next] !== -1) continue;
        distance[next] = distance[code] + 1;
        queue.push(next);
      }
    }
  }
  return distance;
}

function buildTower(number, taken) {
  const [pieces, moves, classic] = TOWERS_PLAN[number - 1];
  const rnd = random(7001 + number * 7919);
  // The classic levels, and the first ones, finish on the third tower; later ones move the target around.
  const goals = classic || number <= 10 ? [2] : shuffled(rnd, [2, 1, 0]);
  for (const goal of goals) {
    const distance = towerDistances(pieces, goal);
    let codes = [];
    for (let code = 0; code < distance.length; code++) if (distance[code] === moves) codes.push(code);
    if (classic) codes = codes.filter((code) => code === 0);
    else {
      // A scattered start reads as a new puzzle: prefer positions that use two towers or more.
      const scattered = codes.filter((code) => Object.values(towerStacks(code, pieces)).filter((s) => s.length).length >= 2);
      if (scattered.length) codes = scattered;
    }
    codes = codes.filter((code) => !taken.has(`${code}:${pieces}:${goal}`));
    if (!codes.length) continue;
    const code = pick(rnd, codes);
    taken.add(`${code}:${pieces}:${goal}`);
    return {
      scenarioId: levelId("towers", number),
      scenarioVersion: 1,
      towerIds: TOWER_IDS,
      initialStacks: towerStacks(code, pieces),
      destinationTowerId: TOWER_IDS[goal],
      knownMinimumMoves: moves,
    };
  }
  throw new Error(`no Towers position for level ${number} (${pieces} pieces, ${moves} moves)`);
}

// ----------------------------------------------------------------------------------------------------------------- Rutas

const IDENTITIES = ["RUBY", "SAPPHIRE", "EMERALD", "AMBER", "AMETHYST", "TOPAZ"];
const EDGES = ["N", "S", "E", "W"];
const STEP = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
const SEARCH_LIMIT = 600000;

/** Fewest moves by level. Only the first few are gentle; every level asks at least as much as the one before. */
const RUTAS_MOVES = [
  2, 4, 6, 7, 8, 9, 10, 11, 12, 13,
  14, 14, 15, 15, 16, 17, 17, 18, 19, 20,
  20, 21, 21, 22, 23, 23, 24, 25, 26, 27,
  27, 28, 28, 29, 30, 30, 31, 32, 33, 34,
  34, 35, 36, 36, 37, 38, 39, 40, 41, 42,
  42, 43, 44, 45, 46, 47, 48, 50, 52, 55,
];

/**
 * The board a level is searched on. `moves`: fewest moves. `crowd`: how many of them go beyond what each piece would need
 * alone on the board, that is, how much the pieces get in each other's way. `keep`: walls that must matter.
 */
function rutasSpec(number) {
  const moves = RUTAS_MOVES[number - 1];
  if (!moves) throw new Error("no plan for Rutas level " + number);
  const size = number <= 3 ? 4 : number <= 20 ? 5 : number % 2 ? 5 : 6;
  // Five pieces leave less room to shuffle, so the longest levels go back to four.
  const pieces = number <= 3 ? 2 : number <= 10 ? 3 : number <= 45 && number % 3 === 0 && number > 20 ? 5 : 4;
  const share = number <= 10 ? 0.3 : 0.45;
  return {
    moves,
    crowd: Math.min(moves - pieces, Math.round(moves * share)),
    keep: number <= 3 ? 0 : number <= 20 ? 1 : 2,
    size,
    pieces,
    walls: number <= 3 ? [0, 4] : size === 5 ? (number <= 10 ? [1, 7] : [2, 9]) : [4, 12],
    long: number <= 3 ? 0 : 0.35,
  };
}

/** The squares a piece covers, as [col, row], with its top left corner at (col, row). */
function covered(col, row, piece) {
  const squares = [];
  for (let i = 0; i < piece.w; i++) for (let j = 0; j < piece.h; j++) squares.push([col + i, row + j]);
  return squares;
}

/**
 * A* search over the positions of the movable pieces, with the rules of lib/gaming/rutas/geometry.ts: one move slides one piece
 * any free distance in a straight line; a piece leaves only through gates of its own colour; walls never move. The lower bound is
 * the sum of what each piece would need if it were alone on the board (one move moves one piece, and the others only get in the
 * way), so the first way found is a shortest one. Returns { moves, alone } (and, on request, one solution), null when there is
 * no way out, or undefined when the board is too open to search within the limit.
 */
function solve(board, pieces, options) {
  const { size } = board;
  const cells = size * size;
  const gone = cells;
  const base = cells + 1;
  const wall = new Uint8Array(cells);
  for (const w of board.walls) wall[w] = 1;
  const gate = new Set(board.gates.map((g) => g.edge + g.position + g.identity));

  // For each piece, start square and direction: the squares covered after each step, until the edge or a wall stops it.
  const paths = pieces.map((piece) => {
    const table = [];
    for (let at = 0; at < cells; at++) {
      const col = at % size, row = Math.floor(at / size);
      const byDirection = [];
      for (const direction of EDGES) {
        const [dc, dr] = STEP[direction];
        const steps = [];
        if (covered(col, row, piece).every(([c, r]) => c < size && r < size)) {
          for (let d = 1; d <= size * 2 + 1; d++) {
            const inside = [];
            let blocked = false, outside = 0;
            for (const [c, r] of covered(col + dc * d, row + dr * d, piece)) {
              if (c >= 0 && c < size && r >= 0 && r < size) {
                if (wall[r * size + c]) blocked = true;
                inside.push(r * size + c);
              } else {
                outside++;
                if (!gate.has(direction + (dr ? c : r) + piece.identity)) blocked = true;
              }
            }
            if (blocked) break;
            if (!inside.length) { steps.push({ to: gone, inside, distance: d }); break; }
            steps.push({ to: outside ? -1 : (row + dr * d) * size + (col + dc * d), inside, distance: d });
          }
        }
        byDirection.push(steps);
      }
      table.push(byDirection);
    }
    return table;
  });

  // Fewest moves for each piece alone (walls only) from every square to the way out.
  const solo = paths.map((table) => {
    const into = Array.from({ length: cells + 1 }, () => []);
    for (let at = 0; at < cells; at++) for (const steps of table[at]) for (const step of steps) if (step.to !== -1) into[step.to].push(at);
    const distance = new Array(cells + 1).fill(Infinity);
    distance[gone] = 0;
    const queue = [gone];
    for (let head = 0; head < queue.length; head++) {
      for (const from of into[queue[head]]) {
        if (distance[from] !== Infinity) continue;
        distance[from] = distance[queue[head]] + 1;
        queue.push(from);
      }
    }
    return distance;
  });

  const weight = pieces.map((_, i) => base ** i);
  const start = pieces.reduce((sum, p, i) => sum + p.at * weight[i], 0);
  const goal = pieces.reduce((sum, _, i) => sum + gone * weight[i], 0);
  const alone = pieces.reduce((sum, p, i) => sum + solo[i][p.at], 0);
  if (alone === Infinity) return null;
  const best = new Map([[start, 0]]);
  const parents = options && options.solution ? new Map() : null;
  const buckets = []; // by moves so far plus the lower bound of what is left
  (buckets[alone] = []).push(start);
  const occupied = new Uint8Array(cells);
  const at = new Array(pieces.length);

  for (let f = alone; f < buckets.length; f++) {
    const bucket = buckets[f];
    while (bucket && bucket.length) {
      const state = bucket.pop();
      const g = best.get(state);
      let rest = state, left = 0;
      occupied.fill(0);
      for (let i = 0; i < pieces.length; i++) {
        at[i] = rest % base;
        rest = Math.floor(rest / base);
        left += solo[i][at[i]];
        if (at[i] === gone) continue;
        for (let w = 0; w < pieces[i].w; w++) for (let h = 0; h < pieces[i].h; h++) occupied[at[i] + h * size + w] = 1;
      }
      if (g + left !== f) continue; // reached again by a shorter way, and already handled
      if (state === goal) {
        if (!parents) return { moves: g, alone };
        const solution = [];
        for (let s = goal; parents.has(s); s = parents.get(s)[0]) {
          const [, piece, direction, distance] = parents.get(s);
          solution.unshift([pieces[piece].id, direction, distance]);
        }
        return { moves: g, alone, solution };
      }
      for (let i = 0; i < pieces.length; i++) {
        if (at[i] === gone) continue;
        const mine = [];
        for (let w = 0; w < pieces[i].w; w++) for (let h = 0; h < pieces[i].h; h++) mine.push(at[i] + h * size + w);
        for (const c of mine) occupied[c] = 0;
        for (let k = 0; k < 4; k++) {
          for (const step of paths[i][at[i]][k]) {
            let free = true;
            for (const c of step.inside) if (occupied[c]) { free = false; break; }
            if (!free) break;
            if (step.to === -1) continue; // half way out: it cannot stop there
            const bound = left - solo[i][at[i]] + solo[i][step.to];
            if (bound === Infinity) continue;
            const reached = state + (step.to - at[i]) * weight[i];
            const known = best.get(reached);
            if (known !== undefined && known <= g + 1) continue;
            best.set(reached, g + 1);
            if (parents) parents.set(reached, [state, i, EDGES[k], step.distance]);
            (buckets[g + 1 + bound] || (buckets[g + 1 + bound] = [])).push(reached);
          }
        }
        for (const c of mine) occupied[c] = 1;
      }
      if (best.size > SEARCH_LIMIT) return undefined;
    }
  }
  return null;
}

/** A random place for a piece's gate: `span` neighbouring squares of one edge, clear of other gates. */
function placeGates(rnd, size, piece, taken) {
  for (let tries = 0; tries < 40; tries++) {
    const edge = pick(rnd, EDGES);
    const span = edge === "N" || edge === "S" ? piece.w : piece.h;
    const from = between(rnd, 0, size - span);
    const gates = [];
    for (let i = 0; i < span; i++) gates.push({ edge, position: from + i, identity: piece.identity });
    if (gates.every((g) => !taken.has(g.edge + g.position))) {
      for (const g of gates) taken.add(g.edge + g.position);
      return gates;
    }
  }
  return null;
}

function freeSquares(size, walls, pieces, piece) {
  const used = new Set(walls);
  for (const other of pieces) {
    if (other === piece || other.at === undefined) continue;
    for (const [c, r] of covered(other.at % size, Math.floor(other.at / size), other)) used.add(r * size + c);
  }
  const free = [];
  for (let at = 0; at < size * size; at++) {
    const squares = covered(at % size, Math.floor(at / size), piece);
    if (squares.every(([c, r]) => c < size && r < size && !used.has(r * size + c))) free.push(at);
  }
  return free;
}

function gatesFor(rnd, size, pieces) {
  const taken = new Set();
  const gates = [];
  for (const piece of pieces) {
    const mine = placeGates(rnd, size, piece, taken);
    if (!mine) return null;
    gates.push(...mine);
  }
  return gates;
}

function randomBoard(rnd, spec) {
  const size = spec.size;
  const identities = shuffled(rnd, IDENTITIES).slice(0, spec.pieces);
  const pieces = identities.map((identity, i) => {
    const long = rnd() < spec.long ? pick(rnd, [[2, 1], [1, 2]]) : [1, 1];
    return { id: "p" + (i + 1), identity, w: long[0], h: long[1] };
  });
  const walls = shuffled(rnd, [...Array(size * size).keys()]).slice(0, between(rnd, spec.walls[0], spec.walls[1]));
  for (const piece of pieces) {
    const free = freeSquares(size, walls, pieces, piece);
    if (!free.length) return null;
    piece.at = pick(rnd, free);
  }
  const gates = gatesFor(rnd, size, pieces);
  return gates ? { board: { size, walls, gates }, pieces } : null;
}

/** One small change to a board: move, add or drop a wall; move a piece; move a piece's gate. */
function mutate(rnd, spec, current) {
  const size = spec.size;
  const walls = current.board.walls.slice();
  const pieces = current.pieces.map((p) => ({ ...p }));
  let gates = current.board.gates.slice();
  const occupied = () => {
    const used = new Set(walls);
    for (const p of pieces) for (const [c, r] of covered(p.at % size, Math.floor(p.at / size), p)) used.add(r * size + c);
    return used;
  };
  const empty = () => { const used = occupied(); return [...Array(size * size).keys()].filter((c) => !used.has(c)); };
  const kind = between(rnd, 0, 4);
  if (kind === 0 && walls.length && empty().length) walls[between(rnd, 0, walls.length - 1)] = pick(rnd, empty());
  else if (kind === 1 && walls.length < spec.walls[1] && empty().length) walls.push(pick(rnd, empty()));
  else if (kind === 2 && walls.length > spec.walls[0]) walls.splice(between(rnd, 0, walls.length - 1), 1);
  else if (kind === 3) {
    const piece = pick(rnd, pieces);
    const free = freeSquares(size, walls, pieces, piece);
    if (!free.length) return null;
    piece.at = pick(rnd, free);
  } else {
    const piece = pick(rnd, pieces);
    const taken = new Set(gates.filter((g) => g.identity !== piece.identity).map((g) => g.edge + g.position));
    const mine = placeGates(rnd, size, piece, taken);
    if (!mine) return null;
    gates = gates.filter((g) => g.identity !== piece.identity).concat(mine);
  }
  return { board: { size, walls, gates }, pieces };
}

/** Fewest moves, and how many of them are there only because the pieces get in each other's way. */
function measure(candidate) {
  const found = solve(candidate.board, candidate.pieces);
  return found ? { moves: found.moves, crowd: found.moves - found.alone } : null;
}

const miss = (spec, m) => Math.abs(m.moves - spec.moves) + Math.max(0, spec.crowd - m.crowd) * 0.6;

/** Drops the walls that change nothing, so every wall on a level matters. */
function prune(candidate, moves) {
  let walls = candidate.board.walls.slice().sort((a, b) => a - b);
  for (const w of walls.slice()) {
    const without = walls.filter((x) => x !== w);
    const found = solve({ ...candidate.board, walls: without }, candidate.pieces);
    if (found && found.moves === moves) walls = without;
  }
  return { board: { ...candidate.board, walls }, pieces: candidate.pieces };
}

/**
 * A board with the moves and crowd of `spec` (give or take `slack`) where at least `keep` walls matter, or null after
 * `attempts` starting points.
 */
function searchWith(number, spec, keep, attempts, slack) {
  const finished = (candidate, score) => {
    if (Math.abs(score.moves - spec.moves) > slack || score.crowd < spec.crowd - slack) return null;
    if (candidate.board.walls.length < keep) return null;
    const lean = prune(candidate, score.moves);
    return lean.board.walls.length >= keep ? lean : null;
  };
  for (let attempt = 0; attempt < attempts; attempt++) {
    const rnd = random(31337 + number * 100003 + attempt * 101 + keep * 7 + slack * 13);
    let current = randomBoard(rnd, spec);
    let score = current && measure(current);
    if (!score) continue;
    let done = finished(current, score);
    for (let step = 0, stale = 0; !done && step < 2500 && stale < 300; step++, stale++) {
      const changed = mutate(rnd, spec, current);
      const next = changed && measure(changed);
      if (!next || miss(spec, next) > miss(spec, score)) continue;
      if (miss(spec, next) < miss(spec, score)) stale = 0;
      current = changed;
      score = next;
      done = finished(current, score);
    }
    if (done) return done;
  }
  return null;
}

/** The exact numbers of the level if they can be found; failing that, one or two moves away. */
function searchRutas(number, spec) {
  for (const slack of [0, 1, 2]) {
    const found = searchWith(number, spec, spec.keep, 120, slack) || searchWith(number, spec, 0, 120, slack);
    if (found) return found;
  }
  throw new Error(`no Rutas board for level ${number}: ${JSON.stringify(spec)}`);
}

function buildRutas(number) {
  const spec = rutasSpec(number);
  const final = searchRutas(number, spec);
  const size = final.board.size;
  const anchor = (at) => ({ col: at % size, row: Math.floor(at / size) });
  const pieces = final.pieces.map((p) => ({
    pieceId: p.id, footprint: { width: p.w, height: p.h }, startAnchor: anchor(p.at), identity: p.identity, isRequired: true,
  }));
  final.board.walls.forEach((at, i) => pieces.push({
    pieceId: "w" + (i + 1), footprint: { width: 1, height: 1 }, startAnchor: anchor(at), identity: "AMBER", isRequired: false,
  }));
  const solved = solve(final.board, final.pieces, { solution: true });
  return {
    level: {
      scenarioId: levelId("rutas", number),
      scenarioVersion: 1,
      boardWidth: size,
      boardHeight: size,
      pieces,
      gates: final.board.gates.map((g, i) => ({ gateId: "g" + (i + 1), edge: g.edge, position: g.position, identity: g.identity })),
      knownMinimumMoves: solved.moves,
    },
    solution: solved.solution,
  };
}

// ----------------------------------------------------------------------------------------------------------------- write

const read = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = Array.isArray(value)
    ? "[\n" + value.map((v) => JSON.stringify(v)).join(",\n") + "\n]\n"
    : "{\n" + Object.keys(value).map((k) => JSON.stringify(k) + ":" + JSON.stringify(value[k])).join(",\n") + "\n}\n";
  fs.writeFileSync(file, body);
}

function main() {
  const towers = read(OUT.towers, []);
  const taken = new Set();
  for (const level of towers) {
    let code = 0;
    TOWER_IDS.forEach((id, t) => level.initialStacks[id].forEach((rank) => (code += t * 3 ** (rank - 1))));
    const pieces = TOWER_IDS.reduce((n, id) => n + level.initialStacks[id].length, 0);
    taken.add(`${code}:${pieces}:${TOWER_IDS.indexOf(level.destinationTowerId)}`);
  }
  for (let number = towers.length + 1; number <= TOWERS_PLAN.length; number++) towers.push(buildTower(number, taken));
  write(OUT.towers, towers);

  const rutas = read(OUT.rutas, []);
  const solutions = read(OUT.solutions, {});
  const limit = Number(process.env.RUTAS_UP_TO) || RUTAS_MOVES.length;
  for (let number = rutas.length + 1; number <= limit; number++) {
    const began = Date.now();
    const { level, solution } = buildRutas(number);
    rutas.push(level);
    solutions[level.scenarioId] = solution;
    write(OUT.rutas, rutas);
    write(OUT.solutions, solutions);
    const walls = level.pieces.filter((p) => !p.isRequired).length;
    console.log(`rutas ${number}: ${level.boardWidth}x${level.boardHeight}, ${level.pieces.length - walls} pieces, ${walls} walls, ${level.knownMinimumMoves} moves (${Date.now() - began} ms)`);
  }
  console.log(`towers: ${towers.length} levels, rutas: ${rutas.length} levels`);
}

module.exports = { solve, buildRutas, buildTower, write, OUT, TOWERS_PLAN, RUTAS_MOVES };
if (require.main === module) main();
