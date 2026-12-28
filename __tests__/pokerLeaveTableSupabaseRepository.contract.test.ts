/**
 * Leaving a table before its first hand, against a REAL local Postgres (migration 20261227130000). Run only on a loopback
 * database (requireLocalSupabase), never against a hosted one.
 *
 * What is pinned: the seat the token holds is deleted and its chair is free for the next player; another table's token, an empty
 * token and the creator's host token hold no seat here (403 in the route); a table whose first hand is dealt refuses and keeps the
 * seat; a closed table and an unknown table are refused with their own answers; a member at a table with history can sit down
 * again; the browser-facing roles cannot call the function at all; and a leave that races the deal never leaves a hand dealt to a
 * seat that no longer exists (the two take the same lock on the table row).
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
import { leaveTable } from "../lib/gaming/poker/leaveTable";
import {
  NotEnoughSeatedPlayersError,
  PokerSeatLockedError,
  PokerTableAccessDeniedError,
  PokerTableClosedError,
  PokerTableNotFoundError,
} from "../lib/gaming/poker/types";
import type { PokerMemberIdentity } from "../lib/gaming/poker/types";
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

async function newTable(options: { recordsHistory?: boolean } = {}) {
  const table = await createTable(repo, options);
  createdTableIds.push(table.pokerTableId);
  return table;
}
const seatNumbers = async (pokerTableId: string) => (await repo.listSeatsForTable(pokerTableId)).map((s) => s.seatNumber);

/** A real signed-up member: an auth user (Admin API) and the profile row on top of it (display names are unique across members). */
async function newMember(base: string): Promise<{ identity: () => Promise<PokerMemberIdentity> }> {
  const name = `${base} ${randomUUID().slice(0, 6)}`;
  const { data, error } = await service.auth.admin.createUser({ email: `poker-leave-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("could not create a test auth user");
  createdAuthUserIds.push(data.user.id);
  const record = await members.createGamingMember(data.user.id, name);
  return { identity: async () => ({ status: "member", gamingMemberId: record.gamingMemberId, displayName: name }) };
}

describe("leaving a table, as the database applies it", () => {
  it("deletes the seat the token holds and frees its chair for the next player", async () => {
    const table = await newTable();
    const ana = await joinTable(repo, table.roomCode, "Ana");
    await joinTable(repo, table.roomCode, "Beto");

    await expect(leaveTable(repo, table.pokerTableId, ana.participantToken)).resolves.toEqual({ seatNumber: 0 });
    expect(await seatNumbers(table.pokerTableId)).toEqual([1]);
    const again = await joinTable(repo, table.roomCode, "Ana", 0);
    expect(again.seatNumber).toBe(0);
  });

  it("holds no seat for another table's token, an empty token or the creator's key, and changes nothing", async () => {
    const table = await newTable();
    await joinTable(repo, table.roomCode, "Ana");
    const other = await newTable();
    const zoe = await joinTable(repo, other.roomCode, "Zoe");
    for (const token of [zoe.participantToken, "nobody", table.hostToken]) {
      await expect(repo.leaveSeat({ pokerTableId: table.pokerTableId, participantToken: token })).rejects.toBeInstanceOf(PokerTableAccessDeniedError);
    }
    expect(await seatNumbers(table.pokerTableId)).toEqual([0]);
    expect(await seatNumbers(other.pokerTableId)).toEqual([0]);
  });

  it("refuses once the first hand is dealt and keeps the seat", async () => {
    const table = await newTable();
    const ana = await joinTable(repo, table.roomCode, "Ana");
    await joinTable(repo, table.roomCode, "Beto");
    await startHand(repo, table.pokerTableId);
    await expect(leaveTable(repo, table.pokerTableId, ana.participantToken)).rejects.toBeInstanceOf(PokerSeatLockedError);
    expect(await seatNumbers(table.pokerTableId)).toEqual([0, 1]);
  });

  it("refuses a closed table and an unknown one", async () => {
    const table = await newTable();
    const ana = await joinTable(repo, table.roomCode, "Ana");
    await closeTable(repo, table.pokerTableId);
    await expect(leaveTable(repo, table.pokerTableId, ana.participantToken)).rejects.toBeInstanceOf(PokerTableClosedError);
    await expect(leaveTable(repo, randomUUID(), ana.participantToken)).rejects.toBeInstanceOf(PokerTableNotFoundError);
    expect(await seatNumbers(table.pokerTableId)).toEqual([0]);
  });

  it("lets a member at a table with history sit down again after leaving", async () => {
    const table = await newTable({ recordsHistory: true });
    const ana = await newMember("Ana");
    const first = await joinTable(repo, table.roomCode, undefined, 2, undefined, ana.identity);
    await leaveTable(repo, table.pokerTableId, first.participantToken);
    expect(await seatNumbers(table.pokerTableId)).toEqual([]);
    const back = await joinTable(repo, table.roomCode, undefined, 4, undefined, ana.identity);
    expect(back.seatNumber).toBe(4);
    expect(await seatNumbers(table.pokerTableId)).toEqual([4]);
  });

  it("is answered by the deal's own rule when a seat has left: not enough players, no hand", async () => {
    const table = await newTable();
    const ana = await joinTable(repo, table.roomCode, "Ana");
    await joinTable(repo, table.roomCode, "Beto");
    await leaveTable(repo, table.pokerTableId, ana.participantToken);
    await expect(startHand(repo, table.pokerTableId)).rejects.toBeInstanceOf(NotEnoughSeatedPlayersError);
    expect(await repo.getMostRecentHandForTable(table.pokerTableId)).toBeNull();
  });

  it("cannot be called by the browser-facing roles", async () => {
    const table = await newTable();
    const ana = await joinTable(repo, table.roomCode, "Ana");
    const refused = await anon.rpc("leave_poker_table_atomically", { p_poker_table_id: table.pokerTableId, p_participant_token: ana.participantToken });
    expect(refused.error).not.toBeNull();
    expect(await seatNumbers(table.pokerTableId)).toEqual([0]);
  });

  it("a leave that races the deal never leaves a hand dealt to a seat that is gone", async () => {
    for (let round = 0; round < 6; round++) {
      const table = await newTable();
      const seats = [] as Awaited<ReturnType<typeof joinTable>>[];
      for (const name of ["Ana", "Beto", "Caro"]) seats.push(await joinTable(repo, table.roomCode, name));
      const [left, dealt] = await Promise.allSettled([
        leaveTable(repo, table.pokerTableId, seats[0].participantToken),
        startHand(repo, table.pokerTableId),
      ]);
      const hand = await repo.getMostRecentHandForTable(table.pokerTableId);
      const remaining = await seatNumbers(table.pokerTableId);
      if (hand) {
        // the deal won the lock (or the leave did and the deal then saw only the seats that were left): every dealt seat still exists
        for (const seatNumber of hand.dealtSeatNumbers) expect(remaining).toContain(seatNumber);
        if (left.status === "fulfilled") expect(hand.dealtSeatNumbers).not.toContain(0);
        else expect(left.reason).toBeInstanceOf(PokerSeatLockedError);
      } else {
        // the deal lost: it was refused, and the leave went through
        expect(dealt.status).toBe("rejected");
        expect(left.status).toBe("fulfilled");
      }
    }
  });
});
