/**
 * Tournament tables against a REAL local Postgres (migration 20261226120000). Run only on a loopback database
 * (requireLocalSupabase), never against a hosted one.
 *
 * What is pinned: the calls the code running before the migration makes (eight arguments) still work and make an ordinary table; a
 * table is created as a tournament by the new argument, and is always a table with history; the database itself refuses a tournament
 * that is not an object, a tournament without history, and a started clock on a table that is not a tournament; the settings are
 * read back exactly as written; the clock is started once and never moved; the blinds can only be raised, the table is dealt at the
 * raised blinds, and a hand in play is dealt at the blinds it started with; a tournament that is played to its end closes by itself
 * with every place written; and the browser-facing roles cannot read the new columns or call the function.
 */
import { randomUUID } from "crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import { loadEnv } from "vite";

import { SupabaseGamingRepository } from "../lib/gaming/db/supabaseGamingRepository";
import { SupabasePokerRepository } from "../lib/gaming/poker/db/supabasePokerRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { startHand } from "../lib/gaming/poker/startHand";
import { applyPlayerAction } from "../lib/gaming/poker/applyPlayerAction";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { PokerTableClosedError } from "../lib/gaming/poker/types";
import type { PokerMemberIdentity } from "../lib/gaming/poker/types";
import { generateRoomCode } from "../lib/session/roomCode";
import { generateHostToken } from "../lib/session/hostToken";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = env.SUPABASE_ANON_KEY;
if (!supabaseUrl || !serviceKey || !anonKey) {
  throw new Error("SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required for contract tests.");
}

const repo = new SupabasePokerRepository(supabaseUrl, serviceKey);
const members = new SupabaseGamingRepository(supabaseUrl, serviceKey);
const service: SupabaseClient = createClient(supabaseUrl, serviceKey);
const anon: SupabaseClient = createClient(supabaseUrl, anonKey);

const MIN = 60_000;
const createdTableIds: string[] = [];
const createdAuthUserIds: string[] = [];

afterAll(async () => {
  for (const pokerTableId of createdTableIds) {
    await service.from("poker_hands").delete().eq("poker_table_id", pokerTableId);
    await service.from("poker_seats").delete().eq("poker_table_id", pokerTableId);
    await service.from("rooms").delete().eq("poker_table_id", pokerTableId);
    await service.from("poker_tables").delete().eq("poker_table_id", pokerTableId);
  }
  for (const id of createdAuthUserIds) await service.auth.admin.deleteUser(id);
});

async function newMember(name: string): Promise<{ id: string; identity: () => Promise<PokerMemberIdentity> }> {
  const { data, error } = await service.auth.admin.createUser({ email: `poker-tournament-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("could not create a test auth user");
  createdAuthUserIds.push(data.user.id);
  const record = await members.createGamingMember(data.user.id, name);
  return { id: record.gamingMemberId, identity: async () => ({ status: "member", gamingMemberId: record.gamingMemberId, displayName: name }) };
}

async function tournamentTable(settings: Record<string, unknown> = {}) {
  const table = await createTable(repo, { startingStack: 1000, tournament: settings });
  createdTableIds.push(table.pokerTableId);
  return table;
}

const sit = (roomCode: string, who: { identity: () => Promise<PokerMemberIdentity> }) =>
  joinTable(repo, roomCode, undefined, undefined, undefined, who.identity);

async function seatedTable(count: number, settings: Record<string, unknown> = {}) {
  const table = await tournamentTable(settings);
  const people = [];
  for (let i = 0; i < count; i++) {
    const person = await newMember(`Player ${i} ${randomUUID().slice(0, 8)}`); // display names are unique (20261224120000)
    await sit(table.roomCode, person);
    people.push(person);
  }
  return { table, people };
}

async function foldOut(pokerHandId: string) {
  for (let i = 0; i < 30; i++) {
    const hand = await repo.getHandById(pokerHandId);
    if (!hand || hand.street === "COMPLETE" || hand.currentActorSeatNumber === null) return;
    await applyPlayerAction(repo, { pokerHandId, seatNumber: hand.currentActorSeatNumber, actionType: "FOLD", amount: null, idempotencyKey: randomUUID() });
  }
}

const blindsPosted = async (pokerHandId: string) =>
  (await repo.listActionsForHand(pokerHandId)).filter((a) => a.actionType.startsWith("POST_")).map((a) => [a.actionType, a.amount] as const);

const storedTable = async (pokerTableId: string) =>
  (await service.from("poker_tables").select("small_blind, big_blind, records_history, tournament, tournament_started_at, closed_at").eq("poker_table_id", pokerTableId).single()).data!;

describe("the migration, as a database applies it", () => {
  const oldCall = (tableId: string, extra: Record<string, unknown> = {}) =>
    service.rpc("create_poker_table_atomically", {
      p_poker_table_id: tableId,
      p_room_code: generateRoomCode(),
      p_host_token: generateHostToken(),
      p_max_seats: 6,
      p_starting_stack: 1000,
      p_small_blind: 5,
      p_big_blind: 10,
      ...extra,
    });

  it("still answers the calls the code running BEFORE the migration makes: an ordinary table, and a table with history", async () => {
    const plainId = randomUUID();
    createdTableIds.push(plainId);
    expect((await oldCall(plainId)).error).toBeNull();
    expect(await storedTable(plainId)).toMatchObject({ records_history: false, tournament: null, tournament_started_at: null });

    const historyId = randomUUID();
    createdTableIds.push(historyId);
    expect((await oldCall(historyId, { p_records_history: true })).error).toBeNull();
    expect(await storedTable(historyId)).toMatchObject({ records_history: true, tournament: null, tournament_started_at: null });
  });

  it("creates a tournament table from the new argument, and it is a table with history whatever the caller said", async () => {
    const settings = { levels: [{ smallBlind: 5, bigBlind: 10 }, { smallBlind: 10, bigBlind: 20 }], levelMinutes: 10, advanceCount: 1, timeLimitMinutes: null };
    for (const history of [undefined, false, true]) {
      const tableId = randomUUID();
      createdTableIds.push(tableId);
      const created = await oldCall(tableId, { p_tournament: settings, ...(history === undefined ? {} : { p_records_history: history }) });
      expect(created.error).toBeNull();
      expect(await storedTable(tableId)).toMatchObject({ records_history: true, tournament: settings, tournament_started_at: null });
    }
  });

  it("the database itself refuses a tournament that is not an object, one without history, and a clock on a table that is not a tournament", async () => {
    const table = await tournamentTable();
    const notAnObject = await service.from("poker_tables").update({ tournament: [] }).eq("poker_table_id", table.pokerTableId);
    expect(notAnObject.error?.code).toBe("23514");

    const plain = await createTable(repo);
    createdTableIds.push(plain.pokerTableId);
    const noHistory = await service.from("poker_tables").update({ tournament: { levels: [] } }).eq("poker_table_id", plain.pokerTableId);
    expect(noHistory.error?.code).toBe("23514");
    const clockWithoutTournament = await service.from("poker_tables").update({ tournament_started_at: new Date().toISOString() }).eq("poker_table_id", plain.pokerTableId);
    expect(clockWithoutTournament.error?.code).toBe("23514");

    const withoutHistory = await service.from("poker_tables").update({ records_history: false }).eq("poker_table_id", table.pokerTableId);
    expect(withoutHistory.error?.code).toBe("23514"); // a tournament table cannot be turned into one without history either
  });

  it("the browser-facing roles cannot read the new columns or call the function", async () => {
    for (const column of ["tournament", "tournament_started_at"]) {
      const res = await anon.from("poker_tables").select(column);
      expect(res.error).not.toBeNull();
      expect(res.data).toBeNull();
    }
    const call = await anon.rpc("create_poker_table_atomically", {
      p_poker_table_id: randomUUID(),
      p_room_code: generateRoomCode(),
      p_host_token: "x",
      p_max_seats: 6,
      p_starting_stack: 1000,
      p_small_blind: 5,
      p_big_blind: 10,
      p_tournament: { levels: [] },
    });
    expect(call.error).not.toBeNull();
  });
});

describe("the repository, against the real tables", () => {
  it("reads the settings back exactly as they were written, and a table that is not a tournament reads as none", async () => {
    const table = await tournamentTable({ preset: "quick", advanceCount: 2, timeLimitMinutes: 45 });
    const read = await repo.getTableById(table.pokerTableId);
    expect(read!.tournament).toEqual(table.tournament);
    expect(read!.tournament).toMatchObject({ levelMinutes: 10, advanceCount: 2, timeLimitMinutes: 45 });
    expect(read!.tournamentStartedAt).toBeNull();
    expect(read!.recordsHistory).toBe(true);
    expect([read!.smallBlind, read!.bigBlind]).toEqual([5, 10]);

    const plain = await createTable(repo);
    createdTableIds.push(plain.pokerTableId);
    expect(await repo.getTableById(plain.pokerTableId)).toMatchObject({ tournament: null, tournamentStartedAt: null });
  });

  it("the clock is started once: a second start, even with another time, changes nothing, and a table that is not a tournament has none", async () => {
    const table = await tournamentTable();
    await repo.markTournamentStarted(table.pokerTableId, "2026-12-26T18:00:00.000Z");
    await repo.markTournamentStarted(table.pokerTableId, "2026-12-26T19:30:00.000Z");
    expect(Date.parse((await storedTable(table.pokerTableId)).tournament_started_at!)).toBe(Date.parse("2026-12-26T18:00:00.000Z"));

    const plain = await createTable(repo, { recordsHistory: true });
    createdTableIds.push(plain.pokerTableId);
    await repo.markTournamentStarted(plain.pokerTableId, "2026-12-26T18:00:00.000Z");
    expect((await storedTable(plain.pokerTableId)).tournament_started_at).toBeNull();
  });

  it("the blinds can only be raised: raising says so, and equal or lower blinds change nothing", async () => {
    const table = await tournamentTable();
    expect(await repo.raiseBlinds({ pokerTableId: table.pokerTableId, smallBlind: 10, bigBlind: 20 })).toBe(true);
    expect(await repo.raiseBlinds({ pokerTableId: table.pokerTableId, smallBlind: 10, bigBlind: 20 })).toBe(false);
    expect(await repo.raiseBlinds({ pokerTableId: table.pokerTableId, smallBlind: 5, bigBlind: 10 })).toBe(false);
    expect(await storedTable(table.pokerTableId)).toMatchObject({ small_blind: 10, big_blind: 20 });
  });
});

describe("a tournament played on the real functions", () => {
  it("the first hand starts the clock and is dealt at the first level; a hand after the level's time is dealt at the next level's blinds", async () => {
    const { table } = await seatedTable(3);
    const t0 = Date.now();
    const first = await startHand(repo, table.pokerTableId, { now: t0 });
    expect(Date.parse((await storedTable(table.pokerTableId)).tournament_started_at!)).toBe(t0);
    expect(await blindsPosted(first.pokerHandId)).toEqual([["POST_SMALL_BLIND", 5], ["POST_BIG_BLIND", 10]]);

    // While the first hand is on, the clock running out changes nothing: the same hand comes back and the blinds stay.
    const again = await startHand(repo, table.pokerTableId, { now: t0 + 45 * MIN });
    expect(again.pokerHandId).toBe(first.pokerHandId);
    expect(await storedTable(table.pokerTableId)).toMatchObject({ small_blind: 5, big_blind: 10 });

    await foldOut(first.pokerHandId);
    const second = await startHand(repo, table.pokerTableId, { now: t0 + 16 * MIN });
    expect(await storedTable(table.pokerTableId)).toMatchObject({ small_blind: 10, big_blind: 20 });
    expect(await blindsPosted(second.pokerHandId)).toEqual([["POST_SMALL_BLIND", 10], ["POST_BIG_BLIND", 20]]);
    const state = await getTableState(repo, table.pokerTableId, table.hostToken, t0 + 16 * MIN);
    expect(state.tournament).toMatchObject({ started: true, level: 2 });
  });

  it("an absent player is dealt in at a tournament table", async () => {
    const { table } = await seatedTable(3);
    for (let previous = 0; previous < 2; previous++) {
      expect(await repo.recordMissedTurn({ pokerTableId: table.pokerTableId, seatNumber: 2, previous })).toBe(true);
    }
    const hand = await startHand(repo, table.pokerTableId, { dealerSeatNumber: 0, now: Date.now() });
    expect([...hand.dealtSeatNumbers].sort()).toEqual([0, 1, 2]);
  });

  it("played to its end it closes by itself, with the places written, and takes no more hands", async () => {
    const { table } = await seatedTable(2);
    // Seat 1 is the short stack, so a lost showdown takes it out.
    await service.from("poker_seats").update({ stack: 50 }).eq("poker_table_id", table.pokerTableId).eq("seat_number", 1);
    const started = await startHand(repo, table.pokerTableId, { now: Date.now() });
    for (let i = 0; i < 12; i++) {
      const hand = await repo.getHandById(started.pokerHandId);
      if (!hand || hand.street === "COMPLETE" || hand.currentActorSeatNumber === null) break;
      await applyPlayerAction(repo, { pokerHandId: started.pokerHandId, seatNumber: hand.currentActorSeatNumber, actionType: "ALL_IN", amount: null, idempotencyKey: randomUUID() });
    }
    const seats = await repo.listSeatsForTable(table.pokerTableId);
    expect(seats.reduce((sum, s) => sum + s.stack, 0)).toBe(1050); // chips are conserved
    const stored = await storedTable(table.pokerTableId);
    if (seats.some((s) => s.stack === 0)) {
      expect(stored.closed_at).not.toBeNull();
      expect(seats.map((s) => s.finishPlace).sort()).toEqual([1, 2]);
      await expect(startHand(repo, table.pokerTableId, { now: Date.now() })).rejects.toBeInstanceOf(PokerTableClosedError);
    } else {
      // A split pot: nobody went out, so nothing ends and nobody has a place.
      expect(stored.closed_at).toBeNull();
      expect(seats.map((s) => s.finishPlace)).toEqual([null, null]);
    }
  });

  it("the time limit ends the table instead of dealing another hand, ranking the players by their chips", async () => {
    const { table } = await seatedTable(3, { timeLimitMinutes: 30 });
    const t0 = Date.now();
    const first = await startHand(repo, table.pokerTableId, { now: t0 });
    await foldOut(first.pokerHandId);
    await expect(startHand(repo, table.pokerTableId, { now: t0 + 31 * MIN })).rejects.toBeInstanceOf(PokerTableClosedError);
    expect((await storedTable(table.pokerTableId)).closed_at).not.toBeNull();
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.finishPlace).sort()).toEqual([1, 2, 3]);
  });
});
