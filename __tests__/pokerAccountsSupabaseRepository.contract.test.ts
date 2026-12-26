/**
 * Tables with history, finishing places and «Mi historial» against a REAL local Postgres (migration 20261222200000). Run only on a
 * loopback database (requireLocalSupabase), never against a hosted one.
 *
 * What is pinned: the old calls of both SQL functions still work (code running before the migration); a table with history is
 * created, seats a member under their account, answers the same member with the same seat, never holds two seats for one member and
 * refuses a caller without a member; an ordinary table ignores a member id; a finishing place is written once and the database
 * refuses a place outside 1 to 6; the places a real played hand leaves are written; a member's own history is read newest first
 * with the right player count; a table closed before any hand records no places; and the browser-facing roles cannot read the new columns.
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
import { closeTable } from "../lib/gaming/poker/closeTable";
import { applyPlayerAction } from "../lib/gaming/poker/applyPlayerAction";
import { getMemberHistory } from "../lib/gaming/poker/getMemberHistory";
import { getTableSeats } from "../lib/gaming/poker/getTableSeats";
import { PokerAccountRequiredError, PokerTableStartedError } from "../lib/gaming/poker/types";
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

/** A real signed-up member: an auth user (Admin API) and the profile row on top of it. */
/** Display names are unique across members (20261224120000), so each test member's name gets a short random suffix; `name` is the stored one. */
async function newMember(base: string): Promise<{ id: string; name: string; identity: () => Promise<PokerMemberIdentity> }> {
  const name = `${base} ${randomUUID().slice(0, 6)}`;
  const { data, error } = await service.auth.admin.createUser({ email: `poker-accounts-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("could not create a test auth user");
  createdAuthUserIds.push(data.user.id);
  const record = await members.createGamingMember(data.user.id, name);
  return { id: record.gamingMemberId, name, identity: async () => ({ status: "member", gamingMemberId: record.gamingMemberId, displayName: name }) };
}

async function historyTable(options: { startingStack?: number } = {}) {
  const table = await createTable(repo, { recordsHistory: true, ...options });
  createdTableIds.push(table.pokerTableId);
  return table;
}

const sit = (roomCode: string, who: { identity: () => Promise<PokerMemberIdentity> }, seatNumber?: number) =>
  joinTable(repo, roomCode, undefined, seatNumber, undefined, who.identity);

describe("the migration, as a database applies it", () => {
  it("still answers the calls the code running BEFORE the migration makes (seven and six arguments)", async () => {
    const tableId = randomUUID();
    const roomCode = generateRoomCode();
    createdTableIds.push(tableId);
    const created = await service.rpc("create_poker_table_atomically", {
      p_poker_table_id: tableId,
      p_room_code: roomCode,
      p_host_token: generateHostToken(),
      p_max_seats: 6,
      p_starting_stack: 1000,
      p_small_blind: 5,
      p_big_blind: 10,
    });
    expect(created.error).toBeNull();
    const row = await service.from("poker_tables").select("records_history").eq("poker_table_id", tableId).single();
    expect(row.data).toEqual({ records_history: false });

    const joined = await service.rpc("join_poker_table_atomically", {
      p_poker_seat_id: randomUUID(),
      p_poker_table_id: tableId,
      p_display_name: "Old Code",
      p_normalized_display_name: "old code",
      p_participant_token: generateHostToken(),
      p_joined_at: new Date().toISOString(),
    });
    expect(joined.error).toBeNull();
    const seat = await service.from("poker_seats").select("gaming_member_id, finish_place, busted_hand_ordinal").eq("poker_table_id", tableId).single();
    expect(seat.data).toEqual({ gaming_member_id: null, finish_place: null, busted_hand_ordinal: null });
  });

  it("the browser-facing roles cannot read the new columns or call the functions", async () => {
    const { data, error } = await anon.from("poker_seats").select("gaming_member_id");
    expect(error).not.toBeNull();
    expect(data).toBeNull();
    for (const column of ["finish_place", "busted_hand_ordinal"]) {
      const res = await anon.from("poker_seats").select(column);
      expect(res.error).not.toBeNull();
    }
    expect((await anon.from("poker_tables").select("records_history")).error).not.toBeNull();
    const call = await anon.rpc("join_poker_table_atomically", {
      p_poker_seat_id: randomUUID(),
      p_poker_table_id: randomUUID(),
      p_display_name: "x",
      p_normalized_display_name: "x",
      p_participant_token: "x",
      p_joined_at: new Date().toISOString(),
    });
    expect(call.error).not.toBeNull();
  });
});

describe("a table with history", () => {
  it("is created with the flag, and seats a member under their account; the same member gets the same seat back", async () => {
    const table = await historyTable();
    const stored = await service.from("poker_tables").select("records_history").eq("poker_table_id", table.pokerTableId).single();
    expect(stored.data).toEqual({ records_history: true });

    const ana = await newMember("Ana Rivera");
    const first = await sit(table.roomCode, ana, 2);
    expect(first).toMatchObject({ displayName: ana.name, seatNumber: 2, recovered: false });
    const seat = await service.from("poker_seats").select("gaming_member_id").eq("poker_table_id", table.pokerTableId).single();
    expect(seat.data).toEqual({ gaming_member_id: ana.id });

    const again = await sit(table.roomCode, ana, 5);
    expect(again).toMatchObject({ pokerSeatId: first.pokerSeatId, participantToken: first.participantToken, seatNumber: 2, recovered: true });
    expect((await repo.listSeatsForTable(table.pokerTableId)).length).toBe(1);
  });

  it("refuses a caller without a member (the database itself, not only the domain)", async () => {
    const table = await historyTable();
    await expect(
      repo.joinTable({ pokerTableId: table.pokerTableId, displayName: "Guest", normalizedDisplayName: "guest", participantToken: generateHostToken() })
    ).rejects.toBeInstanceOf(PokerAccountRequiredError);
    expect(await repo.listSeatsForTable(table.pokerTableId)).toHaveLength(0);
  });

  it("never holds two seats for one member (partial unique index)", async () => {
    const table = await historyTable();
    const ana = await newMember("Ana");
    await sit(table.roomCode, ana, 0);
    const duplicate = await service.from("poker_seats").insert({
      poker_seat_id: randomUUID(),
      poker_table_id: table.pokerTableId,
      seat_number: 3,
      display_name: "Ana Again",
      normalized_display_name: "ana again",
      participant_token: generateHostToken(),
      gaming_member_id: ana.id,
    });
    expect(duplicate.error?.code).toBe("23505");
    // (Two members who share a name can no longer exist: display names are unique since 20261224120000.)
  });

  it("an ordinary table ignores a member id and keeps no account", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);
    const ana = await newMember("Ana");
    await repo.joinTable({ pokerTableId: table.pokerTableId, displayName: "Guest Ana", normalizedDisplayName: "guest ana", participantToken: generateHostToken(), gamingMemberId: ana.id });
    const seat = await service.from("poker_seats").select("gaming_member_id").eq("poker_table_id", table.pokerTableId).single();
    expect(seat.data).toEqual({ gaming_member_id: null });
  });

  it("the seats view says it keeps history and whether it has started, and nothing about accounts or places", async () => {
    const table = await historyTable();
    const ana = await newMember("Ana");
    const ben = await newMember("Ben");
    await sit(table.roomCode, ana);
    await sit(table.roomCode, ben);
    const before = await getTableSeats(repo, table.roomCode);
    expect(before).toMatchObject({ recordsHistory: true });
    expect((before as { started?: true }).started).toBeUndefined();
    await startHand(repo, table.pokerTableId);
    const after = await getTableSeats(repo, table.roomCode);
    expect(after).toMatchObject({ recordsHistory: true, started: true });
    const wire = JSON.stringify(after);
    for (const secret of [ana.id, ben.id, "finish", "gaming"]) expect(wire).not.toContain(secret);
  });

  it("takes no new member once the first hand is dealt, and still gives a seated member their seat back", async () => {
    const table = await historyTable();
    const ana = await newMember("Ana");
    const ben = await newMember("Ben");
    const late = await newMember("Late");
    await sit(table.roomCode, ana);
    await sit(table.roomCode, ben);
    await startHand(repo, table.pokerTableId);
    await expect(sit(table.roomCode, late)).rejects.toBeInstanceOf(PokerTableStartedError);
    expect(await sit(table.roomCode, ana)).toMatchObject({ recovered: true });
  });
});

describe("finishing places", () => {
  it("are written once: a second write changes nothing, and the database refuses a place outside 1 to 6", async () => {
    const table = await historyTable();
    const ana = await newMember("Ana");
    await sit(table.roomCode, ana, 0);
    await repo.recordStandings({ pokerTableId: table.pokerTableId, standings: [{ seatNumber: 0, finishPlace: 2, bustedHandOrdinal: 3 }] });
    await repo.recordStandings({ pokerTableId: table.pokerTableId, standings: [{ seatNumber: 0, finishPlace: 1, bustedHandOrdinal: 9 }] });
    const [seat] = await repo.listSeatsForTable(table.pokerTableId);
    expect(seat).toMatchObject({ finishPlace: 2, bustedHandOrdinal: 3 });

    const outOfRange = await service.from("poker_seats").update({ finish_place: 7 }).eq("poker_table_id", table.pokerTableId);
    expect(outOfRange.error?.code).toBe("23514");
    const zero = await service.from("poker_seats").update({ finish_place: 0 }).eq("poker_table_id", table.pokerTableId);
    expect(zero.error?.code).toBe("23514");
    const badHand = await service.from("poker_seats").update({ busted_hand_ordinal: 0 }).eq("poker_table_id", table.pokerTableId);
    expect(badHand.error?.code).toBe("23514");
  });

  it("a hand played to a showdown with everybody all in leaves the places its result says", async () => {
    const table = await historyTable();
    const ana = await newMember("Ana");
    const ben = await newMember("Ben");
    await sit(table.roomCode, ana, 0);
    await sit(table.roomCode, ben, 1);
    // Ben is the short stack, so a lost showdown takes him out.
    await service.from("poker_seats").update({ stack: 50 }).eq("poker_table_id", table.pokerTableId).eq("seat_number", 1);
    const started = await startHand(repo, table.pokerTableId);
    for (let i = 0; i < 12; i++) {
      const hand = await repo.getHandById(started.pokerHandId);
      if (!hand || hand.street === "COMPLETE" || hand.currentActorSeatNumber === null) break;
      await applyPlayerAction(repo, { pokerHandId: started.pokerHandId, seatNumber: hand.currentActorSeatNumber, actionType: "ALL_IN", amount: null, idempotencyKey: randomUUID() });
    }
    const seats = await repo.listSeatsForTable(table.pokerTableId);
    const stacks = seats.map((s) => s.stack);
    expect(stacks.reduce((a, b) => a + b, 0)).toBe(1050); // chips are conserved
    if (stacks.includes(0)) {
      // Somebody went out: the one with no chips is second, the other won the game.
      const out = seats.find((s) => s.stack === 0)!;
      const won = seats.find((s) => s.stack > 0)!;
      expect(out.finishPlace).toBe(2);
      expect(out.bustedHandOrdinal).toBe(1);
      expect(won.finishPlace).toBe(1);
    } else {
      // A split pot: nobody went out, so nobody has a place.
      expect(seats.map((s) => s.finishPlace)).toEqual([null, null]);
    }
  });

  it("closing a table before any hand was dealt records no places", async () => {
    const table = await historyTable();
    const ana = await newMember("Ana");
    const ben = await newMember("Ben");
    await sit(table.roomCode, ana);
    await sit(table.roomCode, ben);
    await closeTable(repo, table.pokerTableId);
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.finishPlace)).toEqual([null, null]);
  });
});

describe("a member's own history", () => {
  it("lists the member's tables newest first with the player count and what they finished, and nobody else's", async () => {
    const ana = await newMember("Ana");
    const ben = await newMember("Ben");
    const older = await historyTable();
    await sit(older.roomCode, ana, 0);
    await sit(older.roomCode, ben, 1);
    await repo.recordStandings({ pokerTableId: older.pokerTableId, standings: [{ seatNumber: 0, finishPlace: 1, bustedHandOrdinal: null }, { seatNumber: 1, finishPlace: 2, bustedHandOrdinal: 4 }] });
    await closeTable(repo, older.pokerTableId);
    await new Promise((r) => setTimeout(r, 20));
    const newer = await historyTable();
    await sit(newer.roomCode, ana, 3);
    const bensOnly = await historyTable();
    await sit(bensOnly.roomCode, ben, 0);

    const history = await getMemberHistory(repo, ana.identity);
    expect(history.tables.map((t) => t.roomCode)).toEqual([newer.roomCode, older.roomCode]);
    expect(history.tables[0]).toMatchObject({ status: "playing", players: 1, finishPlace: null, startingStack: 1000, smallBlind: 5, bigBlind: 10 });
    expect(history.tables[1]).toMatchObject({ status: "finished", players: 2, finishPlace: 1 });
    expect(history.summary).toEqual({ tablesPlayed: 2, placed: 1, wins: 1, bestPlace: 1 });
    const wire = JSON.stringify(history);
    for (const secret of [ana.id, ben.id, bensOnly.roomCode, "Ben"]) expect(wire).not.toContain(secret);
  });

  it("is empty for a member with no seats", async () => {
    const nobody = await newMember("Nobody");
    expect(await repo.listMemberHistory(nobody.id, 51)).toEqual([]);
  });
});
