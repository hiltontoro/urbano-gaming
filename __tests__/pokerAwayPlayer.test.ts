/**
 * URBANO Poker v1.2: a player who stops playing sits out.
 *   v1.1 plays a turn for a player whose time ran out, but somebody who has left would cost the table that whole wait on every hand.
 *   Now a player whose time runs out twice in a row is away: not dealt into the next hands, their turns in a hand under way are
 *   played at once, and they come back with "I'm back". A move of their own starts the count again.
 * Run against the in-memory repository and the real routes; the column itself needs a real database
 * (pokerGameplaySupabaseRepository.contract.test.ts).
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
import { sitBackIn } from "../lib/gaming/poker/seatPresence";
import { POKER_AWAY_AFTER_TIMEOUTS, isAwaySeat, turnRemainingMs } from "../lib/gaming/poker/pokerRules";
import {
  NotEnoughSeatedPlayersError,
  PokerPlayersAwayError,
  PokerTableAccessDeniedError,
  PokerTableClosedError,
  PokerTableNotFoundError,
} from "../lib/gaming/poker/types";
import type { JoinPokerTableResult } from "../lib/gaming/poker/types";
import { GET as stateRoute } from "../app/api/gaming/poker/tables/[identifier]/route";
import { POST as actionRoute } from "../app/api/gaming/poker/tables/[identifier]/action/route";
import { POST as handRoute } from "../app/api/gaming/poker/tables/[identifier]/hand/route";
import { POST as sitInRoute } from "../app/api/gaming/poker/tables/[identifier]/sit-in/route";

const world = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock("@/lib/gaming/poker/db/supabasePokerRepository", () => ({
  SupabasePokerRepository: function () {
    return world.repo;
  },
}));

type Repo = InMemoryPokerRepository;

const T = Date.parse("2026-12-20T15:00:00.000Z");
let clock = T;
const advance = (ms: number) => {
  clock += ms;
  vi.setSystemTime(clock);
};

beforeEach(() => {
  clock = T;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function seated(repo: Repo, names: string[]) {
  const table = await createTable(repo);
  const players: JoinPokerTableResult[] = [];
  for (const name of names) players.push(await joinTable(repo, table.roomCode, name));
  return { table, players };
}
const seatsOf = async (repo: Repo, pokerTableId: string) => repo.listSeatsForTable(pokerTableId);
const seatOf = async (repo: Repo, pokerTableId: string, seatNumber: number) => (await seatsOf(repo, pokerTableId)).find((s) => s.seatNumber === seatNumber)!;
const total = async (repo: Repo, pokerTableId: string) => (await seatsOf(repo, pokerTableId)).reduce((sum, s) => sum + s.stack, 0);
/** What the server does once the player has been timed out twice in a row, without playing two hands to get there. */
const makeAway = async (repo: Repo, pokerTableId: string, seatNumber: number) => {
  for (let previous = 0; previous < POKER_AWAY_AFTER_TIMEOUTS; previous++) {
    expect(await repo.recordMissedTurn({ pokerTableId, seatNumber, previous })).toBe(true);
  }
};

/**
 * Plays the hand on the table to its end. `afk` never moves: the server plays its turns (each one runs out first). Everybody else
 * checks, or calls when they owe chips, so the hand always goes on until the end and every seat gets its turns.
 */
async function playHandOut(repo: Repo, table: { pokerTableId: string; hostToken: string }, players: JoinPokerTableResult[], afk: number | null) {
  for (let i = 0; i < 80; i++) {
    const state = await getTableState(repo, table.pokerTableId, table.hostToken);
    if (state.street === "COMPLETE") return;
    const actor = state.seats.find((s) => s.isCurrentActor);
    if (!actor) throw new Error("nobody to act in a hand that is not over");
    if (actor.seatNumber === afk) {
      advance(60_000);
      await timeOutTurn(repo, table.pokerTableId);
      continue;
    }
    const player = players.find((p) => p.seatNumber === actor.seatNumber)!;
    const legal = (await getTableState(repo, table.pokerTableId, player.participantToken)).myLegalActions!;
    await applyPlayerAction(repo, {
      pokerHandId: state.currentHandId!,
      seatNumber: actor.seatNumber,
      actionType: legal.canCheck ? "CHECK" : "CALL",
      amount: null,
      idempotencyKey: randomUUID(),
    });
  }
  throw new Error("the hand did not end");
}

describe("the rule", () => {
  it("is two turns in a row, and a seat is away from the count alone", () => {
    expect(POKER_AWAY_AFTER_TIMEOUTS).toBe(2);
    expect([0, 1, 2, 3, 7].map((missedTurns) => isAwaySeat({ missedTurns }))).toEqual([false, false, true, true, true]);
  });

  it("gives a player who is away no time at all, but still has no clock when nobody is to act", () => {
    const hand = (o: Record<string, unknown> = {}) => ({ street: "FLOP" as const, currentActorSeatNumber: 2, dealtAt: new Date(T).toISOString(), ...o });
    expect(turnRemainingMs(hand(), [], T, true)).toBe(0);
    expect(turnRemainingMs(hand(), [], T, false)).toBe(55_000);
    for (const none of [null, hand({ currentActorSeatNumber: null }), hand({ street: "SHOWDOWN" }), hand({ street: "COMPLETE" })]) {
      expect(turnRemainingMs(none as any, [], T, true)).toBeNull();
    }
  });
});

describe("counting the turns the server had to play", () => {
  let repo: Repo;
  beforeEach(() => {
    repo = new InMemoryPokerRepository();
  });

  it("forgives one missed turn: the player is not away and is dealt into the next hand", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const first = await startHand(repo, table.pokerTableId);
    const afk = first.currentActorSeatNumber!; // owes the big blind, so the server folds them: one missed turn in this hand

    advance(60_000);
    expect(await timeOutTurn(repo, table.pokerTableId)).toMatchObject({ applied: true, seatNumber: afk, actionType: "FOLD" });
    await playHandOut(repo, table, players, afk);

    expect((await seatOf(repo, table.pokerTableId, afk)).missedTurns).toBe(1);
    const state = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(state.seats.find((s) => s.seatNumber === afk)!.away).toBe(false);
    const second = await startHand(repo, table.pokerTableId);
    expect(second.dealtSeatNumbers).toContain(afk);
  });

  it("sits the player out after two in a row: every screen says so, and the next hand is dealt without them", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro", "Dani"]);
    const first = await startHand(repo, table.pokerTableId);
    const afk = first.currentActorSeatNumber!;
    await playHandOut(repo, table, players, afk); // hand 1: one missed turn (the fold)
    expect((await seatOf(repo, table.pokerTableId, afk)).missedTurns).toBe(1);

    await startHand(repo, table.pokerTableId);
    await playHandOut(repo, table, players, afk); // hand 2: their turn runs out again
    expect(isAwaySeat(await seatOf(repo, table.pokerTableId, afk))).toBe(true);

    for (const token of [table.hostToken, ...players.map((p) => p.participantToken)]) {
      const seats = (await getTableState(repo, table.pokerTableId, token)).seats;
      expect(seats.filter((s) => s.away).map((s) => s.seatNumber)).toEqual([afk]);
    }

    const stackBefore = (await seatOf(repo, table.pokerTableId, afk)).stack;
    for (let hand = 0; hand < 3; hand++) {
      const dealt = await startHand(repo, table.pokerTableId);
      expect(dealt.dealtSeatNumbers).not.toContain(afk);
      expect([dealt.dealerSeatNumber, dealt.smallBlindSeatNumber, dealt.bigBlindSeatNumber]).not.toContain(afk);
      expect(dealt.dealtSeatNumbers).toHaveLength(3);
      await playHandOut(repo, table, players, null);
    }
    // Not dealt in, so no blinds: what they had when they sat out is what they still have.
    expect((await seatOf(repo, table.pokerTableId, afk)).stack).toBe(stackBefore);
    expect(await total(repo, table.pokerTableId)).toBe(4000);
  });

  it("starts the count again from a move of their own", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const first = await startHand(repo, table.pokerTableId);
    const slow = first.currentActorSeatNumber!;
    advance(60_000);
    await timeOutTurn(repo, table.pokerTableId);
    await playHandOut(repo, table, players, slow);
    expect((await seatOf(repo, table.pokerTableId, slow)).missedTurns).toBe(1);

    // Next hand the same player moves for themselves, through the real route (a real phone, the seat's own key).
    world.repo = repo;
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
    const next = await startHand(repo, table.pokerTableId);
    for (let i = 0; i < 20; i++) {
      const state = await getTableState(repo, table.pokerTableId, table.hostToken);
      const actor = state.seats.find((s) => s.isCurrentActor)!;
      const player = players.find((p) => p.seatNumber === actor.seatNumber)!;
      const legal = (await getTableState(repo, table.pokerTableId, player.participantToken)).myLegalActions!;
      const res = await actionRoute(
        new Request("http://localhost/x", {
          method: "POST",
          headers: { authorization: `Bearer ${player.participantToken}`, "content-type": "application/json" },
          body: JSON.stringify({ pokerHandId: next.pokerHandId, actionType: legal.canCheck ? "CHECK" : "CALL", amount: null, idempotencyKey: randomUUID() }),
        }),
        { params: { identifier: table.pokerTableId } }
      );
      expect(res.status).toBe(200);
      if (actor.seatNumber === slow) break;
    }
    expect((await seatOf(repo, table.pokerTableId, slow)).missedTurns).toBe(0);
  });

  it("counts a turn once, however many phones asked for it", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro", "Dani"]);
    const hand = await startHand(repo, table.pokerTableId);
    advance(120_000);

    const answers = await Promise.all(Array.from({ length: 6 }, () => timeOutTurn(repo, table.pokerTableId)));

    expect(answers.filter((a) => a.applied)).toHaveLength(1);
    expect((await seatOf(repo, table.pokerTableId, hand.currentActorSeatNumber!)).missedTurns).toBe(1);
  });

  it("writes the count only while it is still the one that was read", async () => {
    const { table } = await seated(repo, ["Ana", "Beto"]);
    const where = { pokerTableId: table.pokerTableId, seatNumber: 0 };
    expect(await repo.recordMissedTurn({ ...where, previous: 0 })).toBe(true);
    expect(await repo.recordMissedTurn({ ...where, previous: 0 })).toBe(false); // somebody else already counted it
    expect((await seatOf(repo, table.pokerTableId, 0)).missedTurns).toBe(1);
    expect(await repo.clearMissedTurns(where)).toBe(true);
    expect(await repo.clearMissedTurns(where)).toBe(false); // nothing left to clear
    expect(await repo.recordMissedTurn({ pokerTableId: table.pokerTableId, seatNumber: 5, previous: 0 })).toBe(false); // no such seat
  });

  it("does not count a seat that is away already", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const actor = hand.currentActorSeatNumber!;
    await makeAway(repo, table.pokerTableId, actor); // became away in this very hand
    const spy = vi.spyOn(repo, "recordMissedTurn");
    expect(await timeOutTurn(repo, table.pokerTableId)).toMatchObject({ applied: true, seatNumber: actor });
    expect(spy).not.toHaveBeenCalled();
    expect((await seatOf(repo, table.pokerTableId, actor)).missedTurns).toBe(POKER_AWAY_AFTER_TIMEOUTS);
  });

  it("never lets a count that cannot be saved stop the table from moving", async () => {
    const { table } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(repo, "recordMissedTurn").mockRejectedValue(new Error('column "missed_turns" does not exist'));
    advance(60_000);

    expect(await timeOutTurn(repo, table.pokerTableId)).toMatchObject({ applied: true, seatNumber: hand.currentActorSeatNumber });
    expect(logged).toHaveBeenCalled();
    const state = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(state.seats.find((s) => s.seatNumber === hand.currentActorSeatNumber)).toMatchObject({ folded: true, isCurrentActor: false });
  });
});

describe("a player who is away in the middle of a hand", () => {
  let repo: Repo;
  beforeEach(() => {
    repo = new InMemoryPokerRepository();
  });

  it("is not waited for: their time is up the moment their turn comes, and the server plays it at once", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const actor = hand.currentActorSeatNumber!;

    // As things stand the player on turn has 55 seconds, for everybody who looks.
    for (const token of [table.hostToken, players[0].participantToken]) {
      expect((await getTableState(repo, table.pokerTableId, token)).turnRemainingMs).toBe(55_000);
    }
    expect(await timeOutTurn(repo, table.pokerTableId)).toMatchObject({ applied: false, reason: "NOT_EXPIRED", remainingMs: 55_000 });

    await makeAway(repo, table.pokerTableId, actor);

    for (const token of [table.hostToken, players[0].participantToken]) {
      expect((await getTableState(repo, table.pokerTableId, token)).turnRemainingMs).toBe(0);
    }
    expect(await timeOutTurn(repo, table.pokerTableId)).toMatchObject({ applied: true, seatNumber: actor, actionType: "FOLD" });
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).seats.find((s) => s.seatNumber === actor)).toMatchObject({ folded: true, away: true });
  });

  it("is still a player once they sit back in: the clock is the normal one again", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    const hand = await startHand(repo, table.pokerTableId);
    const actor = hand.currentActorSeatNumber!;
    await makeAway(repo, table.pokerTableId, actor);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).turnRemainingMs).toBe(0);

    const player = players.find((p) => p.seatNumber === actor)!;
    expect(await sitBackIn(repo, table.pokerTableId, player.participantToken)).toEqual({ seatNumber: actor, wasAway: true });

    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).turnRemainingMs).toBe(55_000);
    expect(await timeOutTurn(repo, table.pokerTableId)).toMatchObject({ applied: false, reason: "NOT_EXPIRED" });
  });
});

describe("dealing with people away", () => {
  let repo: Repo;
  beforeEach(() => {
    repo = new InMemoryPokerRepository();
  });

  it("keeps the button and the blinds among the players who are ready", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro", "Dani", "Eli"]);
    await startHand(repo, table.pokerTableId);
    await playHandOut(repo, table, players, null);
    await makeAway(repo, table.pokerTableId, 1);
    await makeAway(repo, table.pokerTableId, 3);

    for (let hand = 0; hand < 6; hand++) {
      const dealt = await startHand(repo, table.pokerTableId);
      expect(dealt.dealtSeatNumbers.slice().sort()).toEqual([0, 2, 4]);
      expect([dealt.dealerSeatNumber, dealt.smallBlindSeatNumber, dealt.bigBlindSeatNumber].slice().sort()).toEqual([0, 2, 4]);
      await playHandOut(repo, table, players, null);
    }
    expect(await total(repo, table.pokerTableId)).toBe(5000);
  });

  it("waits, and says why, when too many are away to deal a hand", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    await startHand(repo, table.pokerTableId);
    await playHandOut(repo, table, players, null);
    await makeAway(repo, table.pokerTableId, 1);
    await makeAway(repo, table.pokerTableId, 2);

    // Chips on three seats, one player ready: not a table that is short of people, a table waiting for the ones who have gone.
    await expect(startHand(repo, table.pokerTableId)).rejects.toBeInstanceOf(PokerPlayersAwayError);
    const state = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(state.continueAvailableInMs).toBeNull();

    world.repo = repo;
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
    const res = await handRoute(new Request("http://localhost/x", { method: "POST", headers: { authorization: `Bearer ${table.hostToken}` } }), { params: { identifier: table.pokerTableId } });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Players who are away must tap I'm back before the next hand can be dealt.");

    // One of them comes back, and the game goes on.
    await sitBackIn(repo, table.pokerTableId, players[1].participantToken);
    // Back to the usual wait before anybody but the creator may deal (the hand has only just ended), no longer "not at all".
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).continueAvailableInMs).toBe(30_000);
    expect((await startHand(repo, table.pokerTableId)).dealtSeatNumbers.slice().sort()).toEqual([0, 1]);
  });

  it("still says 'at least two seated players' for a table that really has too few", async () => {
    const { table } = await seated(repo, ["Ana"]);
    await expect(startHand(repo, table.pokerTableId)).rejects.toBeInstanceOf(NotEnoughSeatedPlayersError);
    const two = await seated(repo, ["Ana", "Beto"]);
    await startHand(repo, two.table.pokerTableId);
    await playHandOut(repo, two.table, two.players, null);
    await makeAway(repo, two.table.pokerTableId, 0);
    await expect(startHand(repo, two.table.pokerTableId)).rejects.toBeInstanceOf(PokerPlayersAwayError);
  });
});

describe("sitting back in", () => {
  let repo: Repo;
  beforeEach(() => {
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
  });

  const post = async (pokerTableId: string, token: string | null) => {
    const res = await sitInRoute(new Request("http://localhost/x", { method: "POST", headers: token === null ? {} : { authorization: `Bearer ${token}` } }), {
      params: { identifier: pokerTableId },
    });
    return { status: res.status, json: await res.json() };
  };

  it("brings the player back for the next hand, and a second tap changes nothing", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    await startHand(repo, table.pokerTableId);
    await playHandOut(repo, table, players, null);
    await makeAway(repo, table.pokerTableId, 2);
    expect((await startHand(repo, table.pokerTableId)).dealtSeatNumbers).not.toContain(2);
    await playHandOut(repo, table, players, null);

    expect(await post(table.pokerTableId, players[2].participantToken)).toEqual({ status: 200, json: { seatNumber: 2, wasAway: true } });
    expect(await post(table.pokerTableId, players[2].participantToken)).toEqual({ status: 200, json: { seatNumber: 2, wasAway: false } });
    expect((await seatOf(repo, table.pokerTableId, 2)).missedTurns).toBe(0);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).seats.find((s) => s.seatNumber === 2)!.away).toBe(false);
    expect((await startHand(repo, table.pokerTableId)).dealtSeatNumbers).toContain(2);
  });

  it("also forgives the one missed turn of a player who was not away", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto"]);
    await repo.recordMissedTurn({ pokerTableId: table.pokerTableId, seatNumber: 1, previous: 0 });
    expect(await sitBackIn(repo, table.pokerTableId, players[1].participantToken)).toEqual({ seatNumber: 1, wasAway: false });
    expect((await seatOf(repo, table.pokerTableId, 1)).missedTurns).toBe(0);
  });

  it("is only ever for your own seat", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto", "Caro"]);
    await makeAway(repo, table.pokerTableId, 1);
    await makeAway(repo, table.pokerTableId, 2);

    expect((await post(table.pokerTableId, players[1].participantToken)).json).toMatchObject({ seatNumber: 1, wasAway: true });
    // Beto's tap brought Beto back and nobody else.
    expect((await seatOf(repo, table.pokerTableId, 2)).missedTurns).toBe(POKER_AWAY_AFTER_TIMEOUTS);
    // The host key is not a seat, and a stranger's key is nothing.
    expect(await post(table.pokerTableId, table.hostToken)).toMatchObject({ status: 403 });
    expect(await post(table.pokerTableId, randomUUID())).toMatchObject({ status: 403 });
    expect((await seatOf(repo, table.pokerTableId, 2)).missedTurns).toBe(POKER_AWAY_AFTER_TIMEOUTS);
    // A seat's key of another table is no key here either.
    const other = await seated(repo, ["Zoe", "Yan"]);
    expect(await post(table.pokerTableId, other.players[0].participantToken)).toMatchObject({ status: 403 });
  });

  it("answers the way the other Poker routes do for no key, no table and an ended table", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto"]);
    expect(await post(table.pokerTableId, null)).toMatchObject({ status: 401 });
    expect(await post(randomUUID(), players[0].participantToken)).toMatchObject({ status: 404 });
    await makeAway(repo, table.pokerTableId, 0);
    await closeTable(repo, table.pokerTableId);
    expect(await post(table.pokerTableId, players[0].participantToken)).toEqual({ status: 409, json: { error: "This table has ended." } });
    await expect(sitBackIn(repo, table.pokerTableId, players[0].participantToken)).rejects.toBeInstanceOf(PokerTableClosedError);
    await expect(sitBackIn(repo, table.pokerTableId, "nope")).rejects.toBeInstanceOf(PokerTableAccessDeniedError);
    await expect(sitBackIn(repo, randomUUID(), "nope")).rejects.toBeInstanceOf(PokerTableNotFoundError);
  });

  it("reports a failure of the database as a server error, not as success", async () => {
    const { table, players } = await seated(repo, ["Ana", "Beto"]);
    await makeAway(repo, table.pokerTableId, 0);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(repo, "clearMissedTurns").mockRejectedValue(new Error("connection lost"));
    expect(await post(table.pokerTableId, players[0].participantToken)).toEqual({ status: 500, json: { error: "Failed to sit back in." } });
  });
});

describe("what the state shows about who is away", () => {
  it("shows the seat's own away flag to the player, the others and the host, and never a count or a key", async () => {
    const repo = new InMemoryPokerRepository();
    const { table, players } = await seated(repo, ["Ana", "Beto"]);
    await repo.recordMissedTurn({ pokerTableId: table.pokerTableId, seatNumber: 0, previous: 0 });
    for (const token of [table.hostToken, players[0].participantToken, players[1].participantToken]) {
      const view = await getTableState(repo, table.pokerTableId, token);
      expect(view.seats.map((s) => s.away)).toEqual([false, false]); // one missed turn is not away
      expect(JSON.stringify(view)).not.toMatch(/missedTurns|missed_turns|participantToken|hostToken/);
    }
    await repo.recordMissedTurn({ pokerTableId: table.pokerTableId, seatNumber: 0, previous: 1 });
    for (const token of [table.hostToken, players[0].participantToken, players[1].participantToken]) {
      const view = await getTableState(repo, table.pokerTableId, token);
      expect(view.seats.map((s) => s.away)).toEqual([true, false]);
      expect(JSON.stringify(view)).not.toMatch(/missedTurns|missed_turns/);
    }
    const res = await (async () => {
      world.repo = repo;
      vi.stubEnv("SUPABASE_URL", "http://127.0.0.1:1");
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-key");
      return stateRoute(new Request("http://localhost/state", { headers: { authorization: `Bearer ${players[1].participantToken}` } }), { params: { identifier: table.pokerTableId } });
    })();
    expect((await res.json()).seats[0].away).toBe(true);
  });
});
