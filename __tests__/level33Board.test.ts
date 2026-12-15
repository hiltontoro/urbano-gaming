import { describe, expect, it } from "vitest";

import { BOARD_SIZE, STANDARD_BOARD, STANDARD_PARAMS, buildBoard, composition, validateBoard } from "../lib/level33/board";
import type { Board, Space } from "../lib/level33/types";

function withSpaces(edit: (spaces: Space[]) => void): Board {
  const spaces = STANDARD_BOARD.spaces.map((s) => ({ ...s, next: [...s.next] }));
  edit(spaces);
  return { ...STANDARD_BOARD, spaces };
}

function stepsToCenter(board: Board, from: number, firstChoice: number): number {
  let steps = 1;
  let position = board.spaces[from].next[firstChoice];
  while (position !== board.centerId && steps < 100) {
    position = board.spaces[position].next[0];
    steps += 1;
  }
  return steps;
}

describe("Level 33 board (BD-1 to BD-5)", () => {
  it("is a valid 33-space board", () => {
    expect(STANDARD_BOARD.spaces).toHaveLength(33);
    expect(BOARD_SIZE).toBe(33);
    expect(validateBoard(STANDARD_BOARD)).toEqual([]);
  });

  it("has a ring of 24, two routes of 4 and one Center (BD-1)", () => {
    const areas = STANDARD_BOARD.spaces.reduce<Record<string, number>>((acc, s) => {
      acc[s.area] = (acc[s.area] ?? 0) + 1;
      return acc;
    }, {});
    expect(areas).toEqual({ RING: 24, ROUTE_A: 4, ROUTE_B: 4, CENTER: 1 });
  });

  it("matches the initial composition of BD-5", () => {
    expect(composition(STANDARD_BOARD, "RING")).toEqual({
      START: 1,
      CROSSROADS: 2,
      "+1": 2, // founder, 2026-12-14: one +1 and one +2 became duels
      "+2": 2,
      "+5": 2,
      "-1": 1,
      "-2": 2,
      TRAP: 2,
      TRUTH_OR_DARE: 3,
      DUEL: 4,
      ROULETTE: 2,
      CHOICE: 1,
    });
    expect(composition(STANDARD_BOARD, "CENTER")).toEqual({ CENTER: 1 });
  });

  it("has the routes and the Center of BD-5 (tuning T-2)", () => {
    expect(STANDARD_BOARD.centerBonus).toBe(10);
    expect(composition(STANDARD_BOARD, "ROUTE_A")).toEqual({ "-2": 1, "-3": 1, ROULETTE: 1, DUEL: 1 });
    expect(composition(STANDARD_BOARD, "ROUTE_B")).toEqual({ TRUTH_OR_DARE: 1, "-3": 1, CHOICE: 1, "-1": 1 });
    expect(STANDARD_BOARD.spaces.slice(24, 28).map((sp) => sp.kind === "POINTS" ? sp.points : sp.kind)).toEqual([-2, -3, "ROULETTE", "DUEL"]);
    expect(STANDARD_BOARD.spaces.slice(28, 32).map((sp) => sp.kind === "POINTS" ? sp.points : sp.kind)).toEqual(["TRUTH_OR_DARE", -3, "CHOICE", -1]);
  });

  it("forks only at the two Crossroads, default route first (BD-2, BD-3)", () => {
    const forks = STANDARD_BOARD.spaces.filter((s) => s.next.length > 1);
    expect(forks.map((s) => s.id)).toEqual([8, 16]);
    expect(STANDARD_BOARD.spaces[8].next).toEqual([9, 24]);
    expect(STANDARD_BOARD.spaces[16].next).toEqual([17, 28]);
    expect(STANDARD_BOARD.spaces[23].next).toEqual([0]);
  });

  it("sends each route only to the Center, and the Center to Start", () => {
    expect(STANDARD_BOARD.spaces[27].next).toEqual([STANDARD_BOARD.centerId]);
    expect(STANDARD_BOARD.spaces[31].next).toEqual([STANDARD_BOARD.centerId]);
    expect(STANDARD_BOARD.spaces[STANDARD_BOARD.centerId].next).toEqual([STANDARD_BOARD.startId]);
    expect(stepsToCenter(STANDARD_BOARD, 8, 1)).toBe(5);
    expect(stepsToCenter(STANDARD_BOARD, 16, 1)).toBe(5);
  });

  it("keeps the Center out of the ring walk: staying on the ring never reaches it", () => {
    let position = 0;
    for (let i = 0; i < 100; i += 1) {
      position = STANDARD_BOARD.spaces[position].next[0];
      expect(position).not.toBe(STANDARD_BOARD.centerId);
    }
  });

  it("rejects malformed layouts when building", () => {
    expect(() => buildBoard({ centerBonus: 1, ring: ["S"], routeA: ["+1"], routeB: ["+1"] })).toThrow();
    const ring = new Array(24).fill("+1");
    expect(() => buildBoard({ centerBonus: 1, ring: ring.map((t, i) => (i === 3 ? "Z" : t)), routeA: ["+1", "+1", "+1", "+1"], routeB: ["+1", "+1", "+1", "+1"] })).toThrow();
  });
});

describe("trap spaces (SP-8)", () => {
  it("reads a trap token as a space that takes that many points", () => {
    const ring = STANDARD_PARAMS.ring.map((token, i) => (i === 1 ? "!5" : token));
    const board = buildBoard({ ...STANDARD_PARAMS, ring });
    expect(board.spaces[1]).toMatchObject({ kind: "TRAP", points: -5, area: "RING" });
    expect(validateBoard(board)).toEqual([]);
    expect(composition(board, "RING").TRAP).toBe(3); // the two of the standard board and this one
  });

  it("rejects a trap that takes nothing or gives points", () => {
    for (const points of [0, 3]) {
      const board = withSpaces((sp) => {
        sp[1].kind = "TRAP";
        sp[1].points = points;
      });
      expect(validateBoard(board).join("|"), `${points}`).toMatch(/trap 1 must take points/);
    }
  });
});

describe("where the traps and the lucky spaces are (BD-5, tuning T-3)", () => {
  it("has two traps of 5, one before the first Crossroads and one after the second", () => {
    const traps = STANDARD_BOARD.spaces.filter((sp) => sp.kind === "TRAP");
    expect(traps.map((sp) => [sp.id, sp.points, sp.area])).toEqual([
      [4, -5, "RING"],
      [19, -5, "RING"],
    ]);
    expect(traps[0].id).toBeLessThan(8); // everybody walks this stretch every lap
    expect(traps[1].id).toBeGreaterThan(16); // only reached by staying on the ring past both forks
  });

  it("puts a lucky +5 on the ring right after each Crossroads", () => {
    expect(STANDARD_BOARD.spaces[9]).toMatchObject({ kind: "POINTS", points: 5 });
    expect(STANDARD_BOARD.spaces[18]).toMatchObject({ kind: "POINTS", points: 5 });
    expect(STANDARD_BOARD.spaces.filter((sp) => sp.kind === "POINTS" && sp.points === 5)).toHaveLength(2);
  });

  it("has no other space as big as the Center, a challenge win or a trap", () => {
    const sizes = STANDARD_BOARD.spaces.filter((sp) => sp.kind === "POINTS").map((sp) => Math.abs(sp.points));
    expect(Math.max(...sizes)).toBe(5);
    expect(STANDARD_BOARD.centerBonus).toBe(10);
  });
});

describe("validateBoard can fail (negative controls)", () => {
  it("catches a missing Start", () => {
    const board = withSpaces((s) => {
      s[0].kind = "POINTS";
      s[0].points = 1;
    });
    expect(validateBoard(board).join("|")).toMatch(/exactly one Start/);
  });

  it("catches a fork that is not a Crossroads", () => {
    const board = withSpaces((s) => {
      s[3].next = [4, 5];
    });
    expect(validateBoard(board).join("|")).toMatch(/only a Crossroads may have more than one next/);
  });

  it("catches a Crossroads that offers one route", () => {
    const board = withSpaces((s) => {
      s[8].next = [9];
    });
    expect(validateBoard(board).join("|")).toMatch(/Crossroads/);
  });

  it("catches a route that cannot reach the Center", () => {
    const board = withSpaces((s) => {
      s[27].next = [26];
    });
    expect(validateBoard(board).join("|")).toMatch(/cannot lead to the Center|cannot be reached/);
  });

  it("catches a next space that does not exist", () => {
    const board = withSpaces((s) => {
      s[5].next = [99];
    });
    expect(validateBoard(board).join("|")).toMatch(/does not exist/);
  });

  it("catches a Center that does not lead to Start", () => {
    const board = withSpaces((s) => {
      s[32].next = [5];
    });
    expect(validateBoard(board).join("|")).toMatch(/Center must lead to Start/);
  });

  it("catches a wrong size and duplicated ids", () => {
    const short = { ...STANDARD_BOARD, spaces: STANDARD_BOARD.spaces.slice(0, 32) };
    expect(validateBoard(short).join("|")).toMatch(/expected 33 spaces/);
    const dup = withSpaces((s) => {
      s[4].id = 3;
    });
    expect(validateBoard(dup).join("|")).toMatch(/has id 3/);
  });
});
