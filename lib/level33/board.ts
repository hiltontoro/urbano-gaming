import type { Board, Space, SpaceArea, SpaceKind } from "./types";

/**
 * The Level 33 board (Product/Level_33_Experience.md, section 5).
 *
 * 33 spaces: a ring of 24 (ids 0–23, 0 is Start), Route A (24–27), Route B
 * (28–31) and the Center (32). Two ring spaces are Crossroads: one opens
 * Route A, the other Route B. A route leads only to the Center, and the
 * Center leads only to Start (BD-2, TN-6).
 *
 * The layout below is data. The drawing of the board (a square ring with
 * the routes inside) is presentation and never changes these rules (BD-3).
 *
 * Tokens: "S" Start, "XA"/"XB" Crossroads, "T" Truth or Dare, "D" Duel,
 * "R+" lucky wheel, "R-" bad wheel, "C" Choice, "+n"/"-n" a points space, "!n" a trap that
 * takes n points (SP-8).
 */

export interface BoardParams {
  centerBonus: number;
  /** 24 tokens, index = space id. */
  ring: readonly string[];
  /** 4 tokens each. */
  routeA: readonly string[];
  routeB: readonly string[];
}

export const RING_LENGTH = 24;
export const ROUTE_LENGTH = 4;
export const BOARD_SIZE = RING_LENGTH + 2 * ROUTE_LENGTH + 1;

/**
 * BD-5 in force (spec tuning log T-2 and T-3). The Center pays +10, but
 * only to a move that ends exactly on it, so it is rare and depends on the
 * die. The routes cost points on the way. Two traps take 5 points from
 * whoever lands on them by bad luck: one before the first Crossroads and
 * one after the second, so no route choice avoids both. Two lucky spaces
 * of +5 sit right after each Crossroads on the ring side, which keeps the
 * ring and the routes even (BD-6).
 *
 * Founder, 2026-12-14: two points spaces became duels (ids 12 and 22), so a
 * duel comes up more often and each side of the board has one.
 */
export const STANDARD_PARAMS: BoardParams = {
  centerBonus: 10,
  ring: [
    "S", "+1", "T", "+2", "!5", "D", "+1", "R+",
    "XA", "+5", "-2", "T", "D", "-1", "C", "+2",
    "XB", "D", "+5", "!5", "R-", "T", "D", "-2",
  ],
  routeA: ["-2", "-3", "R-", "D"],
  routeB: ["T", "-3", "C", "-1"],
};

function parseToken(token: string, id: number, area: SpaceArea): Omit<Space, "next"> {
  const base = { id, area, points: 0 };
  switch (token) {
    case "S":
      return { ...base, kind: "START" };
    case "XA":
    case "XB":
      return { ...base, kind: "CROSSROADS" };
    case "T":
      return { ...base, kind: "TRUTH_OR_DARE" };
    case "D":
      return { ...base, kind: "DUEL" };
    case "R+":
      return { ...base, kind: "ROULETTE", wheel: "GOOD" };
    case "R-":
      return { ...base, kind: "ROULETTE", wheel: "BAD" };
    case "C":
      return { ...base, kind: "CHOICE" };
    default: {
      if (/^[+-]\d+$/.test(token)) {
        return { ...base, kind: "POINTS", points: Number(token) };
      }
      if (/^!\d+$/.test(token)) {
        return { ...base, kind: "TRAP", points: -Number(token.slice(1)) };
      }
      throw new Error(`Unknown board token: ${token}`);
    }
  }
}

export function buildBoard(params: BoardParams = STANDARD_PARAMS): Board {
  if (params.ring.length !== RING_LENGTH) {
    throw new Error(`The ring needs ${RING_LENGTH} spaces`);
  }
  if (params.routeA.length !== ROUTE_LENGTH || params.routeB.length !== ROUTE_LENGTH) {
    throw new Error(`Each route needs ${ROUTE_LENGTH} spaces`);
  }
  const routeAStart = RING_LENGTH;
  const routeBStart = RING_LENGTH + ROUTE_LENGTH;
  const centerId = BOARD_SIZE - 1;
  const spaces: Space[] = [];

  params.ring.forEach((token, id) => {
    const space = parseToken(token, id, "RING");
    let next: number[] = [(id + 1) % RING_LENGTH];
    if (token === "XA") next = [next[0], routeAStart];
    if (token === "XB") next = [next[0], routeBStart];
    spaces.push({ ...space, next });
  });
  const addRoute = (tokens: readonly string[], first: number, area: SpaceArea) => {
    tokens.forEach((token, i) => {
      const id = first + i;
      const last = i === tokens.length - 1;
      spaces.push({ ...parseToken(token, id, area), next: [last ? centerId : id + 1] });
    });
  };
  addRoute(params.routeA, routeAStart, "ROUTE_A");
  addRoute(params.routeB, routeBStart, "ROUTE_B");
  spaces.push({ id: centerId, kind: "CENTER", area: "CENTER", points: 0, next: [0] });

  return { spaces, startId: 0, centerId, centerBonus: params.centerBonus };
}

/** The board the game uses. */
export const STANDARD_BOARD: Board = buildBoard(STANDARD_PARAMS);

/** Counts spaces by kind (and by points value for POINTS spaces). */
export function composition(board: Board, area?: SpaceArea): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const space of board.spaces) {
    if (area && space.area !== area) continue;
    const key = space.kind === "POINTS" ? (space.points > 0 ? `+${space.points}` : `${space.points}`) : space.kind;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** Structural problems of a board; an empty list means it is playable. */
export function validateBoard(board: Board): string[] {
  const problems: string[] = [];
  const { spaces } = board;
  if (spaces.length !== BOARD_SIZE) problems.push(`expected ${BOARD_SIZE} spaces, found ${spaces.length}`);
  spaces.forEach((space, index) => {
    if (space.id !== index) problems.push(`space at index ${index} has id ${space.id}`);
    if (space.next.length === 0) problems.push(`space ${space.id} has no next space`);
    for (const target of space.next) {
      if (!Number.isInteger(target) || target < 0 || target >= spaces.length) {
        problems.push(`space ${space.id} points at ${target}, which does not exist`);
      }
    }
    const fork = space.next.length > 1;
    if (fork !== (space.kind === "CROSSROADS")) {
      problems.push(`space ${space.id}: only a Crossroads may have more than one next space`);
    }
    if (space.kind === "CROSSROADS" && space.next.length !== 2) {
      problems.push(`crossroads ${space.id} must offer exactly two routes`);
    }
    if (space.kind === "POINTS" && space.points === 0) problems.push(`points space ${space.id} gives nothing`);
    if ((space.kind === "ROULETTE") !== (space.wheel !== undefined)) problems.push(`space ${space.id}: a Roulette, and only a Roulette, names its wheel`);
    if (space.kind === "TRAP" && !(space.points < 0)) problems.push(`trap ${space.id} must take points`);
    if (space.kind !== "POINTS" && space.kind !== "TRAP" && space.points !== 0) {
      problems.push(`space ${space.id} carries points but is not a points space`);
    }
  });
  const count = (kind: SpaceKind) => spaces.filter((s) => s.kind === kind).length;
  if (count("START") !== 1) problems.push("there must be exactly one Start");
  if (count("CENTER") !== 1) problems.push("there must be exactly one Center");
  if (count("CROSSROADS") !== 2) problems.push("there must be exactly two Crossroads");
  if (spaces[board.startId]?.kind !== "START") problems.push("startId does not name the Start space");
  if (spaces[board.centerId]?.kind !== "CENTER") problems.push("centerId does not name the Center space");
  if (spaces[board.centerId] && spaces[board.centerId].next.join() !== String(board.startId)) {
    problems.push("the Center must lead to Start");
  }

  const reach = (from: number, edges: (id: number) => readonly number[]): Set<number> => {
    const seen = new Set<number>([from]);
    const queue = [from];
    while (queue.length > 0) {
      const id = queue.shift() as number;
      for (const target of edges(id)) {
        if (target >= 0 && target < spaces.length && !seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
    return seen;
  };
  const forward = reach(board.startId, (id) => spaces[id]?.next ?? []);
  if (forward.size !== spaces.length) problems.push("some spaces cannot be reached from Start");
  const reverse: number[][] = spaces.map(() => []);
  spaces.forEach((space) => space.next.forEach((t) => reverse[t]?.push(space.id)));
  const backFromCenter = reach(board.centerId, (id) => reverse[id] ?? []);
  if (backFromCenter.size !== spaces.length) problems.push("some spaces cannot lead to the Center");
  return problems;
}
