import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryPuzzleProgressRepository } from "../lib/gaming/puzzles/db/inMemoryPuzzleProgressRepository";
import { recordSolved } from "../lib/gaming/puzzles/recordSolved";
import { applyMove as applyRutasMove } from "../lib/gaming/rutas/applyMove";
import { InMemoryRutasRepository } from "../lib/gaming/rutas/db/inMemoryRutasRepository";
import { initialPositions, isComplete as rutasIsComplete, validateAndApplyMove as rutasMove } from "../lib/gaming/rutas/geometry";
import { findScenario as findRutas, RUTAS_LEVELS, RUTAS_SCENARIOS } from "../lib/gaming/rutas/scenarios";
import { startAttempt as startRutas } from "../lib/gaming/rutas/startAttempt";
import type { RutasDirection, RutasScenario } from "../lib/gaming/rutas/types";
import { applyMove } from "../lib/gaming/towers/applyMove";
import { InMemoryTowersRepository } from "../lib/gaming/towers/db/inMemoryTowersRepository";
import { initialStacks, isComplete, validateAndApplyMove } from "../lib/gaming/towers/moveLogic";
import { findScenario, TOWERS_LEVELS, TOWERS_SCENARIOS } from "../lib/gaming/towers/scenarios";
import { startAttempt } from "../lib/gaming/towers/startAttempt";
import type { TowersScenario, TowersStacks } from "../lib/gaming/towers/types";

/** The level lists of URBANO Towers and URBANO Rutas, and the saving of a member's progress through them. */

const SOLUTIONS: Record<string, Array<[string, RutasDirection, number]>> = JSON.parse(
  readFileSync(path.join(process.cwd(), "__tests__/fixtures/rutasSolutions.json"), "utf8")
);
const generator = createRequire(import.meta.url)("../scripts/buildPuzzleLevels.cjs");

/** A shortest way to finish, searching with the server's own move rule. */
function shortestTowers(scenario: TowersScenario): Array<[string, string]> {
  const start = initialStacks(scenario);
  const from = new Map<string, { key: string; move: [string, string] } | null>([[JSON.stringify(start), null]]);
  let frontier: TowersStacks[] = [start];
  while (frontier.length) {
    const next: TowersStacks[] = [];
    for (const stacks of frontier) {
      if (isComplete(scenario, stacks)) {
        const way: Array<[string, string]> = [];
        for (let step = from.get(JSON.stringify(stacks)); step; step = from.get(step.key)) way.unshift(step.move);
        return way;
      }
      const key = JSON.stringify(stacks);
      for (const source of scenario.towerIds) {
        for (const target of scenario.towerIds) {
          const result = validateAndApplyMove(scenario, stacks, source, target);
          if (!result.legal) continue;
          const reached = JSON.stringify(result.resultingStacks);
          if (from.has(reached)) continue;
          from.set(reached, { key, move: [source, target] });
          next.push(result.resultingStacks!);
        }
      }
    }
    frontier = next;
  }
  throw new Error("no way out: " + scenario.scenarioId);
}

function fewestRutas(scenario: RutasScenario): number {
  let frontier = [initialPositions(scenario)];
  const seen = new Set([JSON.stringify(frontier[0])]);
  for (let moves = 0; frontier.length; moves++) {
    const next: typeof frontier = [];
    for (const positions of frontier) {
      if (rutasIsComplete(scenario, positions)) return moves;
      for (const piece of scenario.pieces.filter((p) => p.isRequired)) {
        for (const direction of ["N", "S", "E", "W"] as const) {
          for (let distance = 1; distance <= scenario.boardWidth + scenario.boardHeight; distance++) {
            const result = rutasMove(scenario, positions, piece.pieceId, direction, distance);
            if (!result.legal) continue;
            const key = JSON.stringify(result.resultingPositions);
            if (seen.has(key)) continue;
            seen.add(key);
            next.push(result.resultingPositions!);
          }
        }
      }
    }
    frontier = next;
  }
  return -1;
}

describe.each([
  ["Towers", TOWERS_LEVELS, TOWERS_SCENARIOS, "towers-v2-"] as const,
  ["Rutas", RUTAS_LEVELS, RUTAS_SCENARIOS, "rutas-v2-"] as const,
])("%s: the level list", (name, levels, scenarios, prefix) => {
  it("has at least 50 levels, numbered in order, each id used once", () => {
    expect(levels.length).toBeGreaterThanOrEqual(50);
    expect(levels.map((l) => l.scenarioId)).toEqual(levels.map((_, i) => prefix + String(i + 1).padStart(3, "0")));
    expect(new Set(scenarios.map((s) => s.scenarioId)).size).toBe(scenarios.length);
  });

  it("keeps the three original scenarios beside the levels, for Race and for attempts already played", () => {
    expect(scenarios.slice(0, 3).map((s) => s.scenarioId)).toEqual(["001", "002", "003"].map((n) => `${name.toLowerCase()}-${n}`));
    expect(scenarios.slice(3)).toEqual(levels);
  });
});

describe("Towers levels", () => {
  it("are all legal starting positions", () => {
    for (const level of TOWERS_LEVELS) {
      const all = Object.values(level.initialStacks).flat().sort((a, b) => a - b);
      expect(all, level.scenarioId).toEqual(all.map((_, i) => i + 1));
      for (const stack of Object.values(level.initialStacks)) {
        expect(stack, level.scenarioId).toEqual([...stack].sort((a, b) => b - a));
      }
      expect(isComplete(level, initialStacks(level)), level.scenarioId).toBe(false);
      expect(findScenario(level.scenarioId, level.scenarioVersion)).toBe(level);
    }
    expect(new Set(TOWERS_LEVELS.map((l) => JSON.stringify([l.initialStacks, l.destinationTowerId]))).size).toBe(TOWERS_LEVELS.length);
  });

  it("state exactly the fewest moves each one takes", () => {
    for (const level of TOWERS_LEVELS) expect(shortestTowers(level).length, level.scenarioId).toBe(level.knownMinimumMoves);
  });

  it("start small and grow fast: more pieces and longer solutions as the list goes on", () => {
    const pieces = TOWERS_LEVELS.map((l) => Object.values(l.initialStacks).flat().length);
    expect(pieces).toEqual([...pieces].sort((a, b) => a - b));
    const moves = TOWERS_LEVELS.map((l) => l.knownMinimumMoves!);
    expect(moves).toEqual([...moves].sort((a, b) => a - b));
    // Only the first levels are gentle: the Founder found the first eleven of the earlier curve far too easy.
    expect(moves[0]).toBeLessThanOrEqual(7);
    expect(moves[9]).toBeGreaterThanOrEqual(30);
    expect(moves[19]).toBeGreaterThanOrEqual(60);
    expect(moves[39]).toBeGreaterThanOrEqual(120);
    expect(moves[moves.length - 1]).toBe(255);
  });
});

describe("Rutas levels", () => {
  it("are all well formed boards: nothing overlaps or hangs off, and every piece has its exit", () => {
    for (const level of RUTAS_LEVELS) {
      const cells = level.pieces.flatMap((p) =>
        Array.from({ length: p.footprint.width * p.footprint.height }, (_, i) => ({
          col: p.startAnchor.col + (i % p.footprint.width),
          row: p.startAnchor.row + Math.floor(i / p.footprint.width),
        }))
      );
      expect(cells.every((c) => c.col >= 0 && c.col < level.boardWidth && c.row >= 0 && c.row < level.boardHeight), level.scenarioId).toBe(true);
      expect(new Set(cells.map((c) => `${c.col},${c.row}`)).size, level.scenarioId).toBe(cells.length);
      expect(new Set(level.pieces.map((p) => p.pieceId)).size).toBe(level.pieces.length);
      expect(new Set(level.gates.map((g) => g.edge + g.position)).size, level.scenarioId).toBe(level.gates.length);
      for (const piece of level.pieces.filter((p) => p.isRequired)) {
        expect(level.gates.some((g) => g.identity === piece.identity), level.scenarioId).toBe(true);
      }
      expect(findRutas(level.scenarioId, level.scenarioVersion)).toBe(level);
    }
  });

  it("can all be solved in the stated number of moves, under the server's own rules", () => {
    for (const level of RUTAS_LEVELS) {
      let positions = initialPositions(level);
      const solution = SOLUTIONS[level.scenarioId];
      for (const [pieceId, direction, distance] of solution) {
        const result = rutasMove(level, positions, pieceId, direction, distance);
        expect(result.legal, `${level.scenarioId} ${pieceId} ${direction} ${distance}`).toBe(true);
        positions = result.resultingPositions!;
      }
      expect(rutasIsComplete(level, positions), level.scenarioId).toBe(true);
      expect(solution.length, level.scenarioId).toBe(level.knownMinimumMoves);
    }
  });

  // The builder's search and the server's rules agree where both can be run in full, so its "fewest moves" can be trusted for the rest.
  it("state the fewest moves: checked with the server's rules on the small boards, and with the builder's search on a sample", () => {
    for (const level of RUTAS_LEVELS.slice(0, 8)) expect(fewestRutas(level), level.scenarioId).toBe(level.knownMinimumMoves);
    // Every fifth board and the last one: searching all sixty again would take longer than the rest of the suite's file.
    for (const level of RUTAS_LEVELS.filter((_, i) => i % 5 === 0 || i === RUTAS_LEVELS.length - 1)) {
      const size = level.boardWidth;
      const at = (p: (typeof level.pieces)[number]) => p.startAnchor.row * size + p.startAnchor.col;
      const found = generator.solve(
        { size, walls: level.pieces.filter((p) => !p.isRequired).map(at), gates: level.gates },
        level.pieces.filter((p) => p.isRequired).map((p) => ({ id: p.pieceId, identity: p.identity, w: p.footprint.width, h: p.footprint.height, at: at(p) }))
      );
      expect(found?.moves, level.scenarioId).toBe(level.knownMinimumMoves);
    }
  });

  it("get longer fast as the list goes on", () => {
    const tens = Array.from({ length: Math.floor(RUTAS_LEVELS.length / 10) }, (_, i) =>
      RUTAS_LEVELS.slice(i * 10, i * 10 + 10).reduce((sum, l) => sum + l.knownMinimumMoves!, 0) / 10
    );
    expect(tens).toEqual([...tens].sort((a, b) => a - b));
    const moves = RUTAS_LEVELS.map((l) => l.knownMinimumMoves!);
    expect(moves[0]).toBeLessThanOrEqual(3);
    expect(moves[4]).toBeGreaterThanOrEqual(7);
    expect(moves[9]).toBeGreaterThanOrEqual(11);
    expect(moves[29]).toBeGreaterThanOrEqual(25);
    expect(moves[59]).toBeGreaterThanOrEqual(50);
  });
});

// --- saving progress ----------------------------------------------------------------------------------------------------------

let towers: InMemoryTowersRepository;
let rutas: InMemoryRutasRepository;
let progress: InMemoryPuzzleProgressRepository;
let key = 0;
const nextKey = () => `key-${++key}`;

beforeEach(() => {
  towers = new InMemoryTowersRepository();
  rutas = new InMemoryRutasRepository();
  progress = new InMemoryPuzzleProgressRepository();
});

/** Fewest moves of the first level of each game. */
const FIRST_TOWERS = TOWERS_LEVELS[0].knownMinimumMoves!;
const FIRST_RUTAS = RUTAS_LEVELS[0].knownMinimumMoves!;

/** Plays the first Towers level (the whole stack on the first tower) to the end; `detour` adds two moves that cancel out. */
async function playTowers(detour = false): Promise<string> {
  const { attempt } = await startAttempt(towers, { scenarioId: "towers-v2-001", scenarioVersion: 1 });
  const moves = shortestTowers(TOWERS_LEVELS[0]);
  if (detour) moves.unshift(["T1", "T2"], ["T2", "T1"]);
  for (const [fromTowerId, toTowerId] of moves) await applyMove(towers, { attemptId: attempt.attemptId, fromTowerId, toTowerId, idempotencyKey: nextKey() });
  return attempt.attemptId;
}

async function playRutas(number: number): Promise<string> {
  const level = RUTAS_LEVELS[number - 1];
  const { attempt } = await startRutas(rutas, { scenarioId: level.scenarioId, scenarioVersion: 1 });
  for (const [pieceId, direction, distance] of SOLUTIONS[level.scenarioId]) {
    await applyRutasMove(rutas, { attemptId: attempt.attemptId, pieceId, direction, distance, idempotencyKey: nextKey() });
  }
  return attempt.attemptId;
}

describe("saving a level as solved", () => {
  const save = (member: string, claims: Array<{ game: "towers" | "rutas"; attemptId: string }>) =>
    recordSolved({ progress, attempts: { towers, rutas } }, member, claims);

  it("saves what the server's own attempt records show as completed, for that member only", async () => {
    const claims = [
      { game: "towers" as const, attemptId: await playTowers() },
      { game: "rutas" as const, attemptId: await playRutas(1) },
    ];
    expect(await save("ana", claims)).toEqual({ saved: 2 });
    expect(await progress.listForMember("ana")).toEqual([
      { game: "towers", levelId: "towers-v2-001", bestMoves: FIRST_TOWERS },
      { game: "rutas", levelId: "rutas-v2-001", bestMoves: FIRST_RUTAS },
    ]);
    expect(await progress.listForMember("beto")).toEqual([]);
  });

  it("skips an attempt still in play, one that does not exist, one of the wrong game and one that is not a level", async () => {
    const { attempt } = await startAttempt(towers, { scenarioId: "towers-v2-001", scenarioVersion: 1 });
    const original = await playTowers();
    const { attempt: old } = await startAttempt(towers, { scenarioId: "towers-001", scenarioVersion: 1 });
    for (const [from, to] of [["T1", "T3"], ["T1", "T2"], ["T3", "T2"], ["T1", "T3"], ["T2", "T1"], ["T2", "T3"], ["T1", "T3"]]) {
      await applyMove(towers, { attemptId: old.attemptId, fromTowerId: from, toTowerId: to, idempotencyKey: nextKey() });
    }
    expect((await towers.getAttempt(old.attemptId))!.outcome).toBe("COMPLETE");
    expect(await save("ana", [
      { game: "towers", attemptId: attempt.attemptId },
      { game: "towers", attemptId: "00000000-0000-4000-8000-000000000000" },
      { game: "rutas", attemptId: original },
      { game: "towers", attemptId: old.attemptId },
    ])).toEqual({ saved: 0 });
    expect(await progress.listForMember("ana")).toEqual([]);
  });

  it("keeps the fewest moves when a level is solved again, and can be sent the same claim twice", async () => {
    const clumsy = await playTowers(true);
    const clean = await playTowers();
    await save("ana", [{ game: "towers", attemptId: clumsy }]);
    expect((await progress.listForMember("ana"))[0].bestMoves).toBe(FIRST_TOWERS + 2);
    await save("ana", [{ game: "towers", attemptId: clean }]);
    await save("ana", [{ game: "towers", attemptId: clumsy }, { game: "towers", attemptId: clean }]);
    expect(await progress.listForMember("ana")).toEqual([{ game: "towers", levelId: "towers-v2-001", bestMoves: FIRST_TOWERS }]);
  });
});

// --- the route ----------------------------------------------------------------------------------------------------------------

const shared = vi.hoisted(() => ({ towers: null as any, rutas: null as any, progress: null as any }));
vi.mock("@/lib/gaming/towers/db/supabaseTowersRepository", () => ({ SupabaseTowersRepository: class { constructor() { return shared.towers; } } }));
vi.mock("@/lib/gaming/rutas/db/supabaseRutasRepository", () => ({ SupabaseRutasRepository: class { constructor() { return shared.rutas; } } }));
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

describe("/api/gaming/puzzles/progress", () => {
  const url = "http://gaming.test/api/gaming/puzzles/progress";
  const as = (member: string | null) => (member ? { Authorization: `Bearer ${member}` } : undefined);
  const post = async (member: string | null, body: unknown) => {
    const { POST } = await import("../app/api/gaming/puzzles/progress/route");
    return (await POST(new Request(url, { method: "POST", headers: as(member), body: typeof body === "string" ? body : JSON.stringify(body) })))!;
  };
  const get = async (member: string | null) => {
    const { GET } = await import("../app/api/gaming/puzzles/progress/route");
    return (await GET(new Request(url, { headers: as(member) })))!;
  };

  beforeEach(() => {
    shared.towers = towers;
    shared.rutas = rutas;
    shared.progress = progress;
  });

  it("answers nobody without a session, and never lets a cache keep an answer", async () => {
    for (const response of [await get(null), await post(null, { claims: [] })]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("saves the claimed levels for the signed-in member and lists only theirs", async () => {
    const attemptId = await playTowers();
    const saved = await post("ana", { claims: [{ game: "towers", attemptId }], gamingMemberId: "beto" });
    expect(saved.status).toBe(200);
    expect(saved.headers.get("cache-control")).toBe("no-store");
    expect(await saved.json()).toEqual({ saved: 1, solved: [{ game: "towers", levelId: "towers-v2-001", bestMoves: FIRST_TOWERS }], records: [] });
    expect(await (await get("ana")).json()).toEqual({ solved: [{ game: "towers", levelId: "towers-v2-001", bestMoves: FIRST_TOWERS }], records: [] });
    expect(await (await get("beto")).json()).toEqual({ solved: [], records: [] });
  });

  it.each([
    ["not JSON", "claims"],
    ["no claims", {}],
    ["an empty list", { claims: [] }],
    ["too many", { claims: Array.from({ length: 61 }, () => ({ game: "towers", attemptId: "00000000-0000-4000-8000-000000000000" })) }],
    ["an unknown game", { claims: [{ game: "chess", attemptId: "00000000-0000-4000-8000-000000000000" }] }],
    ["an id that is not an attempt id", { claims: [{ game: "towers", attemptId: "1 or 1=1" }] }],
    ["a level and no attempt", { claims: [{ game: "towers", levelId: "towers-v2-001" }] }],
  ])("refuses %s", async (_label, body) => {
    const response = await post("ana", body);
    expect(response.status).toBe(400);
    expect(await progress.listForMember("ana")).toEqual([]);
  });

  it("says so when it cannot save, so the page keeps the claim", async () => {
    const attemptId = await playTowers();
    shared.progress = { listForMember: async () => [], recordSolved: async () => { throw new Error("no table"); } };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await post("ana", { claims: [{ game: "towers", attemptId }] })).status).toBe(500);
    quiet.mockRestore();
  });
});

describe("the migration that stores progress", () => {
  const sql = readFileSync(path.join(process.cwd(), "supabase/migrations/20261227140000_puzzle_level_progress.sql"), "utf8");
  const code = sql.replace(/^\s*--.*$/gm, "");

  it("keeps the table and its function away from every browser role", () => {
    expect(code).toContain("alter table public.puzzle_level_progress enable row level security;");
    expect(code).toContain("revoke all on table public.puzzle_level_progress from public, anon, authenticated;");
    expect(code).toContain("revoke execute on function public.record_puzzle_level_solved(uuid, text, text, integer) from public, anon, authenticated;");
    expect([...code.matchAll(/grant [^;]+ to ([^;]+);/g)].map((m) => m[1])).toEqual(["service_role", "service_role"]);
    expect(code).not.toMatch(/create policy|security definer/i);
  });

  it("only adds, so it can be applied before the pages are published", () => {
    expect(code).not.toMatch(/\b(drop|truncate|delete from|alter table (?!public\.puzzle_level_progress))/i);
    expect(code).toContain("on delete cascade");
  });

  it("is what the repository calls", () => {
    const repository = readFileSync(path.join(process.cwd(), "lib/gaming/puzzles/db/supabasePuzzleProgressRepository.ts"), "utf8");
    for (const name of ["p_gaming_member_id", "p_game", "p_level_id", "p_moves"]) {
      expect(code).toContain(name + " ");
      expect(repository).toContain(name + ":");
    }
    expect(repository).toContain('rpc("record_puzzle_level_solved"');
    expect(repository).toContain('from("puzzle_level_progress")');
  });
});
