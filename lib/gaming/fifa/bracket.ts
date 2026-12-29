import type { FifaResult } from "./types";

export const FIFA_MIN_PLAYERS = 2;
export const FIFA_MAX_PLAYERS = 64;

/**
 * The draw positions in the order they sit in the first round, so that the top positions meet as late as possible and, when the
 * field is not a power of two, are the ones that pass without playing. The draw is random today; seeding by history later only
 * means handing the players over in another order.
 */
export function bracketOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const next = order.length * 2;
    order = order.flatMap((position) => [position, next + 1 - position]);
  }
  return order;
}

export interface BracketMatch {
  round: number;
  match: number;
  /** Draw positions; null while the match before is not decided, or in a first-round match with a single player. */
  a: number | null;
  b: number | null;
  /** The single player of a first-round match goes on without playing. */
  bye: boolean;
  result: FifaResult | null;
  winner: number | null;
}

export function winnerSide(result: Pick<FifaResult, "goalsA" | "goalsB" | "penaltiesA" | "penaltiesB">): "A" | "B" {
  if (result.goalsA !== result.goalsB) return result.goalsA > result.goalsB ? "A" : "B";
  return (result.penaltiesA ?? 0) > (result.penaltiesB ?? 0) ? "A" : "B";
}

/** Every round of the bracket for this many players, filled as far as the results reach. The last round is the final. */
export function buildBracket(players: number, results: readonly FifaResult[]): BracketMatch[][] {
  if (!Number.isInteger(players) || players < FIFA_MIN_PLAYERS || players > FIFA_MAX_PLAYERS) return [];
  let size = 2;
  while (size < players) size *= 2;

  const order = bracketOrder(size).map((position) => (position <= players ? position : null));
  const rounds: BracketMatch[][] = [];
  let sides = order;
  for (let round = 1, count = size / 2; count >= 1; round++, count /= 2) {
    const matches: BracketMatch[] = [];
    for (let i = 0; i < count; i++) {
      const a = sides[2 * i];
      const b = sides[2 * i + 1];
      const bye = round === 1 && (a === null || b === null);
      const result = !bye && a !== null && b !== null ? results.find((r) => r.round === round && r.match === i + 1) ?? null : null;
      const winner = bye ? a ?? b : result ? (winnerSide(result) === "A" ? a : b) : null;
      matches.push({ round, match: i + 1, a, b, bye, result, winner });
    }
    rounds.push(matches);
    sides = matches.map((m) => m.winner);
  }
  return rounds;
}
