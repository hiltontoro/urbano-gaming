import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryPuzzleProgressRepository } from "../lib/gaming/puzzles/db/inMemoryPuzzleProgressRepository";
import { readClaims } from "../lib/gaming/puzzles/readClaims";
import { recordSolved } from "../lib/gaming/puzzles/recordSolved";
import type { CompletionClaim } from "../lib/gaming/puzzles/types";
import { findSumazoLevel, solvedIn, SUMAZO_LEVELS } from "../lib/sumazo/levels";
import { isPath, isSeed, replaySolo, soloStart, soloValue } from "../lib/sumazo/solo";
import { SumazoError, type Move } from "../lib/sumazo/types";

/** URBANO Sumazo for one player: the deal and the moves, the levels, and what reaches a member's profile. */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const FIXTURES: Record<string, Move[]> = JSON.parse(read("__tests__/fixtures/sumazoSolutions.json"));
const builder = createRequire(import.meta.url)("../scripts/buildSumazoLevels.cjs");

/** The rules as the phone runs them: public/sumazo-solo.js, with no page to draw. */
function phoneRules() {
  const context: any = {};
  vm.runInNewContext(read("public/sumazo-solo.js"), context);
  return context.UrbanoSumazoSolo;
}
const phone = phoneRules();

const adjacent = (a: number, b: number) => Math.abs(Math.floor(a / 5) - Math.floor(b / 5)) + Math.abs((a % 5) - (b % 5)) === 1;
function legal(cells: ArrayLike<number>): Move[] {
  const moves: Move[] = [];
  for (let a = 0; a < 25; a++) for (let b = 0; b < 25; b++) if (adjacent(a, b) && cells[a] === cells[b]) moves.push([a, b]);
  return moves;
}

/** A game played at random (the same every run) until no pairs are left. */
function randomGame(seed: number): Move[] {
  let state = seed + 1;
  const pick = (n: number) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
  const game = phone.deal(seed);
  for (let options = legal(game.cells); options.length; options = legal(game.cells)) {
    const [from, to] = options[pick(options.length)];
    phone.move(game, from, to);
  }
  return JSON.parse(JSON.stringify(game.path));
}

const refuses = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SumazoError);
    expect((error as SumazoError).code).toBe("INVALID_MOVE");
    return;
  }
  throw new Error("it was accepted");
};

describe("the deal", () => {
  it("is the same for the same seed and different for another", () => {
    expect(soloStart(1)).toEqual(soloStart(1));
    expect(soloStart(1)).not.toEqual(soloStart(2));
    expect(soloValue(1, 0, 0)).toBe(soloValue(1, 0, 0));
  });

  it("always starts with something to join, with 1, 2 and 4 only", () => {
    for (let seed = 0; seed < 1000; seed++) {
      const cells = soloStart(seed);
      expect(cells).toHaveLength(25);
      expect(cells.every((v) => v === 1 || v === 2 || v === 4)).toBe(true);
      expect(legal(cells).length, `seed ${seed}`).toBeGreaterThan(0);
    }
  });

  it("deals 1, 2 and 4 in the group game's proportions", () => {
    const seen: Record<number, number> = { 1: 0, 2: 0, 4: 0 };
    for (let index = 0; index < 30000; index++) seen[soloValue(99, index % 5, index)]++;
    expect(seen[1] / 30000).toBeCloseTo(0.45, 1);
    expect(seen[2] / 30000).toBeCloseTo(0.35, 1);
    expect(seen[4] / 30000).toBeCloseTo(0.2, 1);
  });
});

describe("a move", () => {
  it("joins into the second square, drops what was above the first and brings a new number in at the top of its column", () => {
    const seed = 7;
    const before = soloStart(seed);
    const [from, to] = legal(before).find(([a, b]) => a >= 10 && a % 5 !== b % 5)!; // two rows above it, and another column
    const after = replaySolo(seed, [[from, to]], { maxMoves: 10 });
    const column = from % 5;
    expect(after.cells[to]).toBe(before[to] * 2);
    expect(after.score).toBe(before[to] * 2);
    expect(after.cells[column]).toBe(soloValue(seed, column, 0));
    for (let at = column + 5; at <= from; at += 5) expect(after.cells[at]).toBe(before[at - 5]);
    for (let cell = 0; cell < 25; cell++) {
      if (cell !== to && !(cell % 5 === column && cell <= from)) expect(after.cells[cell], `cell ${cell}`).toBe(before[cell]);
    }
  });

  it("refuses what was not possible", () => {
    const cells = soloStart(3);
    const apart = cells.findIndex((v, i) => i > 1 && v === cells[0]); // equal to the first square and not beside it
    const unequal = [1, 5].find((i) => cells[i] !== cells[0]) ?? 1;
    const [from, to] = legal(cells)[0];
    refuses(() => replaySolo(3, [[0, apart]], { maxMoves: 5 }));
    if (cells[unequal] !== cells[0]) refuses(() => replaySolo(3, [[0, unequal]], { maxMoves: 5 }));
    for (const move of [[from, from], [from, 25], [-1, to], [from, 1.5]] as Move[]) refuses(() => replaySolo(3, [move], { maxMoves: 5 }));
    refuses(() => replaySolo(3, [[from, to], [from, to]], { maxMoves: 1 }));
    refuses(() => replaySolo(3, [[from, to]], { maxMoves: 5, goal: 1 })); // the goal was reached before the move
  });

  it("says when no pairs are left, and not before", () => {
    const game = randomGame(5);
    const end = replaySolo(5, game, { maxMoves: 100000 });
    expect(end.stuck).toBe(true);
    expect(legal(end.cells)).toEqual([]);
    expect(replaySolo(5, game.slice(0, -1), { maxMoves: 100000 }).stuck).toBe(false);
  });
});

describe("the phone's copy of the rules", () => {
  it("deals and plays exactly like the server, and like the level builder", () => {
    for (const seed of [0, 1, 77, 123456789, 4294967295]) {
      expect(phone.start(seed)).toEqual(soloStart(seed));
      expect(builder.start(seed)).toEqual(soloStart(seed));
      for (let column = 0; column <= 5; column++) {
        for (let index = 0; index < 60; index++) {
          expect(phone.value(seed, column, index)).toBe(soloValue(seed, column, index));
          expect(builder.value(seed, column, index)).toBe(soloValue(seed, column, index));
        }
      }
      const path = randomGame(seed);
      const there = phone.replay(seed, path);
      const here = replaySolo(seed, path, { maxMoves: 100000 });
      expect(there.cells).toEqual(here.cells);
      expect(there.score).toBe(here.score);
      expect(there.top).toBe(here.top);
    }
  });

  it("refuses a move the server would refuse", () => {
    expect(phone.replay(3, [[0, 12]])).toBeNull();
    const game = phone.deal(3);
    expect(phone.move(game, 0, 0)).toBe(false);
    expect(phone.move(game, -1, 4)).toBe(false);
    expect(game.path).toEqual([]);
  });
});

describe("the levels", () => {
  it("sixty, numbered in order, from 16 to 256, never getting easier", () => {
    expect(SUMAZO_LEVELS).toHaveLength(60);
    expect(SUMAZO_LEVELS.map((l) => l.scenarioId)).toEqual(Array.from({ length: 60 }, (_, i) => "sumazo-" + String(i + 1).padStart(3, "0")));
    expect(new Set(SUMAZO_LEVELS.map((l) => l.seed)).size).toBe(60);
    expect([SUMAZO_LEVELS[0].goal, SUMAZO_LEVELS[59].goal]).toEqual([16, 256]);
    SUMAZO_LEVELS.forEach((level, i) => {
      expect(isSeed(level.seed)).toBe(true);
      expect(level.limit, level.scenarioId).toBeGreaterThan(level.knownMinimumMoves);
      if (i === 0) return;
      expect(level.goal, level.scenarioId).toBeGreaterThanOrEqual(SUMAZO_LEVELS[i - 1].goal);
      expect(level.knownMinimumMoves, level.scenarioId).toBeGreaterThanOrEqual(SUMAZO_LEVELS[i - 1].knownMinimumMoves);
    });
    expect(SUMAZO_LEVELS[59].knownMinimumMoves).toBeGreaterThan(SUMAZO_LEVELS[0].knownMinimumMoves * 20);
  });

  it("each is solved by the moves found for it, in exactly the stated number, under the server's rules", () => {
    for (const level of SUMAZO_LEVELS) {
      const solution = FIXTURES[level.scenarioId];
      expect(solution, level.scenarioId).toHaveLength(level.knownMinimumMoves);
      expect(solvedIn(level, solution), level.scenarioId).toBe(level.knownMinimumMoves);
    }
  });

  it("does not call a level solved by moves that fall short, run past it or were not possible", () => {
    const level = findSumazoLevel("sumazo-009")!;
    const solution = FIXTURES[level.scenarioId];
    expect(solvedIn(level, solution.slice(0, -1))).toBeNull();
    expect(solvedIn(level, [...solution, solution[0]])).toBeNull();
    expect(solvedIn(level, [[0, 12], ...solution])).toBeNull();
    expect(solvedIn(findSumazoLevel("sumazo-010")!, solution)).toBeNull();
    expect(solvedIn({ ...level, limit: level.knownMinimumMoves - 1 }, solution)).toBeNull();
    expect(findSumazoLevel("sumazo-061")).toBeUndefined();
  });

  it("takes thought: joining the biggest pair every time solves only a few, none of them late in the list", () => {
    const solved = SUMAZO_LEVELS.flatMap((level, i) => {
      const game = phone.deal(level.seed);
      while (game.top < level.goal && game.path.length < level.limit) {
        const options = legal(game.cells);
        if (!options.length) break;
        const [from, to] = options.reduce((most, move) => (game.cells[move[0]] > game.cells[most[0]] ? move : most));
        phone.move(game, from, to);
      }
      return game.top >= level.goal ? [i + 1] : [];
    });
    expect(solved.length).toBeLessThanOrEqual(12);
    expect(solved.filter((n) => n > 40)).toEqual([]);
  });

  it("is what the builder makes: its first two deals come out the same again", () => {
    const slots = [1, 2].map((slot) => ({ slot, ...builder.buildSlot(slot) }));
    const made = builder.levelsFrom(slots, 1);
    expect(made.map((m: any) => m.level)).toEqual(SUMAZO_LEVELS.slice(0, 2));
    expect(made.map((m: any) => m.solution)).toEqual([FIXTURES["sumazo-001"], FIXTURES["sumazo-002"]]);
  });
});

// --- what reaches the profile ---------------------------------------------------------------------------------------------------

const level = SUMAZO_LEVELS[0];
const solution = FIXTURES[level.scenarioId];
const levelClaim = { game: "sumazo" as const, levelId: level.scenarioId, path: solution };

describe("a claim", () => {
  it("is moves for a level, or moves of an endless game; only those fields are kept", () => {
    const run = { game: "sumazo", seed: 9, path: [[0, 1]] };
    expect(readClaims({ claims: [{ ...levelClaim, moves: 1 }, { ...run, score: 999999 }] })).toEqual([levelClaim, run]);
  });

  it.each([
    ["no level and no seed", { path: [[0, 1]] }],
    ["moves that are not a list", { seed: 1, path: "0-1" }],
    ["no moves", { seed: 1, path: [] }],
    ["a move of three squares", { seed: 1, path: [[0, 1, 2]] }],
    ["a square off the board", { seed: 1, path: [[0, 25]] }],
    ["half a square", { seed: 1, path: [[0, 1.5]] }],
    ["a square as text", { seed: 1, path: [[0, "1"]] }],
    ["a negative seed", { seed: -1, path: [[0, 1]] }],
    ["a seed past 32 bits", { seed: 4294967296, path: [[0, 1]] }],
    ["a level id that is not text", { levelId: 7, path: [[0, 1]] }],
    ["a level id far too long", { levelId: "x".repeat(41), path: [[0, 1]] }],
    ["a level path longer than any limit", { levelId: "sumazo-001", path: Array(401).fill([0, 1]) }],
    ["a game longer than is counted", { seed: 1, path: Array(20001).fill([0, 1]) }],
  ])("refuses %s, and with it the whole request", (_label, claim) => {
    expect(readClaims({ claims: [levelClaim, { game: "sumazo", ...claim }] })).toBeNull();
  });

  it("has a shape the move list can be checked with", () => {
    expect(isPath([[0, 1]], 1)).toBe(true);
    expect(isPath([[0, 1], [1, 2]], 1)).toBe(false);
    expect(isPath(null, 5)).toBe(false);
    expect([isSeed(0), isSeed(4294967295), isSeed(1.5), isSeed("1")]).toEqual([true, true, false, false]);
  });
});

describe("saving", () => {
  let progress: InMemoryPuzzleProgressRepository;
  const none = { getAttempt: async () => null };
  const save = (member: string, claims: CompletionClaim[]) => recordSolved({ progress, attempts: { towers: none, rutas: none } }, member, claims);

  beforeEach(() => {
    progress = new InMemoryPuzzleProgressRepository();
  });

  it("saves a level whose moves solve it, for that member only", async () => {
    expect(await save("ana", [levelClaim])).toEqual({ saved: 1 });
    expect(await save("ana", [levelClaim])).toEqual({ saved: 1 });
    expect(await progress.listForMember("ana")).toEqual([{ game: "sumazo", levelId: "sumazo-001", bestMoves: level.knownMinimumMoves }]);
    expect(await progress.listForMember("beto")).toEqual([]);
  });

  it("skips moves that do not solve it, and a level that does not exist", async () => {
    expect(await save("ana", [
      { ...levelClaim, path: solution.slice(0, -1) },
      { ...levelClaim, levelId: "sumazo-002" },
      { ...levelClaim, levelId: "sumazo-999" },
    ])).toEqual({ saved: 0 });
    expect(await progress.listForMember("ana")).toEqual([]);
  });

  it("works the score of an endless game out from its moves, and keeps the best", async () => {
    const long = randomGame(11);
    const short = long.slice(0, 5);
    const worth = replaySolo(11, long, { maxMoves: 100000 });
    expect(await save("ana", [{ game: "sumazo", seed: 11, path: short }])).toEqual({ saved: 1 });
    await save("ana", [{ game: "sumazo", seed: 11, path: long }]);
    await save("ana", [{ game: "sumazo", seed: 11, path: short }]);
    expect(await progress.listRecords("ana")).toEqual([{ game: "sumazo", bestScore: worth.score, bestTile: worth.top }]);
    expect(await progress.listRecords("beto")).toEqual([]);
    expect(await save("beto", [{ game: "sumazo", seed: 11, path: [[0, 12]] }])).toEqual({ saved: 0 });
    expect(await progress.listRecords("beto")).toEqual([]);
  });
});

// --- the route ----------------------------------------------------------------------------------------------------------------

const shared = vi.hoisted(() => ({ progress: null as any }));
vi.mock("@/lib/gaming/towers/db/supabaseTowersRepository", () => ({ SupabaseTowersRepository: class {} }));
vi.mock("@/lib/gaming/rutas/db/supabaseRutasRepository", () => ({ SupabaseRutasRepository: class {} }));
vi.mock("@/lib/gaming/puzzles/db/supabasePuzzleProgressRepository", () => ({ SupabasePuzzleProgressRepository: class { constructor() { return shared.progress; } } }));
vi.mock("@/lib/gaming/predictions/httpAuth", async () => {
  const { NextResponse } = await import("next/server");
  return {
    getSupabaseCredentials: () => ({ url: "http://supabase.test", serviceKey: "test" }),
    requireGamingMember: async (request: Request) => {
      const member = /^Bearer (ana|beto)$/.exec(request.headers.get("authorization") || "")?.[1];
      return member ? { gamingMemberId: member } : { errorResponse: NextResponse.json({ error: "no" }, { status: 401 }) };
    },
  };
});

describe("/api/gaming/puzzles/progress with Sumazo", () => {
  const url = "http://gaming.test/api/gaming/puzzles/progress";
  const as = { Authorization: "Bearer ana" };
  const post = async (body: unknown) => {
    const { POST } = await import("../app/api/gaming/puzzles/progress/route");
    return (await POST(new Request(url, { method: "POST", headers: as, body: JSON.stringify(body) })))!;
  };
  const get = async () => {
    const { GET } = await import("../app/api/gaming/puzzles/progress/route");
    return (await GET(new Request(url, { headers: as })))!;
  };
  const solved = [{ game: "sumazo", levelId: "sumazo-001", bestMoves: level.knownMinimumMoves }];

  beforeEach(() => {
    shared.progress = new InMemoryPuzzleProgressRepository();
  });

  it("plays the moves again, saves the level and the record, and answers with both lists", async () => {
    const game = randomGame(4).slice(0, 8);
    const worth = replaySolo(4, game, { maxMoves: 100 });
    const records = [{ game: "sumazo", bestScore: worth.score, bestTile: worth.top }];
    const response = await post({ claims: [levelClaim, { game: "sumazo", seed: 4, path: game }] });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ saved: 2, solved, records });
    expect(await (await get()).json()).toEqual({ solved, records });
  });

  it("refuses a claim it cannot read", async () => {
    expect((await post({ claims: [{ game: "sumazo", path: solution }] })).status).toBe(400);
  });

  it("still answers with the levels when the records cannot be read", async () => {
    await post({ claims: [levelClaim] });
    shared.progress.listRecords = async () => {
      throw new Error("no table");
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await get();
    quiet.mockRestore();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ solved, records: [] });
  });
});

describe("the migration", () => {
  const sql = read("supabase/migrations/20261229130000_sumazo_solo.sql");
  const code = sql.replace(/^\s*--.*$/gm, "");

  it("keeps the record table and its function away from every browser role", () => {
    expect(code).toContain("alter table public.solo_score_records enable row level security;");
    expect(code).toContain("revoke all on table public.solo_score_records from public, anon, authenticated;");
    expect(code).toContain("revoke execute on function public.record_solo_score(uuid, text, integer, integer) from public, anon, authenticated;");
    expect([...code.matchAll(/grant [^;]+ to ([^;]+);/g)].map((m) => m[1])).toEqual(["service_role", "service_role"]);
    expect(code).not.toMatch(/create policy|security definer/i);
    expect(code).toContain("on delete cascade");
  });

  it("changes no saved row: it lets the progress table take 'sumazo' and adds the rest", () => {
    expect(code).not.toMatch(/\b(truncate|delete from|drop table|drop column|drop function|update public\.)/i);
    expect([...code.matchAll(/\bdrop\s+\w+\s+(\w+)/gi)].map((m) => m[1])).toEqual(["puzzle_level_progress_game_valid"]);
    expect(code).toContain("check (game in ('towers', 'rutas', 'sumazo'));");
  });

  it("is what the repository calls", () => {
    const repository = read("lib/gaming/puzzles/db/supabasePuzzleProgressRepository.ts");
    for (const name of ["p_gaming_member_id", "p_game", "p_score", "p_tile"]) {
      expect(code).toContain(name + " ");
      expect(repository).toContain(name + ":");
    }
    expect(repository).toContain('rpc("record_solo_score"');
    expect(repository).toContain('from("solo_score_records")');
  });
});
