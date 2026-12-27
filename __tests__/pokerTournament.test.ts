/**
 * Tournament tables (lib/gaming/poker/tournament.ts and tournamentRules.ts): blinds that rise on a clock, nobody sits out, and a
 * table that ends by itself. Real hands are played on the in-memory repository with rigged decks, so who goes out, and when, is the
 * same on every run; the clock is driven through the `now` that requestHand/startHand already take. The SQL itself needs a real
 * database (pokerTournamentSupabaseRepository.contract.test.ts).
 *
 * What is pinned here: the settings are checked and completed (and an ordinary table has none of this); the first hand starts the
 * clock, and a hand that is refused does not; every hand is dealt at the blinds of the clock level and never changes while it is
 * played, and the blinds never go down; an absent player is still dealt in and pays the blinds at a tournament and is skipped at any
 * other table; the table closes itself between hands when enough players are out, or the time limit has run out, and never otherwise;
 * the places come out right; and an ordinary table, or a table with history only, is never closed by any of it.
 */
import { randomUUID } from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { InMemoryGamingRepository } from "../lib/gaming/db/inMemoryGamingRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { startHand } from "../lib/gaming/poker/startHand";
import { requestHand } from "../lib/gaming/poker/requestHand";
import { timeOutTurn } from "../lib/gaming/poker/timeOutTurn";
import { applyPlayerAction } from "../lib/gaming/poker/applyPlayerAction";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { getTableSeats } from "../lib/gaming/poker/getTableSeats";
import { buildStandardDeck } from "../lib/gaming/poker/deck";
import { isAwaySeat, POKER_AWAY_AFTER_TIMEOUTS } from "../lib/gaming/poker/pokerRules";
import {
  DEFAULT_TOURNAMENT_LEVELS,
  blindLevelIndexAt,
  blindsAtLevelIndex,
  parseTournamentInput,
  readTournamentConfig,
  tournamentView,
} from "../lib/gaming/poker/tournamentRules";
import { endTournamentTableIfOver } from "../lib/gaming/poker/tournament";
import { NotEnoughSeatedPlayersError, PokerPlayersAwayError, PokerTableClosedError, PokerTableStartedError } from "../lib/gaming/poker/types";
import type { PokerMemberIdentity, PokerTableRecord, PokerTournamentConfig } from "../lib/gaming/poker/types";
import { POST as createRoute } from "../app/api/gaming/poker/tables/route";

const world = vi.hoisted(() => ({ repo: null as unknown, members: null as unknown }));
vi.mock("@/lib/gaming/poker/db/supabasePokerRepository", () => ({
  SupabasePokerRepository: function () {
    return world.repo;
  },
}));
vi.mock("@/lib/gaming/db/supabaseGamingRepository", () => ({
  SupabaseGamingRepository: function () {
    return world.members;
  },
}));
vi.mock("@/lib/gaming/hostSignIn", () => ({
  signedInHost: async () => ({ authUserId: "creator-auth-user" }),
}));
// The create route asks Competitions whether the account organizes a competition (only an organizer opens a tournament table: who may is
// pinned in pokerLeaveTable.test.ts); here the caller is one, so these tests stay about the tournament itself.
vi.mock("@/lib/gaming/competitions/httpAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/gaming/competitions/httpAuth")>()),
  requireGamingMember: async () => ({ gamingMemberId: "organizer-member" }),
  buildCompetitionsRepo: () => ({}),
}));
vi.mock("@/lib/gaming/competitions/administration", () => ({ hasOrganizerAccess: async () => true }));
vi.mock("@/lib/gaming/roomOwners", () => ({
  SupabaseRoomOwnerRepository: function () {
    return {};
  },
  recordRoomOwner: async () => undefined,
}));

const MIN = 60_000;
/** The moment the first hand of a test tournament is asked for, unless a test says otherwise. */
const T0 = Date.parse("2026-12-26T18:00:00.000Z");

const asMember = (id: string, name: string) => async (): Promise<PokerMemberIdentity> => ({ status: "member", gamingMemberId: id, displayName: name });
type Repo = InMemoryPokerRepository;

function setStack(repo: Repo, pokerTableId: string, seatNumber: number, stack: number) {
  (repo as unknown as { setSeatStack(t: string, s: number, n: number): void }).setSeatStack(pokerTableId, seatNumber, stack);
}

/** A tournament table with one signed-in member per entry of `stacks`, seated in order with that many chips. */
async function tournamentTable(stacks: number[], settings: Record<string, unknown> = {}, maxSeats?: number) {
  const repo = new InMemoryPokerRepository();
  const table = await createTable(repo, { startingStack: 1000, tournament: settings, ...(maxSeats ? { maxSeats } : {}) });
  for (let i = 0; i < stacks.length; i++) {
    await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember(`member-${i}`, `Player ${i}`));
    setStack(repo, table.pokerTableId, i, stacks[i]);
  }
  return { repo, table };
}

const tableOf = async (repo: Repo, pokerTableId: string): Promise<PokerTableRecord> => (await repo.getTableById(pokerTableId))!;
const placesOf = async (repo: Repo, pokerTableId: string) => (await repo.listSeatsForTable(pokerTableId)).map((s) => s.finishPlace);
const stacksOf = async (repo: Repo, pokerTableId: string) => (await repo.listSeatsForTable(pokerTableId)).map((s) => s.stack);

/** What each seat posted as a blind in the hand. */
async function postedBlinds(repo: Repo, pokerHandId: string) {
  return (await repo.listActionsForHand(pokerHandId))
    .filter((a) => a.actionType.startsWith("POST_"))
    .map((a) => [a.actionType, a.amount] as const);
}

/** Plays the hand to its end by folding, so the table has a finished hand behind it and nobody goes out. */
async function foldOut(repo: Repo, pokerHandId: string) {
  for (let i = 0; i < 30; i++) {
    const hand = (await repo.getHandById(pokerHandId))!;
    if (hand.street === "COMPLETE" || hand.currentActorSeatNumber === null) return;
    await applyPlayerAction(repo, { pokerHandId, seatNumber: hand.currentActorSeatNumber, actionType: "FOLD", amount: null, idempotencyKey: randomUUID() });
  }
}

const HOLES: Array<[string, string]> = [["AS", "AH"], ["KS", "KH"], ["QS", "QH"], ["JS", "JH"], ["TS", "TH"], ["9S", "9H"]];
const BOARD = ["2D", "7C", "3H", "4D", "8C"];

/** A deck in which the seats named in `bestFirst` win in that order: pocket pairs from aces down, on a board that helps nobody. */
function riggedDeck(dealt: number[], bestFirst: number[]): string[] {
  const n = dealt.length;
  const deck: string[] = new Array(52).fill("");
  bestFirst.forEach((seat, rank) => {
    const position = dealt.indexOf(seat);
    deck[position] = HOLES[rank][0];
    deck[n + position] = HOLES[rank][1];
  });
  [2 * n + 1, 2 * n + 2, 2 * n + 3, 2 * n + 5, 2 * n + 7].forEach((index, i) => (deck[index] = BOARD[i]));
  const used = new Set(deck.filter(Boolean));
  const rest = buildStandardDeck().filter((c) => !used.has(c));
  return deck.map((c) => c || rest.shift()!);
}

/** Deals a hand with the rigged result, then everybody puts everything in until it is over. */
async function playAllIn(repo: Repo, pokerTableId: string, bestFirst: number[], now = Date.now()) {
  const started = await startHand(repo, pokerTableId, { now });
  const hand = (await repo.getHandById(started.pokerHandId))!;
  hand.deckOrder = riggedDeck(hand.dealtSeatNumbers, bestFirst);
  for (let i = 0; i < 30; i++) {
    const current = (await repo.getHandById(started.pokerHandId))!;
    if (current.street === "COMPLETE" || current.currentActorSeatNumber === null) break;
    await applyPlayerAction(repo, {
      pokerHandId: started.pokerHandId,
      seatNumber: current.currentActorSeatNumber,
      actionType: "ALL_IN",
      amount: null,
      idempotencyKey: randomUUID(),
    });
  }
  return started;
}

/** What the server does once a player has been timed out twice in a row, without playing two hands to get there. */
async function makeAway(repo: Repo, pokerTableId: string, seatNumber: number) {
  for (let previous = 0; previous < POKER_AWAY_AFTER_TIMEOUTS; previous++) {
    expect(await repo.recordMissedTurn({ pokerTableId, seatNumber, previous })).toBe(true);
  }
}

/** Deals a hand whose winners are rigged (best first); the hand is left open for the test to play. */
async function dealRigged(repo: Repo, pokerTableId: string, bestFirst: number[], options: { now?: number; dealerSeatNumber?: number } = {}) {
  const started = await startHand(repo, pokerTableId, { now: options.now ?? Date.now(), dealerSeatNumber: options.dealerSeatNumber });
  const hand = (await repo.getHandById(started.pokerHandId))!;
  hand.deckOrder = riggedDeck(hand.dealtSeatNumbers, bestFirst);
  return started;
}

/** The seat on turn checks, or calls when it owes chips: the move that keeps every hand going. */
async function checkOrCall(repo: Repo, table: { pokerTableId: string; hostToken: string }, pokerHandId: string, seatNumber: number) {
  const seat = (await repo.listSeatsForTable(table.pokerTableId)).find((s) => s.seatNumber === seatNumber)!;
  const legal = (await getTableState(repo, table.pokerTableId, seat.participantToken)).myLegalActions!;
  await applyPlayerAction(repo, { pokerHandId, seatNumber, actionType: legal.canCheck ? "CHECK" : "CALL", amount: null, idempotencyKey: randomUUID() });
}

/** Plays the hand to its end: `shoveSeat` goes all in when its turn comes, everybody else checks or calls. */
async function callDown(repo: Repo, table: { pokerTableId: string; hostToken: string }, pokerHandId: string, shoveSeat: number | null) {
  let shoved = false;
  for (let i = 0; i < 80; i++) {
    const hand = (await repo.getHandById(pokerHandId))!;
    if (hand.street === "COMPLETE" || hand.currentActorSeatNumber === null) return;
    const seat = (await repo.listSeatsForTable(table.pokerTableId)).find((s) => s.seatNumber === hand.currentActorSeatNumber)!;
    const legal = (await getTableState(repo, table.pokerTableId, seat.participantToken)).myLegalActions!;
    if (seat.seatNumber === shoveSeat && !shoved && legal.canAllIn) {
      shoved = true;
      await applyPlayerAction(repo, { pokerHandId, seatNumber: seat.seatNumber, actionType: "ALL_IN", amount: null, idempotencyKey: randomUUID() });
    } else {
      await checkOrCall(repo, table, pokerHandId, seat.seatNumber);
    }
  }
  throw new Error("the hand did not end");
}

describe("the settings of a tournament table", () => {
  it("with nothing given: standard speed, the standard ladder, last player standing, no time limit", () => {
    const config = parseTournamentInput({}, 6);
    expect(config).toEqual({
      levels: DEFAULT_TOURNAMENT_LEVELS,
      levelMinutes: 15,
      advanceCount: 1,
      timeLimitMinutes: null,
    });
    expect(config.levels[0]).toEqual({ smallBlind: 5, bigBlind: 10 });
    expect(config.levels).toHaveLength(10);
  });

  it("a speed is a number of minutes a level, and a length of its own beats the speed", () => {
    expect([parseTournamentInput({ preset: "quick" }, 6).levelMinutes, parseTournamentInput({ preset: "standard" }, 6).levelMinutes, parseTournamentInput({ preset: "slow" }, 6).levelMinutes]).toEqual([10, 15, 20]);
    expect(parseTournamentInput({ preset: "slow", levelMinutes: 7 }, 6).levelMinutes).toBe(7);
  });

  it("takes the advance count and the time limit, and the host's own ladder", () => {
    const levels = [
      { smallBlind: 25, bigBlind: 50 },
      { smallBlind: 50, bigBlind: 100 },
    ];
    expect(parseTournamentInput({ levels, advanceCount: 3, timeLimitMinutes: 40 }, 6)).toEqual({
      levels,
      levelMinutes: 15,
      advanceCount: 3,
      timeLimitMinutes: 40,
    });
    expect(parseTournamentInput({ timeLimitMinutes: null }, 6).timeLimitMinutes).toBeNull();
  });

  it.each([
    ["settings that are not an object", "yes"],
    ["settings that are an array", []],
    ["an unknown speed", { preset: "turbo" }],
    ["a speed that is a prototype key", { preset: "toString" }],
    ["a level length of 0", { levelMinutes: 0 }],
    ["a level length of 121", { levelMinutes: 121 }],
    ["a level length that is not whole", { levelMinutes: 7.5 }],
    ["an empty ladder", { levels: [] }],
    ["a ladder of 41 levels", { levels: Array.from({ length: 41 }, (_, i) => ({ smallBlind: i + 1, bigBlind: i + 2 })) }],
    ["a level whose big blind is not above its small blind", { levels: [{ smallBlind: 10, bigBlind: 10 }] }],
    ["a level with a small blind of 0", { levels: [{ smallBlind: 0, bigBlind: 10 }] }],
    ["a level that is not whole", { levels: [{ smallBlind: 5, bigBlind: 10.5 }] }],
    ["a ladder that does not rise", { levels: [{ smallBlind: 10, bigBlind: 20 }, { smallBlind: 10, bigBlind: 30 }] }],
    ["a ladder that falls", { levels: [{ smallBlind: 10, bigBlind: 20 }, { smallBlind: 5, bigBlind: 10 }] }],
    ["an advance count of 0", { advanceCount: 0 }],
    ["an advance count that leaves nobody out (6 of 6 seats)", { advanceCount: 6 }],
    ["a time limit of 0", { timeLimitMinutes: 0 }],
    ["a time limit of 721", { timeLimitMinutes: 721 }],
  ])("refuses %s, with a message the create route turns into a 400", (_label, settings) => {
    expect(() => parseTournamentInput(settings, 6)).toThrow(/^Poker table tournament /);
  });

  it("an advance count must leave somebody out of the seats the table has", () => {
    expect(() => parseTournamentInput({ advanceCount: 3 }, 3)).toThrow(/between 1 and 2/);
    expect(parseTournamentInput({ advanceCount: 2 }, 3).advanceCount).toBe(2);
    // A two-seat table can only ever have a last player standing.
    expect(parseTournamentInput({}, 2).advanceCount).toBe(1);
    expect(() => parseTournamentInput({ advanceCount: 2 }, 2)).toThrow();
  });

  it("reads back what was stored, and reads anything malformed as no tournament", () => {
    const config = parseTournamentInput({ preset: "quick", advanceCount: 2, timeLimitMinutes: 30 }, 6);
    expect(readTournamentConfig(JSON.parse(JSON.stringify(config)))).toEqual(config);
    for (const bad of [null, undefined, "x", 5, [], {}, { ...config, levels: [] }, { ...config, levels: [{ smallBlind: 10, bigBlind: 5 }] }, { ...config, levelMinutes: 0 }, { ...config, advanceCount: 0 }, { ...config, timeLimitMinutes: "30" }]) {
      expect(readTournamentConfig(bad)).toBeNull();
    }
  });
});

describe("opening a tournament table", () => {
  it("is a table with history that starts at the first step of its own ladder", async () => {
    const repo = new InMemoryPokerRepository();
    const result = await createTable(repo, {
      startingStack: 2000,
      // Typed blinds and a "no history" are the ladder's and the tournament's to decide.
      smallBlind: 99,
      bigBlind: 100,
      recordsHistory: false,
      tournament: { levels: [{ smallBlind: 25, bigBlind: 50 }, { smallBlind: 50, bigBlind: 100 }], preset: "quick" },
    });
    expect(result.recordsHistory).toBe(true);
    expect([result.smallBlind, result.bigBlind]).toEqual([25, 50]);
    expect(result.startingStack).toBe(2000);
    expect(result.tournament).toMatchObject({ levelMinutes: 10, advanceCount: 1, timeLimitMinutes: null });
    const stored = await tableOf(repo, result.pokerTableId);
    expect(stored.tournament).toEqual(result.tournament);
    expect(stored.tournamentStartedAt).toBeNull();
    expect([stored.smallBlind, stored.bigBlind]).toEqual([25, 50]);
  });

  it("an ordinary table, and a table with history only, are not tournaments and say nothing about it", async () => {
    const repo = new InMemoryPokerRepository();
    for (const input of [{}, { recordsHistory: true }, { tournament: null }, { tournament: undefined }]) {
      const result = await createTable(repo, input);
      expect(Object.keys(result)).not.toContain("tournament");
      expect((await tableOf(repo, result.pokerTableId)).tournament).toBeNull();
      const state = await getTableState(repo, result.pokerTableId, result.hostToken);
      expect(Object.keys(state)).not.toContain("tournament");
      expect(Object.keys(await getTableSeats(repo, result.roomCode))).not.toContain("tournament");
    }
  });

  it("refuses bad settings before anything is created", async () => {
    const repo = new InMemoryPokerRepository();
    await expect(createTable(repo, { tournament: { advanceCount: 9 } })).rejects.toThrow(/^Poker table tournament /);
    await expect(createTable(repo, { tournament: true })).rejects.toThrow(/^Poker table tournament /);
    await expect(createTable(repo, { maxSeats: 2, tournament: { advanceCount: 2 } })).rejects.toThrow(/^Poker table tournament /);
  });

  it("the seat list says it is a tournament, and that it has started once the first hand is dealt", async () => {
    const { repo, table } = await tournamentTable([1000, 1000]);
    expect(await getTableSeats(repo, table.roomCode)).toMatchObject({ recordsHistory: true, tournament: true });
    expect(Object.keys(await getTableSeats(repo, table.roomCode))).not.toContain("started");
    await startHand(repo, table.pokerTableId, { now: T0 });
    expect(await getTableSeats(repo, table.roomCode)).toMatchObject({ recordsHistory: true, tournament: true, started: true });
  });

  it("takes no new player once the first hand is dealt, as every table with history", async () => {
    const { repo, table } = await tournamentTable([1000, 1000]);
    await startHand(repo, table.pokerTableId, { now: T0 });
    await expect(joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("late", "Late"))).rejects.toBeInstanceOf(PokerTableStartedError);
  });
});

describe("the blind clock", () => {
  const config: PokerTournamentConfig = parseTournamentInput({ preset: "standard" }, 6);
  const startedAt = new Date(T0).toISOString();

  it("is at the first step before the first hand, and moves up one step every level length", () => {
    expect(blindLevelIndexAt(config, null, T0 + 999 * MIN)).toBe(0);
    expect(blindLevelIndexAt(config, startedAt, T0 - 5 * MIN)).toBe(0);
    expect(blindLevelIndexAt(config, startedAt, T0)).toBe(0);
    expect(blindLevelIndexAt(config, startedAt, T0 + 15 * MIN - 1)).toBe(0);
    expect(blindLevelIndexAt(config, startedAt, T0 + 15 * MIN)).toBe(1);
    expect(blindLevelIndexAt(config, startedAt, T0 + 44 * MIN)).toBe(2);
    expect(blindLevelIndexAt(config, startedAt, T0 + 150 * MIN)).toBe(10);
    expect(blindLevelIndexAt(config, "not a date", T0 + 150 * MIN)).toBe(0);
  });

  it("follows the ladder, and past its end keeps rising without end of its own accord", () => {
    expect([0, 1, 3, 9].map((i) => blindsAtLevelIndex(config, i))).toEqual([
      { smallBlind: 5, bigBlind: 10 },
      { smallBlind: 10, bigBlind: 20 },
      { smallBlind: 25, bigBlind: 50 },
      { smallBlind: 300, bigBlind: 600 },
    ]);
    let before = blindsAtLevelIndex(config, 9);
    for (let i = 10; i < 40; i++) {
      const now = blindsAtLevelIndex(config, i);
      expect(now.bigBlind).toBeGreaterThan(before.bigBlind);
      expect(now.bigBlind).toBeGreaterThan(now.smallBlind);
      expect(now.smallBlind).toBeGreaterThan(before.smallBlind);
      before = now;
    }
    // Far beyond any real table: it stops growing rather than overflow, and still answers.
    const far = blindsAtLevelIndex(config, 100_000);
    expect(far.bigBlind).toBeLessThanOrEqual(1_000_000_000);
    expect(far.bigBlind).toBeGreaterThan(far.smallBlind);
    // A ladder of a single step rises too.
    const single = parseTournamentInput({ levels: [{ smallBlind: 10, bigBlind: 20 }] }, 6);
    expect(blindsAtLevelIndex(single, 1).bigBlind).toBeGreaterThan(20);
  });

  it("tells everybody the level, the next blinds and how long until they come", async () => {
    const { repo, table } = await tournamentTable([1000, 1000], { preset: "standard", timeLimitMinutes: 60 });
    const before = tournamentView(await tableOf(repo, table.pokerTableId), T0)!;
    expect(before).toMatchObject({ started: false, level: 1, pendingBlinds: null, nextLevelInMs: null, timeLeftMs: null, levelMinutes: 15, advanceCount: 1, timeLimitMinutes: 60 });
    expect(before.nextLevelBlinds).toEqual({ smallBlind: 10, bigBlind: 20 });

    await startHand(repo, table.pokerTableId, { now: T0 });
    const started = await tableOf(repo, table.pokerTableId);
    expect(tournamentView(started, T0 + 4 * MIN)).toMatchObject({ started: true, level: 1, nextLevelInMs: 11 * MIN, timeLeftMs: 56 * MIN, pendingBlinds: null });
    // The clock is at step 2 but the hand in play still has the blinds of step 1: the next hand's blinds are announced.
    expect(tournamentView(started, T0 + 16 * MIN)).toMatchObject({ level: 2, pendingBlinds: { smallBlind: 10, bigBlind: 20 }, nextLevelInMs: 14 * MIN });
    expect(tournamentView(started, T0 + 61 * MIN)!.timeLeftMs).toBe(0);
    // Closed: no countdown any more.
    expect(tournamentView({ ...started, closedAt: new Date(T0).toISOString() }, T0 + MIN)).toMatchObject({ nextLevelInMs: null, timeLeftMs: null, pendingBlinds: null });
  });

  it("is part of the table state for the host and for a seated player, with the player's own place beside it", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const seat = (await repo.listSeatsForTable(table.pokerTableId))[1];
    await startHand(repo, table.pokerTableId, { now: T0 });
    const host = await getTableState(repo, table.pokerTableId, table.hostToken, T0 + MIN);
    const player = await getTableState(repo, table.pokerTableId, seat.participantToken, T0 + MIN);
    expect(host.tournament).toMatchObject({ started: true, level: 1 });
    expect(player.tournament).toEqual(host.tournament);
    // Who finished where: a seated player sees their own place (null while still in); the host, who has no seat, sees none.
    expect(player.myFinishPlace).toBeNull();
    expect(Object.keys(host)).not.toContain("myFinishPlace");
  });
});

describe("dealing at the clock's blinds", () => {
  it("the first hand starts the clock at the moment it was asked for, at the first step of the ladder", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    expect((await tableOf(repo, table.pokerTableId)).tournamentStartedAt).toBeNull();
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    const stored = await tableOf(repo, table.pokerTableId);
    expect(stored.tournamentStartedAt).toBe(new Date(T0).toISOString());
    expect([stored.smallBlind, stored.bigBlind]).toEqual([5, 10]);
    expect(await postedBlinds(repo, first.pokerHandId)).toEqual([["POST_SMALL_BLIND", 5], ["POST_BIG_BLIND", 10]]);
  });

  it("a hand that is refused does not start the clock", async () => {
    const { repo, table } = await tournamentTable([1000]);
    await expect(startHand(repo, table.pokerTableId, { now: T0 })).rejects.toBeInstanceOf(NotEnoughSeatedPlayersError);
    expect((await tableOf(repo, table.pokerTableId)).tournamentStartedAt).toBeNull();
    await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember("m2", "Second"));
    await startHand(repo, table.pokerTableId, { now: T0 + 7 * MIN });
    expect((await tableOf(repo, table.pokerTableId)).tournamentStartedAt).toBe(new Date(T0 + 7 * MIN).toISOString());
  });

  it("the clock is not restarted by a later hand, nor by a repeated request for the first one", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    const again = await startHand(repo, table.pokerTableId, { now: T0 + 3 * MIN });
    expect(again.pokerHandId).toBe(first.pokerHandId);
    expect((await tableOf(repo, table.pokerTableId)).tournamentStartedAt).toBe(new Date(T0).toISOString());
    await foldOut(repo, first.pokerHandId);
    await startHand(repo, table.pokerTableId, { now: T0 + 5 * MIN });
    expect((await tableOf(repo, table.pokerTableId)).tournamentStartedAt).toBe(new Date(T0).toISOString());
  });

  it("raises the blinds between hands: a hand dealt after the level's time is at the next level's blinds, one dealt within it is not", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    await foldOut(repo, first.pokerHandId);

    const second = await startHand(repo, table.pokerTableId, { now: T0 + 14 * MIN });
    expect(await postedBlinds(repo, second.pokerHandId)).toEqual([["POST_SMALL_BLIND", 5], ["POST_BIG_BLIND", 10]]);
    await foldOut(repo, second.pokerHandId);

    const third = await startHand(repo, table.pokerTableId, { now: T0 + 15 * MIN });
    expect(await postedBlinds(repo, third.pokerHandId)).toEqual([["POST_SMALL_BLIND", 10], ["POST_BIG_BLIND", 20]]);
    expect(await getTableState(repo, table.pokerTableId, table.hostToken, T0 + 15 * MIN)).toMatchObject({ smallBlind: 10, bigBlind: 20 });
    await foldOut(repo, third.pokerHandId);

    // Two levels at once, after a long pause between hands.
    const fourth = await startHand(repo, table.pokerTableId, { now: T0 + 47 * MIN });
    expect(await postedBlinds(repo, fourth.pokerHandId)).toEqual([["POST_SMALL_BLIND", 25], ["POST_BIG_BLIND", 50]]);
  });

  it("goes by the time asked through requestHand, as the host's deal button does", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const first = await requestHand(repo, table.pokerTableId, table.hostToken, { dealerSeatNumber: 0, now: T0 });
    await foldOut(repo, first.pokerHandId);
    const second = await requestHand(repo, table.pokerTableId, table.hostToken, { now: T0 + 20 * MIN });
    expect(await postedBlinds(repo, second.pokerHandId)).toEqual([["POST_SMALL_BLIND", 10], ["POST_BIG_BLIND", 20]]);
  });

  it("never changes the blinds while a hand is being played, whatever the clock says", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    // The level's time has run out in the middle of the hand and somebody asks for another hand: the hand in play is simply returned.
    const asked = await startHand(repo, table.pokerTableId, { now: T0 + 45 * MIN });
    expect(asked).toMatchObject({ pokerHandId: first.pokerHandId, alreadyStarted: true });
    const stored = await tableOf(repo, table.pokerTableId);
    expect([stored.smallBlind, stored.bigBlind]).toEqual([5, 10]);
    expect(await postedBlinds(repo, first.pokerHandId)).toEqual([["POST_SMALL_BLIND", 5], ["POST_BIG_BLIND", 10]]);
  });

  it("never lowers the blinds: a late request that carries an earlier time leaves them where they are", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    await foldOut(repo, first.pokerHandId);
    const second = await startHand(repo, table.pokerTableId, { now: T0 + 31 * MIN });
    expect(await postedBlinds(repo, second.pokerHandId)).toEqual([["POST_SMALL_BLIND", 15], ["POST_BIG_BLIND", 30]]);
    await foldOut(repo, second.pokerHandId);
    const third = await startHand(repo, table.pokerTableId, { now: T0 + 2 * MIN });
    expect(await postedBlinds(repo, third.pokerHandId)).toEqual([["POST_SMALL_BLIND", 15], ["POST_BIG_BLIND", 30]]);
    // And the repository's own guard: raising to what the table has, or to less, changes nothing.
    expect(await repo.raiseBlinds({ pokerTableId: table.pokerTableId, smallBlind: 15, bigBlind: 30 })).toBe(false);
    expect(await repo.raiseBlinds({ pokerTableId: table.pokerTableId, smallBlind: 5, bigBlind: 10 })).toBe(false);
    expect(await repo.raiseBlinds({ pokerTableId: table.pokerTableId, smallBlind: 25, bigBlind: 50 })).toBe(true);
  });

  it("two requests to deal the same hand at the same moment make one hand, and raise the blinds once", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    await foldOut(repo, first.pokerHandId);
    const previousHand = await repo.getMostRecentHandForTable(table.pokerTableId);
    const results = await Promise.all([
      startHand(repo, table.pokerTableId, { previousHand, now: T0 + 20 * MIN }),
      startHand(repo, table.pokerTableId, { previousHand, now: T0 + 20 * MIN }),
    ]);
    expect(results[0].pokerHandId).toBe(results[1].pokerHandId);
    expect(await postedBlinds(repo, results[0].pokerHandId)).toEqual([["POST_SMALL_BLIND", 10], ["POST_BIG_BLIND", 20]]);
    expect((await repo.getTableById(table.pokerTableId))!.bigBlind).toBe(20);
  });

  it("an ordinary table, and a table with history only, keep the blinds they were opened with", async () => {
    for (const recordsHistory of [false, true]) {
      const repo = new InMemoryPokerRepository();
      const table = await createTable(repo, { recordsHistory });
      for (let i = 0; i < 3; i++) {
        if (recordsHistory) await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember(`m${i}`, `P${i}`));
        else await joinTable(repo, table.roomCode, `Guest ${i}`);
      }
      const first = await startHand(repo, table.pokerTableId, { now: T0 });
      await foldOut(repo, first.pokerHandId);
      const later = await startHand(repo, table.pokerTableId, { now: T0 + 500 * MIN });
      expect(await postedBlinds(repo, later.pokerHandId)).toEqual([["POST_SMALL_BLIND", 5], ["POST_BIG_BLIND", 10]]);
      expect((await tableOf(repo, table.pokerTableId)).tournamentStartedAt).toBeNull();
    }
  });
});

describe("nobody sits out at a tournament", () => {
  it("a player who has gone is still dealt in and posts the blinds; at any other table they are skipped", async () => {
    // A tournament table.
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    await makeAway(repo, table.pokerTableId, 2);
    expect(isAwaySeat((await repo.listSeatsForTable(table.pokerTableId))[2])).toBe(true);
    const hand = await startHand(repo, table.pokerTableId, { dealerSeatNumber: 0, now: T0 });
    expect([...hand.dealtSeatNumbers].sort()).toEqual([0, 1, 2]);
    const posted = await repo.listActionsForHand(hand.pokerHandId);
    expect(posted.filter((a) => a.actionType.startsWith("POST_")).map((a) => a.seatNumber).sort()).toEqual([hand.smallBlindSeatNumber, hand.bigBlindSeatNumber].sort());
    expect(hand.dealtSeatNumbers).toContain(2);

    // A table with history that is not a tournament: the same player is left out of the hand.
    const plain = new InMemoryPokerRepository();
    const other = await createTable(plain, { recordsHistory: true });
    for (let i = 0; i < 3; i++) await joinTable(plain, other.roomCode, undefined, undefined, undefined, asMember(`m${i}`, `P${i}`));
    await makeAway(plain, other.pokerTableId, 2);
    const skipped = await startHand(plain, other.pokerTableId, { dealerSeatNumber: 0 });
    expect([...skipped.dealtSeatNumbers].sort()).toEqual([0, 1]);
  });

  it("the server plays the absent player's turn at once, and the hand goes on", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    await makeAway(repo, table.pokerTableId, 2);
    // Dealer 0: seat 1 posts the small blind, the absent seat 2 the big blind, and seat 0 acts first.
    const hand = await startHand(repo, table.pokerTableId, { dealerSeatNumber: 0, now: T0 });
    expect(hand.bigBlindSeatNumber).toBe(2);
    await checkOrCall(repo, table, hand.pokerHandId, 0);
    await checkOrCall(repo, table, hand.pokerHandId, 1);
    // Now it is the absent player's turn: they have no time at all, so the very first request acts for them.
    const state = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(state.seats.find((s) => s.isCurrentActor)!.seatNumber).toBe(2);
    expect(state.turnRemainingMs).toBe(0);
    expect(await timeOutTurn(repo, table.pokerTableId)).toMatchObject({ applied: true, seatNumber: 2, actionType: "CHECK" });
    // The flop is on: the hand went on without them.
    expect((await repo.getHandById(hand.pokerHandId))!.street).toBe("FLOP");
  });

  it("the table can go on when every other player is absent, because they are still dealt in; at any other table it waits", async () => {
    const { repo, table } = await tournamentTable([1000, 1000]);
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    await foldOut(repo, first.pokerHandId);
    await makeAway(repo, table.pokerTableId, 1);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).continueAvailableInMs).not.toBeNull();
    await expect(startHand(repo, table.pokerTableId, { now: T0 + MIN })).resolves.toMatchObject({ handOrdinal: 2 });

    // The same situation at a table with history that is not a tournament: nobody can be dealt in, so it waits for them.
    const plain = new InMemoryPokerRepository();
    const other = await createTable(plain, { recordsHistory: true });
    for (let i = 0; i < 2; i++) await joinTable(plain, other.roomCode, undefined, undefined, undefined, asMember(`m${i}`, `P${i}`));
    const one = await startHand(plain, other.pokerTableId);
    await foldOut(plain, one.pokerHandId);
    await makeAway(plain, other.pokerTableId, 1);
    expect((await getTableState(plain, other.pokerTableId, other.hostToken)).continueAvailableInMs).toBeNull();
    await expect(startHand(plain, other.pokerTableId)).rejects.toBeInstanceOf(PokerPlayersAwayError);
  });
});

describe("the table ends by itself", () => {
  it("last player standing: the table is closed in the hand that takes the last chips, with every place written", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    await playAllIn(repo, table.pokerTableId, [0, 1, 2], T0);
    const stored = await tableOf(repo, table.pokerTableId);
    expect(stored.closedAt).not.toBeNull();
    // Seat 0 won everything; seats 1 and 2 went out in the same hand with the same chips, so the lower seat is placed higher.
    expect(await stacksOf(repo, table.pokerTableId)).toEqual([3000, 0, 0]);
    expect(await placesOf(repo, table.pokerTableId)).toEqual([1, 2, 3]);
    // A closed table takes no more hands.
    await expect(startHand(repo, table.pokerTableId, { now: T0 + MIN })).rejects.toBeInstanceOf(PokerTableClosedError);
    await expect(requestHand(repo, table.pokerTableId, table.hostToken, { now: T0 + MIN })).rejects.toBeInstanceOf(PokerTableClosedError);
  });

  it("with an advance count of 2 it ends when two players are left, ranking them by their chips", async () => {
    // Seat 0 has the most chips, seat 2 only 100: all in, seat 1 and seat 0 behind. With seat 1 best, then seat 2, seat 0 loses
    // its covered chips to seat 1 and seat 2 goes out alone (the side pot goes to seat 1).
    const { repo, table } = await tournamentTable([1000, 300, 100], { advanceCount: 2 });
    const hand = await playAllIn(repo, table.pokerTableId, [1, 2, 0], T0);
    expect((await repo.getHandById(hand.pokerHandId))!.street).toBe("COMPLETE");
    expect(await stacksOf(repo, table.pokerTableId)).toEqual([700, 700, 0]);
    expect((await tableOf(repo, table.pokerTableId)).closedAt).not.toBeNull();
    // Seat 2 went out first and last of three; the two with equal chips are told apart by the lower seat.
    expect(await placesOf(repo, table.pokerTableId)).toEqual([1, 2, 3]);
  });

  it("keeps going while more players than the advance count still hold chips, with the player who went out placed", async () => {
    // Seat 3 has 100 and goes all in; the others call and lose to nobody but seat 0. Three players are left, two must advance.
    const { repo, table } = await tournamentTable([1000, 1000, 1000, 100], { advanceCount: 2 });
    const started = await dealRigged(repo, table.pokerTableId, [0, 1, 2, 3], { now: T0, dealerSeatNumber: 0 });
    await callDown(repo, table, started.pokerHandId, 3);
    expect(await stacksOf(repo, table.pokerTableId)).toEqual([1300, 900, 900, 0]);
    expect((await tableOf(repo, table.pokerTableId)).closedAt).toBeNull();
    expect(await placesOf(repo, table.pokerTableId)).toEqual([null, null, null, 4]);
  });

  it("a table that never had more players than the advance count is not over after one hand in which nobody went out", async () => {
    const { repo, table } = await tournamentTable([1000, 1000], { advanceCount: 3 });
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    await foldOut(repo, first.pokerHandId);
    expect((await tableOf(repo, table.pokerTableId)).closedAt).toBeNull();
    expect(await endTournamentTableIfOver(repo, await tableOf(repo, table.pokerTableId), T0 + MIN)).toBe(false);
  });

  it("is never decided in the middle of a hand, even if the chips already say it is over", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    await startHand(repo, table.pokerTableId, { now: T0 });
    // Two players have lost everything (as it would look an instant before the hand is settled), yet the hand is still open.
    setStack(repo, table.pokerTableId, 1, 0);
    setStack(repo, table.pokerTableId, 2, 0);
    expect(await endTournamentTableIfOver(repo, await tableOf(repo, table.pokerTableId), T0 + 10_000 * MIN)).toBe(false);
    expect((await tableOf(repo, table.pokerTableId)).closedAt).toBeNull();
  });

  describe("the time limit", () => {
    it("ends the table at the end of the hand in which it runs out, ranking the players by their chips", async () => {
      // The clock started 31 minutes ago; the limit is 30. The first hand is played out now.
      const { repo, table } = await tournamentTable([1000, 1000, 1000], { timeLimitMinutes: 30 });
      const first = await startHand(repo, table.pokerTableId, { now: Date.now() - 31 * MIN });
      // While the hand is on, the table is not closed even though the time is up.
      expect((await tableOf(repo, table.pokerTableId)).closedAt).toBeNull();
      await foldOut(repo, first.pokerHandId);
      expect((await tableOf(repo, table.pokerTableId)).closedAt).not.toBeNull();
      // Nobody went out, so the places follow the chips: whoever won the blinds first, then by seat.
      const stacks = await stacksOf(repo, table.pokerTableId);
      const places = await placesOf(repo, table.pokerTableId);
      expect(places.every((p) => p !== null)).toBe(true);
      expect([...places].sort()).toEqual([1, 2, 3]);
      const byPlace = [...stacks.keys()].sort((a, b) => places[a]! - places[b]!);
      expect(byPlace.map((seat) => stacks[seat])).toEqual([...stacks].sort((a, b) => b - a));
    });

    it("does not end it while there is time left", async () => {
      const { repo, table } = await tournamentTable([1000, 1000, 1000], { timeLimitMinutes: 30 });
      const first = await startHand(repo, table.pokerTableId, { now: Date.now() - 5 * MIN });
      await foldOut(repo, first.pokerHandId);
      expect((await tableOf(repo, table.pokerTableId)).closedAt).toBeNull();
    });

    it("ends the table instead of dealing when the time ran out between hands", async () => {
      const { repo, table } = await tournamentTable([1000, 1000, 1000], { timeLimitMinutes: 30 });
      const first = await startHand(repo, table.pokerTableId, { now: Date.now() - 20 * MIN });
      await foldOut(repo, first.pokerHandId);
      expect((await tableOf(repo, table.pokerTableId)).closedAt).toBeNull();
      await expect(startHand(repo, table.pokerTableId, { now: Date.now() + 15 * MIN })).rejects.toBeInstanceOf(PokerTableClosedError);
      expect((await tableOf(repo, table.pokerTableId)).closedAt).not.toBeNull();
      expect((await placesOf(repo, table.pokerTableId)).every((p) => p !== null)).toBe(true);
    });
  });

  it("a failed attempt to close never fails the move, and the next request for a hand closes the table", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const original = repo.closeTable.bind(repo);
    const failing = vi.spyOn(repo, "closeTable").mockRejectedValueOnce(new Error("database unavailable"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(playAllIn(repo, table.pokerTableId, [0, 1, 2], T0)).resolves.toBeDefined();
    expect(failing).toHaveBeenCalledTimes(1);
    expect((await tableOf(repo, table.pokerTableId)).closedAt).toBeNull();
    // The next request for a hand finds the table over and closes it instead of dealing.
    failing.mockImplementation(original);
    await expect(startHand(repo, table.pokerTableId, { now: T0 + MIN })).rejects.toBeInstanceOf(PokerTableClosedError);
    expect((await tableOf(repo, table.pokerTableId)).closedAt).not.toBeNull();
    expect(await placesOf(repo, table.pokerTableId)).toEqual([1, 2, 3]);
    quiet.mockRestore();
  });

  it("an ordinary table, and a table with history only, are never closed by any of it", async () => {
    for (const recordsHistory of [false, true]) {
      const repo = new InMemoryPokerRepository();
      const table = await createTable(repo, { recordsHistory });
      for (let i = 0; i < 3; i++) {
        if (recordsHistory) await joinTable(repo, table.roomCode, undefined, undefined, undefined, asMember(`m${i}`, `P${i}`));
        else await joinTable(repo, table.roomCode, `Guest ${i}`);
      }
      await playAllIn(repo, table.pokerTableId, [0, 1, 2], T0);
      // Everything is with one player; the table stays open for the host to close, exactly as before.
      expect(await stacksOf(repo, table.pokerTableId)).toEqual([3000, 0, 0]);
      expect((await tableOf(repo, table.pokerTableId)).closedAt).toBeNull();
      expect(await endTournamentTableIfOver(repo, await tableOf(repo, table.pokerTableId), T0 + 10_000 * MIN)).toBe(false);
    }
  });

  it("the host can still close a tournament table at any time, and the places follow the chips", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const first = await startHand(repo, table.pokerTableId, { now: T0 });
    await foldOut(repo, first.pokerHandId);
    const { closeTable } = await import("../lib/gaming/poker/closeTable");
    await closeTable(repo, table.pokerTableId);
    expect((await tableOf(repo, table.pokerTableId)).closedAt).not.toBeNull();
    expect((await placesOf(repo, table.pokerTableId)).every((p) => p !== null)).toBe(true);
  });

  it("a seated player sees their own place once the table is over", async () => {
    const { repo, table } = await tournamentTable([1000, 1000, 1000]);
    const seats = await repo.listSeatsForTable(table.pokerTableId);
    await playAllIn(repo, table.pokerTableId, [0, 1, 2], T0);
    const places = await Promise.all(seats.map(async (s) => (await getTableState(repo, table.pokerTableId, s.participantToken)).myFinishPlace));
    expect(places).toEqual([1, 2, 3]);
    expect((await getTableState(repo, table.pokerTableId, seats[0].participantToken)).closedAt).not.toBeNull();
  });
});

describe("the create route", () => {
  let repo: InMemoryPokerRepository;

  beforeEach(() => {
    vi.stubEnv("SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-for-tests");
    vi.stubEnv("COMPETITIONS_SCHEMA_READY", "true");
    repo = new InMemoryPokerRepository();
    world.repo = repo;
    world.members = new InMemoryGamingRepository();
  });

  const post = (body: unknown) =>
    createRoute(new Request("http://localhost/api/gaming/poker/tables", { method: "POST", body: JSON.stringify(body) }));

  it("opens a tournament table from its settings, and answers with them", async () => {
    const res = await post({ tournament: { preset: "quick", advanceCount: 2, timeLimitMinutes: 45 } });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.recordsHistory).toBe(true);
    expect(json.tournament).toMatchObject({ levelMinutes: 10, advanceCount: 2, timeLimitMinutes: 45 });
    expect((await repo.getTableById(json.pokerTableId))!.tournament).toEqual(json.tournament);
  });

  it("an empty settings object is a standard tournament; no settings (or null) is an ordinary table", async () => {
    expect((await (await post({ tournament: {} })).json()).tournament).toMatchObject({ levelMinutes: 15, advanceCount: 1 });
    for (const body of [{}, { tournament: null }]) {
      const json = await (await post(body)).json();
      expect(Object.keys(json)).not.toContain("tournament");
      expect(json.recordsHistory).toBe(false);
    }
  });

  it("answers bad settings with a 400 that says what is wrong, and creates nothing", async () => {
    for (const tournament of [{ advanceCount: 0 }, { preset: "turbo" }, "yes", [], { levels: [] }]) {
      const res = await post({ tournament });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/^Poker table tournament /);
    }
  });
});

describe("what the Supabase repository sends", () => {
  async function realRepo(client: unknown) {
    const actual = await vi.importActual<typeof import("../lib/gaming/poker/db/supabasePokerRepository")>("../lib/gaming/poker/db/supabasePokerRepository");
    const repo = new actual.SupabasePokerRepository("http://127.0.0.1:1", "synthetic-service-key");
    (repo as unknown as { client: unknown }).client = client;
    return repo;
  }

  const record = (tournament: PokerTournamentConfig | null): PokerTableRecord => ({
    pokerTableId: "t1",
    roomCode: "ABCDEF",
    hostToken: "h",
    maxSeats: 6,
    closedAt: null,
    createdAt: "2026-12-26T00:00:00Z",
    startingStack: 1000,
    smallBlind: 5,
    bigBlind: 10,
    recordsHistory: tournament !== null,
    tournament,
    tournamentStartedAt: null,
  });

  it("creates a table that is not a tournament with exactly the arguments the database has known, and a tournament with one more", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const repo = await realRepo({ rpc: async (_fn: string, args: Record<string, unknown>) => (calls.push(args), { data: null, error: null }) });
    await repo.createTable(record(null));
    const config = parseTournamentInput({ preset: "quick" }, 6);
    await repo.createTable(record(config));
    expect(Object.keys(calls[0])).not.toContain("p_tournament");
    expect(calls[1].p_tournament).toEqual(config);
    expect(calls[1].p_records_history).toBe(true);
  });

  it("reads the tournament columns back, and a database without them reads as no tournament", async () => {
    const config = parseTournamentInput({ advanceCount: 2 }, 6);
    const row = { poker_table_id: "t1", room_code: "ABCDEF", host_token: "h", max_seats: 6, closed_at: null, created_at: "x", starting_stack: 1000, small_blind: 5, big_blind: 10 };
    const chain = (data: unknown) => {
      const c: Record<string, unknown> = { select: () => c, eq: () => c, is: () => c, maybeSingle: async () => ({ data, error: null }) };
      return c;
    };
    const withColumns = await realRepo({ from: () => chain({ ...row, records_history: true, tournament: config, tournament_started_at: "2026-12-26T18:00:00Z" }) });
    expect(await withColumns.getTableById("t1")).toMatchObject({ tournament: config, tournamentStartedAt: "2026-12-26T18:00:00Z", recordsHistory: true });
    const without = await realRepo({ from: () => chain(row) });
    expect(await without.getTableById("t1")).toMatchObject({ tournament: null, tournamentStartedAt: null, recordsHistory: false });
  });

  it("starts the clock only on a tournament table whose clock has not started, and raises the blinds only while they are lower", async () => {
    const statements: Array<{ values: Record<string, unknown>; filters: Array<[string, string, unknown]> }> = [];
    const client = {
      from: (table: string) => {
        expect(table).toBe("poker_tables");
        const entry = { values: {} as Record<string, unknown>, filters: [] as Array<[string, string, unknown]> };
        statements.push(entry);
        const chain: Record<string, unknown> = {
          update: (values: Record<string, unknown>) => ((entry.values = values), chain),
          eq: (column: string, value: unknown) => (entry.filters.push(["eq", column, value]), chain),
          is: (column: string, value: unknown) => (entry.filters.push(["is", column, value]), chain),
          not: (column: string, op: string, value: unknown) => (entry.filters.push([`not ${op}`, column, value]), chain),
          lt: (column: string, value: unknown) => (entry.filters.push(["lt", column, value]), chain),
          select: () => chain,
          then: (resolve: (v: unknown) => unknown) => resolve({ data: [{ poker_table_id: "t1" }], error: null }),
        };
        return chain;
      },
    };
    const repo = await realRepo(client);
    await repo.markTournamentStarted("t1", "2026-12-26T18:00:00.000Z");
    await expect(repo.raiseBlinds({ pokerTableId: "t1", smallBlind: 10, bigBlind: 20 })).resolves.toBe(true);

    expect(statements[0].values).toEqual({ tournament_started_at: "2026-12-26T18:00:00.000Z" });
    expect(statements[0].filters).toContainEqual(["eq", "poker_table_id", "t1"]);
    expect(statements[0].filters).toContainEqual(["is", "tournament_started_at", null]);
    expect(statements[0].filters).toContainEqual(["not is", "tournament", null]);

    expect(statements[1].values).toEqual({ small_blind: 10, big_blind: 20 });
    expect(statements[1].filters).toContainEqual(["eq", "poker_table_id", "t1"]);
    expect(statements[1].filters).toContainEqual(["lt", "big_blind", 20]);
  });

  it("raising the blinds says whether anything changed, and a failed write is raised to the caller", async () => {
    const answer = (data: unknown, error: unknown) => {
      const chain: Record<string, unknown> = { update: () => chain, eq: () => chain, lt: () => chain, is: () => chain, not: () => chain, select: () => chain, then: (resolve: (v: unknown) => unknown) => resolve({ data, error }) };
      return { from: () => chain };
    };
    expect(await (await realRepo(answer([], null))).raiseBlinds({ pokerTableId: "t1", smallBlind: 10, bigBlind: 20 })).toBe(false);
    await expect((await realRepo(answer(null, new Error("database unavailable")))).raiseBlinds({ pokerTableId: "t1", smallBlind: 10, bigBlind: 20 })).rejects.toThrow("database unavailable");
    await expect((await realRepo(answer(null, new Error("database unavailable")))).markTournamentStarted("t1", "x")).rejects.toThrow("database unavailable");
  });
});
