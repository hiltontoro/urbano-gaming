/**
 * The life of a Cruza room: seats, turns, hands, points and how a match ends.
 * The migration 20261229120000_cruza_rooms.sql does the same in SQL, and
 * __tests__/helpers/cruzaRoomRepositoryContract.ts holds both to one behaviour.
 * Change them together. (What a turn scores is only here: the server works it
 * out and the database stores it.)
 *
 * A hand only ever holds letters that are still missing somewhere: the two hands
 * together never hold more of a letter than the empty cells need.
 */

import {
  CruzaError,
  type ComputedTurn,
  type CruzaEndReason,
  type CruzaMatch,
  type CruzaOpening,
  type CruzaPlacement,
  type CruzaPuzzle,
  type CruzaRoomData,
  type CruzaSide,
  type CruzaWord,
} from "./types";

export const CRUZA_RULES = {
  /** The choices for each turn. */
  turnSeconds: [60, 120, 180] as readonly number[],
  /** Shown while it is drawn who starts. */
  startDelayMs: 3_000,
  /** A turn sent in time still counts. */
  graceMs: 2_000,
  handSize: 5,
  /** Extra for placing a whole hand of five in one turn. */
  fullHandBonus: 5,
  /** Turns in a row lost to the clock before the match goes to the rival. */
  missLimit: 3,
  idleMs: 24 * 60 * 60 * 1000,
} as const;

export interface CruzaRoomState extends CruzaRoomData {
  lastActivityAt: number;
  /** The crosswords this room has already played, oldest first. */
  history: string[];
}

export const otherSide = (side: CruzaSide): CruzaSide => (side === "HOME" ? "AWAY" : "HOME");

export function wordCells(puzzle: { cols: number }, word: CruzaWord): number[] {
  const step = word.dir === "H" ? 1 : puzzle.cols;
  const start = word.row * puzzle.cols + word.col;
  return Array.from({ length: word.answer.length }, (_, i) => start + i * step);
}

/** Cell → letter. */
export function solutionOf(puzzle: CruzaPuzzle): Map<number, string> {
  const solution = new Map<number, string>();
  for (const word of puzzle.words) {
    wordCells(puzzle, word).forEach((cell, i) => solution.set(cell, word.answer[i]));
  }
  return solution;
}

/** The letters the empty cells still need that no hand holds. */
export function bagOf(solution: Map<number, string>, filled: (cell: number) => boolean, hands: string[]): string[] {
  const bag: string[] = [];
  for (const [cell, letter] of solution) if (!filled(cell)) bag.push(letter);
  for (const held of hands.join("")) {
    const at = bag.indexOf(held);
    if (at >= 0) bag.splice(at, 1);
  }
  return bag.sort();
}

/** Tops a hand up to five from the bag, which it empties as it draws. */
export function refill(hand: string, bag: string[], random: () => number): string {
  let next = hand;
  while (next.length < CRUZA_RULES.handSize && bag.length > 0) {
    next += bag.splice(Math.floor(random() * bag.length), 1)[0];
  }
  return next;
}

export function newOpening(puzzle: CruzaPuzzle, starter: CruzaSide, random: () => number): CruzaOpening {
  const bag = bagOf(solutionOf(puzzle), () => false, []);
  const first = refill("", bag, random);
  const second = refill("", bag, random);
  return {
    puzzleId: puzzle.id,
    starter,
    racks: { [starter]: first, [otherSide(starter)]: second } as Record<CruzaSide, string>,
  };
}

/**
 * What `side` sending `placements` leads to. Throws INVALID_LETTERS for a cell
 * that is not open or a letter that is not in the hand; the storage checks whose
 * turn it is.
 */
export function computeTurn(
  puzzle: CruzaPuzzle,
  match: CruzaMatch,
  side: CruzaSide,
  placements: CruzaPlacement[],
  random: () => number
): ComputedTurn {
  const solution = solutionOf(puzzle);
  const hand = [...match.racks[side]];
  if (placements.length > CRUZA_RULES.handSize) throw new CruzaError("INVALID_LETTERS");

  const unused = [...hand];
  const used = new Set<number>();
  const cells: number[] = [];
  let wrong = 0;
  for (const { cell, letter } of placements) {
    if (used.has(cell) || !solution.has(cell) || match.filled[String(cell)]) throw new CruzaError("INVALID_LETTERS");
    used.add(cell);
    const at = unused.indexOf(letter);
    if (at < 0) throw new CruzaError("INVALID_LETTERS");
    unused.splice(at, 1);
    if (solution.get(cell) === letter) cells.push(cell);
    else wrong += 1;
  }

  // Only the letters that stayed on the board leave the hand.
  for (const cell of cells) hand.splice(hand.indexOf(solution.get(cell)!), 1);

  const before = (cell: number) => Boolean(match.filled[String(cell)]);
  const after = (cell: number) => before(cell) || cells.includes(cell);
  const words = puzzle.words.flatMap((word, index) => {
    const own = wordCells(puzzle, word);
    return own.every(after) && !own.every(before) ? [index] : [];
  });

  let points = cells.length + words.reduce((sum, index) => sum + puzzle.words[index].answer.length, 0);
  if (cells.length === CRUZA_RULES.handSize) points += CRUZA_RULES.fullHandBonus;

  const rival = otherSide(side);
  const done = [...solution.keys()].every(after);
  const kept = hand.join("");
  const mine = done ? "" : refill(kept, bagOf(solution, after, [kept, match.racks[rival]]), random);
  const theirs = done ? "" : match.racks[rival];
  const total = match.scores[side] + points;

  return {
    cells,
    words,
    wrong,
    points,
    racks: { [side]: mine, [rival]: theirs } as Record<CruzaSide, string>,
    // The rival plays next unless there is nothing left for them to place.
    next: !done && theirs === "" ? side : rival,
    end: done
      ? { winner: total > match.scores[rival] ? side : total < match.scores[rival] ? rival : null }
      : null,
  };
}

export function assertLive(state: CruzaRoomState, now: number): void {
  if (state.lastActivityAt < now - CRUZA_RULES.idleMs) throw new CruzaError("ROOM_CLOSED");
}

export function createRoomState(input: {
  id: string;
  code: string;
  turnSeconds: number;
  displayName: string;
  now: number;
}): CruzaRoomState {
  return {
    id: input.id,
    code: input.code,
    turnSeconds: input.turnSeconds,
    status: "WAITING_OPPONENT",
    players: [{ side: "HOME", displayName: input.displayName, rematchRequested: false, seriesWins: 0 }],
    match: null,
    lastActivityAt: input.now,
    history: [],
  };
}

function openMatch(state: CruzaRoomState, opening: CruzaOpening, now: number): void {
  state.match = {
    number: (state.match?.number ?? 0) + 1,
    status: "PLAYING",
    puzzleId: opening.puzzleId,
    starter: opening.starter,
    filled: {},
    racks: { HOME: opening.racks.HOME, AWAY: opening.racks.AWAY },
    scores: { HOME: 0, AWAY: 0 },
    missed: { HOME: 0, AWAY: 0 },
    turn: opening.starter,
    turnNumber: 1,
    turnOpensAt: now + CRUZA_RULES.startDelayMs,
    last: null,
    winner: null,
    endReason: null,
  };
  state.history.push(opening.puzzleId);
  state.status = "PLAYING";
  for (const player of state.players) player.rematchRequested = false;
}

export function joinRoomState(
  state: CruzaRoomState,
  displayName: string,
  nameKey: (name: string) => string,
  now: number,
  opening: CruzaOpening
): void {
  assertLive(state, now);
  if (state.players.length > 1) throw new CruzaError("ROOM_FULL");
  if (nameKey(state.players[0].displayName) === nameKey(displayName)) throw new CruzaError("NAME_TAKEN");
  state.players.push({ side: "AWAY", displayName, rematchRequested: false, seriesWins: 0 });
  openMatch(state, opening, now);
  state.lastActivityAt = now;
}

function end(state: CruzaRoomState, winner: CruzaSide | null, reason: CruzaEndReason): void {
  const match = state.match!;
  match.status = "FINISHED";
  match.winner = winner;
  match.endReason = reason;
  match.turn = null;
  match.turnOpensAt = null;
  state.status = "FINISHED";
  if (winner) state.players.find((p) => p.side === winner)!.seriesWins += 1;
}

/**
 * Brings a match up to the clock. A turn that ran out passes; the third in a row
 * by the same player gives the match to the rival.
 */
export function advanceRoom(state: CruzaRoomState, now: number): void {
  const match = state.match;
  if (!match) return;
  const length = state.turnSeconds * 1000;
  while (match.status === "PLAYING" && now > match.turnOpensAt! + length + CRUZA_RULES.graceMs) {
    const side = match.turn!;
    const rival = otherSide(side);
    match.missed[side] += 1;
    match.last = { side, cells: [], words: [], wrong: 0, points: 0, missed: true };
    if (match.missed[side] >= CRUZA_RULES.missLimit) {
      end(state, rival, "ABANDONED");
      return;
    }
    match.turn = match.racks[rival] ? rival : side;
    match.turnNumber += 1;
    match.turnOpensAt = match.turnOpensAt! + length;
  }
}

/** The latest match, if it is the one named and still going. */
function running(state: CruzaRoomState, matchNumber: number): CruzaMatch {
  const match = state.match;
  if (!match) throw new CruzaError("NOT_READY");
  if (match.number !== matchNumber) throw new CruzaError("STALE_MATCH");
  if (match.status !== "PLAYING") throw new CruzaError("NOT_PLAYING");
  return match;
}

/** Stores a turn worked out from the match as it was at turn `turnNumber`. */
export function play(
  state: CruzaRoomState,
  side: CruzaSide,
  matchNumber: number,
  turnNumber: number,
  turn: ComputedTurn,
  now: number
): void {
  const match = running(state, matchNumber);
  if (match.turn !== side || now < match.turnOpensAt!) throw new CruzaError("NOT_YOUR_TURN");
  if (match.turnNumber !== turnNumber) throw new CruzaError("STALE_TURN");

  for (const cell of turn.cells) match.filled[String(cell)] = side;
  match.racks = { HOME: turn.racks.HOME, AWAY: turn.racks.AWAY };
  match.scores[side] += turn.points;
  match.missed[side] = 0;
  match.last = {
    side,
    cells: [...turn.cells],
    words: [...turn.words],
    wrong: turn.wrong,
    points: turn.points,
    missed: false,
  };
  match.turn = turn.next;
  match.turnNumber += 1;
  match.turnOpensAt = now;
  state.lastActivityAt = now;
  if (turn.end) end(state, turn.end.winner, "FILLED");
}

export function resign(state: CruzaRoomState, side: CruzaSide, matchNumber: number, now: number): void {
  running(state, matchNumber);
  state.lastActivityAt = now;
  end(state, otherSide(side), "RESIGN");
}

export function requestRematch(
  state: CruzaRoomState,
  side: CruzaSide,
  matchNumber: number,
  now: number,
  opening: CruzaOpening
): void {
  const match = state.match;
  if (!match) throw new CruzaError("NOT_READY");
  if (match.number !== matchNumber) throw new CruzaError("STALE_MATCH");
  if (state.status !== "FINISHED") throw new CruzaError("MATCH_IN_PROGRESS");
  state.players.find((p) => p.side === side)!.rematchRequested = true;
  state.lastActivityAt = now;
  if (state.players.every((p) => p.rematchRequested)) openMatch(state, opening, now);
}

export function roomData(state: CruzaRoomState): CruzaRoomData {
  const { lastActivityAt: _activity, history: _history, ...room } = state;
  return JSON.parse(JSON.stringify(room)) as CruzaRoomData;
}
