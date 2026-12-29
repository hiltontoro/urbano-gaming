/**
 * How a Poker tournament with several tables is laid out (Founder, 2026-12-28): the host says how many people take part, the
 * system recommends the tables, half of each table goes through, and the rounds repeat until everyone left fits at one final
 * table. Pure arithmetic: nothing is stored, dealt or decided here.
 *
 * "Half" of an odd table rounds up (3 of 5 go through): my choice, open for the Founder to change.
 */

export const TOURNAMENT_TABLE_SEATS = 6;
export const TOURNAMENT_MIN_PLAYERS = 2;
export const TOURNAMENT_MAX_PLAYERS = 200;

export interface PlannedTable {
  readonly players: number;
  /** How many of this table go on to the next round; at the final table, the one winner. */
  readonly advance: number;
}

export interface PlannedRound {
  readonly round: number;
  readonly isFinal: boolean;
  readonly tables: readonly PlannedTable[];
}

/** The fewest tables of six that seat everyone, sizes differing by at most one, the larger ones first. */
export function recommendTableSizes(players: number): number[] {
  if (!Number.isInteger(players) || players < TOURNAMENT_MIN_PLAYERS || players > TOURNAMENT_MAX_PLAYERS) {
    throw new RangeError(`A tournament takes ${TOURNAMENT_MIN_PLAYERS} to ${TOURNAMENT_MAX_PLAYERS} players.`);
  }
  const tables = Math.ceil(players / TOURNAMENT_TABLE_SEATS);
  const base = Math.floor(players / tables);
  const larger = players % tables;
  return Array.from({ length: tables }, (_, index) => base + (index < larger ? 1 : 0));
}

export function planTournamentRounds(players: number): PlannedRound[] {
  const rounds: PlannedRound[] = [];
  let remaining = players;
  for (;;) {
    const sizes = recommendTableSizes(remaining);
    const isFinal = sizes.length === 1;
    const tables = sizes.map((size) => ({ players: size, advance: isFinal ? 1 : Math.ceil(size / 2) }));
    rounds.push({ round: rounds.length + 1, isFinal, tables });
    if (isFinal) return rounds;
    remaining = tables.reduce((total, table) => total + table.advance, 0);
  }
}
