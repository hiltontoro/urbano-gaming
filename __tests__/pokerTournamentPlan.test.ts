import { describe, it, expect } from "vitest";
import { planTournamentRounds, recommendTableSizes } from "../lib/gaming/poker/tournamentPlan";

const sizes = (players: number) => planTournamentRounds(players).map((round) => round.tables.map((table) => table.players));

describe("a Poker tournament with several tables", () => {
  it("recommends the fewest tables of six, as even as they can be", () => {
    expect(recommendTableSizes(6)).toEqual([6]);
    expect(recommendTableSizes(10)).toEqual([5, 5]);
    expect(recommendTableSizes(24)).toEqual([6, 6, 6, 6]);
    expect(recommendTableSizes(40)).toEqual([6, 6, 6, 6, 6, 5, 5]);
  });

  it("sends half of each table through until one final table", () => {
    expect(sizes(24)).toEqual([[6, 6, 6, 6], [6, 6], [6]]);
    expect(sizes(10)).toEqual([[5, 5], [6]]);
    expect(sizes(13)).toEqual([[5, 4, 4], [4, 3], [4]]);
    expect(sizes(4)).toEqual([[4]]);
  });

  it("is sound for every size it accepts", () => {
    for (let players = 2; players <= 200; players++) {
      const rounds = planTournamentRounds(players);
      let expected = players;
      for (const round of rounds) {
        const counts = round.tables.map((table) => table.players);
        expect(counts.reduce((a, b) => a + b, 0), `${players}`).toBe(expected);
        expect(Math.max(...counts)).toBeLessThanOrEqual(6);
        expect(Math.min(...counts)).toBeGreaterThanOrEqual(2);
        for (const table of round.tables) expect(table.advance).toBe(round.isFinal ? 1 : Math.ceil(table.players / 2));
        expected = round.tables.reduce((total, table) => total + table.advance, 0);
      }
      expect(rounds.filter((round) => round.isFinal)).toHaveLength(1);
      expect(rounds[rounds.length - 1].isFinal).toBe(true);
    }
  });

  it("refuses a number that is not a tournament", () => {
    for (const bad of [1, 0, -3, 2.5, 201, NaN]) expect(() => recommendTableSizes(bad)).toThrow(RangeError);
  });
});
