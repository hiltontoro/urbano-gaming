/**
 * URBANO Poker v1.1, two things a table needs so that one person who stops playing cannot hold everybody:
 *   1. a clock on the turn — the rule, what the table state tells, and the server acting (check, else fold) when it runs out;
 *   2. the creator ending the table at any moment, a hand in progress included.
 * Run against the in-memory repository and the real routes; the SQL function itself needs a real database
 * (pokerSupabaseRepository.contract.test.ts).
 */
import { randomUUID } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { startHand } from "../lib/gaming/poker/startHand";
import { applyPlayerAction } from "../lib/gaming/poker/applyPlayerAction";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { timeOutTurn } from "../lib/gaming/poker/timeOutTurn";
import { POKER_FIRST_TURN_EXTRA_MS, POKER_TURN_MS, turnRemainingMs } from "../lib/gaming/poker/pokerRules";
import { PokerTableClosedError, PokerTableHasActiveHandError, PokerTableNotFoundError } from "../lib/gaming/poker/types";
import type { JoinPokerTableResult } from "../lib/gaming/poker/types";
import { GET as stateRoute } from "../app/api/gaming/poker/tables/[identifier]/route";
import { POST as actionRoute } from "../app/api/gaming/poker/tables/[identifier]/action/route";
import { POST as closeRoute } from "../app/api/gaming/poker/tables/[identifier]/close/route";
import { POST as timeoutRoute } from "../app/api/gaming/poker/tables/[identifier]/turn-timeout/route";

const world = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock("@/lib/gaming/poker/db/supabasePokerRepository", () => ({
  SupabasePokerRepository: function () {
    return world.repo;
  },
}));

type Repo = InMemoryPokerRepository;

async function seated(repo: Repo, names: string[]) {
  const table = await createTable(repo);
  const players: JoinPokerTableResult[] = [];
  for (const name of names) players.push(await joinTable(repo, table.roomCode, name));
  return { table, players };
}
const chips = async (repo: Repo, pokerTableId: string) => (await repo.listSeatsForTable(pokerTableId)).map((s) => s.stack);
const total = async (repo: Repo, pokerTableId: string) => (await chips(repo, pokerTableId)).reduce((a, b) => a + b, 0);

const T = Date.parse("2026-12-19T15:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("turnRemainingMs: the rule", () => {
  const hand = (o: Record<string, unknown> = {}) => ({ street: "PRE_FLOP" as const, currentActorSeatNumber: 3, dealtAt: iso(T), ...o });
  const blinds = [
    { actionType: "POST_SMALL_BLIND", createdAt: iso(T) },
    { actionType: "POST_BIG_BLIND", createdAt: iso(T) },
  ];

  it("gives the first decision of a hand the turn plus the time the cards take to be dealt, from the deal", () => {
    expect(POKER_TURN_MS).toBe(45_000);
    expect(POKER_FIRST_TURN_EXTRA_MS).toBe(10_000);
    expect(turnRemainingMs(hand(), blinds, T)).toBe(55_000);
    expect(turnRemainingMs(hand(), blinds, T + 54_999)).toBe(1);
    expect(turnRemainingMs(hand(), blinds, T + 55_000)).toBe(0);
  });

  it("never goes below zero, however late it is asked", () => {
    expect(turnRemainingMs(hand(), blinds, T + 3_600_000)).toBe(0);
  });

  it("gives every later decision the turn alone, counted from the action before it", () => {
    const acted = [...blinds, { actionType: "CALL", createdAt: iso(T + 20_000) }];
    expect(turnRemainingMs(hand(), acted, T + 20_000)).toBe(45_000);
    expect(turnRemainingMs(hand(), acted, T + 30_000)).toBe(35_000);
    // The same instant with no decision made yet would still have the extra ten seconds: the grace ends with the first decision.
    expect(turnRemainingMs(hand(), blinds, T + 30_000)).toBe(25_000);
  });

  it("counts a new street from the action that ended the one before", () => {
    const acted = [...blinds, { actionType: "CALL", createdAt: iso(T + 10_000) }, { actionType: "CHECK", createdAt: iso(T + 12_000) }];
    expect(turnRemainingMs(hand({ street: "FLOP" }), acted, T + 12_000)).toBe(45_000);
  });

  it.each([
    ["no hand", null],
    ["nobody to act (everyone left is all-in)", hand({ currentActorSeatNumber: null })],
    ["a hand at showdown", hand({ street: "SHOWDOWN" })],
    ["a complete hand", hand({ street: "COMPLETE" })],
    ["a time that cannot be read", hand({ dealtAt: "not a time" })],
  ])("has no clock for %s", (_label, h) => {
    expect(turnRemainingMs(h as any, blinds, T)).toBeNull();
  });
});

describe("the table state tells the time left", () => {
  let repo: Repo;
  beforeEach(() => {
    repo = new InMemoryPokerRepository();
  });

  it("is the same figure for the player on turn, another seat and the host, and starts at 55 seconds", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    await startHand(repo, table.pokerTableId);
    for (const token of [players[0].participantToken, players[1].participantToken, table.hostToken]) {
      expect((await getTableState(repo, table.pokerTableId, token)).turnRemainingMs).toBe(55_000);
    }
    expect((await getTableState(repo, table.pokerTableId, table.hostToken, T + 20_000)).turnRemainingMs).toBe(35_000);
  });

  it("restarts at 45 seconds with each action", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    vi.setSystemTime(T + 20_000);
    await applyPlayerAction(repo, { pokerHandId: hand.pokerHandId, seatNumber: hand.currentActorSeatNumber!, actionType: "CALL", amount: null, idempotencyKey: randomUUID() });
    expect((await getTableState(repo, table.pokerTableId, players[0].participantToken)).turnRemainingMs).toBe(45_000);
  });

  it("has none without a hand, with a hand that is complete, or at a table that has ended", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).turnRemainingMs).toBeNull();

    const hand = await startHand(repo, table.pokerTableId);
    await applyPlayerAction(repo, { pokerHandId: hand.pokerHandId, seatNumber: hand.currentActorSeatNumber!, actionType: "FOLD", amount: null, idempotencyKey: randomUUID() });
    const next = (await getTableState(repo, table.pokerTableId, table.hostToken)).seats.find((s) => s.isCurrentActor)!;
    await applyPlayerAction(repo, { pokerHandId: hand.pokerHandId, seatNumber: next.seatNumber, actionType: "FOLD", amount: null, idempotencyKey: randomUUID() });
    const over = await getTableState(repo, table.pokerTableId, players[0].participantToken);
    expect(over.street).toBe("COMPLETE");
    expect(over.turnRemainingMs).toBeNull();

    await startHand(repo, table.pokerTableId);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).turnRemainingMs).toBe(55_000);
    await closeTable(repo, table.pokerTableId);
    const closed = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(closed.turnRemainingMs).toBeNull();
  });
});

describe("timeOutTurn: the server acts for a player whose time is up", () => {
  let repo: Repo;
  beforeEach(() => {
    repo = new InMemoryPokerRepository();
  });

  it("does nothing early, and says how long is left", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const before = await repo.listActionsForHand(hand.pokerHandId);
    expect(await timeOutTurn(repo, table.pokerTableId, { now: T + 54_000 })).toEqual({ applied: false, reason: "NOT_EXPIRED", remainingMs: 1_000 });
    expect(await repo.listActionsForHand(hand.pokerHandId)).toEqual(before);
  });

  it("folds the player who owes chips, and the turn moves on", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const actor = hand.currentActorSeatNumber!;

    expect(await timeOutTurn(repo, table.pokerTableId, { now: T + 55_000 })).toEqual({ applied: true, seatNumber: actor, actionType: "FOLD" });

    const state = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(state.seats.find((s) => s.seatNumber === actor)).toMatchObject({ folded: true, isCurrentActor: false });
    expect(state.seats.filter((s) => s.isCurrentActor)).toHaveLength(1);
    const action = (await repo.listActionsForHand(hand.pokerHandId)).at(-1)!;
    expect([action.seatNumber, action.actionType]).toEqual([actor, "FOLD"]);
    expect(action.idempotencyKey).toBe(`timeout:${hand.pokerHandId}:2`); // named by the hand and by the two blinds already in it
  });

  it("checks, never folds, when nothing is owed (the big blind's option, a street's first player)", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    // The two players before the big blind call; the big blind may check.
    for (let i = 0; i < 2; i++) {
      const actor = (await getTableState(repo, table.pokerTableId, table.hostToken)).seats.find((s) => s.isCurrentActor)!;
      await applyPlayerAction(repo, { pokerHandId: hand.pokerHandId, seatNumber: actor.seatNumber, actionType: "CALL", amount: null, idempotencyKey: randomUUID() });
    }
    const bigBlind = (await getTableState(repo, table.pokerTableId, table.hostToken)).seats.find((s) => s.isCurrentActor)!;
    expect(bigBlind.seatNumber).toBe(hand.bigBlindSeatNumber);
    const legal = (await getTableState(repo, table.pokerTableId, players[bigBlind.seatNumber].participantToken)).myLegalActions!;
    expect(legal.canCheck).toBe(true);

    expect(await timeOutTurn(repo, table.pokerTableId, { now: T + 3_600_000 })).toEqual({ applied: true, seatNumber: bigBlind.seatNumber, actionType: "CHECK" });
    const after = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(after.street).toBe("FLOP");
    expect(after.seats.find((s) => s.seatNumber === bigBlind.seatNumber)!.folded).toBe(false);
  });

  it("never puts chips in: only a check or a fold, whatever the player owes", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const before = await getTableState(repo, table.pokerTableId, table.hostToken);
    await timeOutTurn(repo, table.pokerTableId, { now: T + 3_600_000 });
    const after = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(after.pot).toBe(before.pot);
    const kinds = new Set((await repo.listActionsForHand(hand.pokerHandId)).filter((a) => a.idempotencyKey.startsWith("timeout:")).map((a) => a.actionType));
    expect([...kinds].every((k) => k === "FOLD" || k === "CHECK")).toBe(true);
  });

  it("plays a whole hand out when nobody ever acts, and conserves the chips", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    let applied = 0;
    for (let i = 0; i < 30; i++) {
      vi.setSystemTime(T + (i + 1) * 120_000); // each turn runs out
      const result = await timeOutTurn(repo, table.pokerTableId);
      if (!result.applied) {
        expect(result.reason).toBe("NO_TURN");
        break;
      }
      applied++;
    }
    expect(applied).toBeGreaterThanOrEqual(2);
    expect((await repo.getHandById(hand.pokerHandId))!.street).toBe("COMPLETE");
    expect(await total(repo, table.pokerTableId)).toBe(3000);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).turnRemainingMs).toBeNull();
  });

  it("acts once when many phones ask at the same moment", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro", "Dani"]);
    const hand = await startHand(repo, table.pokerTableId);
    vi.setSystemTime(T + 120_000);
    const before = (await repo.listActionsForHand(hand.pokerHandId)).length;

    const answers = await Promise.all(Array.from({ length: 5 }, () => timeOutTurn(repo, table.pokerTableId)));

    expect(answers.filter((a) => a.applied)).toHaveLength(1);
    expect((await repo.listActionsForHand(hand.pokerHandId)).length).toBe(before + 1);
    // Whoever lost the race changed nothing, and was told why.
    for (const a of answers.filter((x) => !x.applied)) expect(["ALREADY_MOVED", "NOT_EXPIRED"]).toContain((a as any).reason);
  });

  it("does nothing for a hand that is not the one being played, a table that has ended, a table without a hand, or one that does not exist", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    expect(await timeOutTurn(repo, table.pokerTableId, { now: T + 3_600_000 })).toEqual({ applied: false, reason: "NO_TURN", remainingMs: null });

    const hand = await startHand(repo, table.pokerTableId);
    expect(await timeOutTurn(repo, table.pokerTableId, { pokerHandId: randomUUID(), now: T + 3_600_000 })).toEqual({ applied: false, reason: "NO_TURN", remainingMs: null });
    expect((await repo.listActionsForHand(hand.pokerHandId)).filter((a) => a.idempotencyKey.startsWith("timeout:"))).toHaveLength(0);

    await closeTable(repo, table.pokerTableId);
    expect(await timeOutTurn(repo, table.pokerTableId, { now: T + 3_600_000 })).toEqual({ applied: false, reason: "TABLE_CLOSED", remainingMs: null });
    await expect(timeOutTurn(repo, randomUUID())).rejects.toBeInstanceOf(PokerTableNotFoundError);
  });
});

describe("ending the table in the middle of a hand", () => {
  let repo: Repo;
  beforeEach(() => {
    repo = new InMemoryPokerRepository();
  });

  it("closes the table, leaves the hand as it was, and moves no chips", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const stacks = await chips(repo, table.pokerTableId);
    const actions = await repo.listActionsForHand(hand.pokerHandId);

    const result = await closeTable(repo, table.pokerTableId);
    expect(result.alreadyClosed).toBe(false);

    const kept = (await repo.getHandById(hand.pokerHandId))!;
    expect(kept.street).toBe("PRE_FLOP");
    expect(kept.completedAt).toBeNull();
    expect(await repo.getHandResult(hand.pokerHandId)).toBeNull();
    expect(await repo.listActionsForHand(hand.pokerHandId)).toEqual(actions);
    expect(await chips(repo, table.pokerTableId)).toEqual(stacks);

    const state = await getTableState(repo, table.pokerTableId, players[0].participantToken);
    expect(state.closedAt).toBe(result.closedAt);
    expect(state.turnRemainingMs).toBeNull();
    // Nobody is offered a move at a table that has ended, the player who was on turn included.
    for (const p of players) expect((await getTableState(repo, table.pokerTableId, p.participantToken)).myLegalActions).toBeNull();

    const again = await closeTable(repo, table.pokerTableId);
    expect(again).toEqual({ pokerTableId: table.pokerTableId, closedAt: result.closedAt, alreadyClosed: true });
  });

  it("no new hand starts at a table that has ended", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    await startHand(repo, table.pokerTableId);
    await closeTable(repo, table.pokerTableId);
    await expect(startHand(repo, table.pokerTableId)).rejects.toBeInstanceOf(PokerTableClosedError);
  });
});

describe("the routes", () => {
  let repo: Repo;
  beforeEach(() => {
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
  });

  const post = async (route: (request: Request, context: { params: { identifier: string } }) => Promise<Response>, pokerTableId: string, token: string | null, body?: unknown) => {
    const res = await route(
      new Request("http://localhost/x", {
        method: "POST",
        headers: token === null ? {} : { authorization: `Bearer ${token}` },
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      }),
      { params: { identifier: pokerTableId } }
    );
    return { status: res.status, json: await res.json() };
  };
  const stateOf = async (pokerTableId: string, token: string) => {
    const res = await stateRoute(new Request("http://localhost/state", { headers: { authorization: `Bearer ${token}` } }), { params: { identifier: pokerTableId } });
    return res.json();
  };

  it("close: the host ends the table in the middle of a hand; a seat cannot; a second tap is the same", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    await startHand(repo, table.pokerTableId);
    expect((await post(closeRoute, table.pokerTableId, players[0].participantToken)).status).toBe(403);
    const first = await post(closeRoute, table.pokerTableId, table.hostToken);
    expect(first).toMatchObject({ status: 200, json: { pokerTableId: table.pokerTableId, alreadyClosed: false } });
    expect(await post(closeRoute, table.pokerTableId, table.hostToken)).toMatchObject({ status: 200, json: { alreadyClosed: true, closedAt: first.json.closedAt } });
    expect((await stateOf(table.pokerTableId, players[1].participantToken)).closedAt).toBe(first.json.closedAt);
  });

  it("close: a database without 20261219140000 still answers 409 'a hand is in progress', not a server error", async () => {
    const { table } = await seated(repo, ["Ana", "Beto"]);
    vi.spyOn(repo, "closeTable").mockRejectedValue(new PokerTableHasActiveHandError());
    expect(await post(closeRoute, table.pokerTableId, table.hostToken)).toMatchObject({ status: 409, json: { error: expect.stringContaining("hand in progress") } });
  });

  it("action: a move at a table that has ended is refused, and changes nothing", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const actor = players.find((p) => p.seatNumber === hand.currentActorSeatNumber)!;
    await closeTable(repo, table.pokerTableId);
    const before = await repo.listActionsForHand(hand.pokerHandId);
    const res = await post(actionRoute, table.pokerTableId, actor.participantToken, { pokerHandId: hand.pokerHandId, actionType: "FOLD", idempotencyKey: randomUUID() });
    expect(res).toEqual({ status: 409, json: { error: "This table has ended." } });
    expect(await repo.listActionsForHand(hand.pokerHandId)).toEqual(before);
  });

  it("turn-timeout: needs a token of this table, and says what it did", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const other = await seated(repo, ["Mallory"]);

    expect((await post(timeoutRoute, table.pokerTableId, null)).status).toBe(401);
    expect((await post(timeoutRoute, table.pokerTableId, "stranger")).status).toBe(403);
    expect((await post(timeoutRoute, table.pokerTableId, other.players[0].participantToken)).status).toBe(403); // a seat of another table
    expect((await post(timeoutRoute, randomUUID(), table.hostToken)).status).toBe(404);

    // Early: a seat and the host are both told the same, and nothing is done.
    for (const token of [players[2].participantToken, table.hostToken]) {
      expect(await post(timeoutRoute, table.pokerTableId, token)).toEqual({ status: 200, json: { applied: false, reason: "NOT_EXPIRED", remainingMs: 55_000 } });
    }

    // Late: any seat (here one that is not on turn) gets the player on turn folded; asking again is a no-op, the next turn has just begun.
    vi.setSystemTime(T + 60_000);
    const late = await post(timeoutRoute, table.pokerTableId, players.find((p) => p.seatNumber !== hand.currentActorSeatNumber)!.participantToken, { pokerHandId: hand.pokerHandId });
    expect(late).toEqual({ status: 200, json: { applied: true, seatNumber: hand.currentActorSeatNumber, actionType: "FOLD" } });
    expect(await post(timeoutRoute, table.pokerTableId, table.hostToken)).toEqual({ status: 200, json: { applied: false, reason: "NOT_EXPIRED", remainingMs: 45_000 } });
    expect((await stateOf(table.pokerTableId, table.hostToken)).seats.find((s: any) => s.seatNumber === hand.currentActorSeatNumber).folded).toBe(true);
  });

  it("turn-timeout: takes no body, a broken one or another hand's id, and then does nothing wrong", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    await startHand(repo, table.pokerTableId);
    vi.setSystemTime(T + 60_000);
    expect(await post(timeoutRoute, table.pokerTableId, table.hostToken, "{not json")).toMatchObject({ status: 200, json: { applied: true } });
    vi.setSystemTime(T + 200_000);
    expect(await post(timeoutRoute, table.pokerTableId, table.hostToken, { pokerHandId: randomUUID() })).toEqual({ status: 200, json: { applied: false, reason: "NO_TURN", remainingMs: null } });
  });

  it("turn-timeout: at a table that has ended there is nothing to act for", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    await startHand(repo, table.pokerTableId);
    await closeTable(repo, table.pokerTableId);
    vi.setSystemTime(T + 3_600_000);
    expect(await post(timeoutRoute, table.pokerTableId, table.hostToken)).toEqual({ status: 200, json: { applied: false, reason: "TABLE_CLOSED", remainingMs: null } });
  });
});
