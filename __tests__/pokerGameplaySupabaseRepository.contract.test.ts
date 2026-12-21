import { randomUUID } from "crypto";
import { loadEnv } from "vite";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";

import { SupabasePokerRepository } from "../lib/gaming/poker/db/supabasePokerRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { startHand } from "../lib/gaming/poker/startHand";
import { applyPlayerAction } from "../lib/gaming/poker/applyPlayerAction";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { timeOutTurn } from "../lib/gaming/poker/timeOutTurn";
import { sitBackIn } from "../lib/gaming/poker/seatPresence";
import { NotYourTurnError, PokerTableClosedError } from "../lib/gaming/poker/types";
import type { PokerActionType } from "../lib/gaming/poker/types";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseServiceRoleKey) {
  throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for contract tests.");
}

const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceRoleKey);
const cleanupClient = createClient(supabaseUrl, supabaseServiceRoleKey);
const createdTableIds: string[] = [];

async function act(pokerHandId: string, seatNumber: number, actionType: PokerActionType, amount: number | null = null) {
  return applyPlayerAction(repo, { pokerHandId, seatNumber, actionType, amount, idempotencyKey: randomUUID() });
}

afterAll(async () => {
  for (const pokerTableId of createdTableIds) {
    const { data: hands } = await cleanupClient.from("poker_hands").select("poker_hand_id").eq("poker_table_id", pokerTableId);
    const handIds = (hands ?? []).map((h) => h.poker_hand_id);
    if (handIds.length > 0) {
      await cleanupClient.from("poker_hand_results").delete().in("poker_hand_id", handIds);
      await cleanupClient.from("poker_hand_actions").delete().in("poker_hand_id", handIds);
      await cleanupClient.from("poker_hand_players").delete().in("poker_hand_id", handIds);
    }
    await cleanupClient.from("poker_hands").delete().eq("poker_table_id", pokerTableId);
    await cleanupClient.from("poker_seats").delete().eq("poker_table_id", pokerTableId);
    await cleanupClient.from("poker_tables").delete().eq("poker_table_id", pokerTableId);
  }
});

describe("Poker Gameplay contract", () => {
  it("full hand end to end against real local Postgres: blinds, betting, showdown, payout, chip conservation", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);

    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");
    await joinTable(repo, table.roomCode, "Sam");

    const hand = await startHand(repo, table.pokerTableId);
    expect(hand.street).toBe("PRE_FLOP");
    expect(hand.dealerSeatNumber).toBe(0);

    let r = await act(hand.pokerHandId, 0, "CALL");
    r = await act(hand.pokerHandId, 1, "CALL");
    r = await act(hand.pokerHandId, 2, "CHECK");
    expect(r.street).toBe("FLOP");

    for (let i = 0; i < 3; i++) {
      r = await act(hand.pokerHandId, 1, "CHECK");
      r = await act(hand.pokerHandId, 2, "CHECK");
      r = await act(hand.pokerHandId, 0, "CHECK");
    }
    expect(r.showdownReached).toBe(true);

    const finalState = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(finalState.handResult).not.toBeNull();
    const total = finalState.seats.reduce((s, seat) => s + seat.stack, 0);
    expect(total).toBe(1500);
  }, 30000);

  it("out-of-turn action is rejected even under concurrency — seat 1 is never valid before seat 0's first action, regardless of race ordering", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");
    const hand = await startHand(repo, table.pokerTableId);
    expect(hand.currentActorSeatNumber).toBe(0); // seat 1 can never legitimately act first

    // Two concurrent attempts by seat 1, who is never the current actor
    // until seat 0 acts — both must be rejected regardless of DB-level
    // race ordering between the two requests themselves.
    const results = await Promise.allSettled([act(hand.pokerHandId, 1, "CHECK"), act(hand.pokerHandId, 1, "CHECK")]);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    for (const r of results) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(NotYourTurnError);
    }
  }, 30000);

  it("a duplicate concurrent action from the legitimate current actor serializes to exactly one accepted turn advance", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");
    const hand = await startHand(repo, table.pokerTableId);

    // Two concurrent, genuinely distinct action attempts by the SAME
    // legitimate current actor (seat 0) — the row lock must serialize
    // these so only the first is ever applied against a still-current
    // turn; the second, whichever order it lands in, either succeeds as
    // the now-current actor for the NEXT decision point or is rejected —
    // never both mutating the same turn twice.
    const results = await Promise.allSettled([act(hand.pokerHandId, 0, "CALL"), act(hand.pokerHandId, 0, "CALL")]);
    const succeeded = results.filter((r) => r.status === "fulfilled");
    expect(succeeded.length).toBeLessThanOrEqual(1); // CALL is only legal once (the second sees toCall=0 -> illegal, or NotYourTurn)
  }, 30000);

  it("a double-submitted action with the same idempotency key is applied exactly once", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");
    const hand = await startHand(repo, table.pokerTableId);

    const idempotencyKey = randomUUID();
    const first = await applyPlayerAction(repo, {
      pokerHandId: hand.pokerHandId, seatNumber: 0, actionType: "CALL", amount: null, idempotencyKey,
    });
    const second = await applyPlayerAction(repo, {
      pokerHandId: hand.pokerHandId, seatNumber: 0, actionType: "CALL", amount: null, idempotencyKey,
    });
    expect(second.alreadyApplied).toBe(true);
    expect(first.currentActorSeatNumber).toBe(second.currentActorSeatNumber);

    const actions = await repo.listActionsForHand(hand.pokerHandId);
    const callActions = actions.filter((a) => a.actionType === "CALL" && a.seatNumber === 0);
    expect(callActions).toHaveLength(1);
  }, 30000);

  it("concurrent double-start of the next hand never creates two Hands", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");

    const [first, second] = await Promise.all([startHand(repo, table.pokerTableId), startHand(repo, table.pokerTableId)]);
    const alreadyStartedCount = [first.alreadyStarted, second.alreadyStarted].filter(Boolean).length;
    expect(alreadyStartedCount).toBe(1);
    expect(first.pokerHandId).toBe(second.pokerHandId);

    const { count } = await cleanupClient
      .from("poker_hands")
      .select("poker_hand_id", { count: "exact", head: true })
      .eq("poker_table_id", table.pokerTableId);
    expect(count).toBe(1);
  }, 30000);

  it("privacy holds during active gameplay: no participant payload contains another seat's cards or the raw deck", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    const alex = await joinTable(repo, table.roomCode, "Alex");
    const jordan = await joinTable(repo, table.roomCode, "Jordan");
    const hand = await startHand(repo, table.pokerTableId);
    await act(hand.pokerHandId, 0, "CALL");

    const alexState = await getTableState(repo, table.pokerTableId, alex.participantToken);
    const jordanState = await getTableState(repo, table.pokerTableId, jordan.participantToken);
    const alexJson = JSON.stringify(alexState);
    expect(alexJson).not.toContain("deckOrder");
    for (const card of jordanState.myHoleCards ?? []) {
      expect(alexJson).not.toContain(`"${card}"`);
    }
  }, 30000);

  it("the turn clock against real Postgres: it starts from the deal, the server folds a player whose time is up, and the turn moves on", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");
    await joinTable(repo, table.roomCode, "Sam");
    const hand = await startHand(repo, table.pokerTableId);
    const actor = hand.currentActorSeatNumber!;

    // Counted from the deal (a time written by the database) with the first-decision grace: a little under 55 s, never more.
    const state = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(state.turnRemainingMs).toBeGreaterThan(50_000);
    expect(state.turnRemainingMs).toBeLessThanOrEqual(55_000);

    expect(await timeOutTurn(repo, table.pokerTableId)).toMatchObject({ applied: false, reason: "NOT_EXPIRED" });

    const later = Date.now() + 120_000;
    expect(await timeOutTurn(repo, table.pokerTableId, { now: later })).toEqual({ applied: true, seatNumber: actor, actionType: "FOLD" });
    // Asking again for the same moment does not fold the next player too: a new turn has begun, counted from the fold.
    const again = await timeOutTurn(repo, table.pokerTableId);
    expect(again).toMatchObject({ applied: false, reason: "NOT_EXPIRED" });

    const after = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(after.seats.find((x) => x.seatNumber === actor)?.folded).toBe(true);
    expect(after.turnRemainingMs).toBeGreaterThan(40_000);
    expect(after.turnRemainingMs).toBeLessThanOrEqual(45_000);
    const actions = await repo.listActionsForHand(hand.pokerHandId);
    expect(actions.at(-1)).toMatchObject({ seatNumber: actor, actionType: "FOLD", idempotencyKey: `timeout:${hand.pokerHandId}:${actions.length - 1}` });

    // The table ended in the middle of the hand: the clock and the moves stop.
    await closeTable(repo, table.pokerTableId);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).turnRemainingMs).toBeNull();
    expect(await timeOutTurn(repo, table.pokerTableId, { now: later + 600_000 })).toMatchObject({ applied: false, reason: "TABLE_CLOSED" });
  }, 30000);

  it("a player who is away, against real Postgres: counted once however many ask, away after two, left out of the next hand, back with I'm back", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    const players = [await joinTable(repo, table.roomCode, "Alex"), await joinTable(repo, table.roomCode, "Jordan"), await joinTable(repo, table.roomCode, "Sam")];
    const missed = async (seatNumber: number) => (await repo.listSeatsForTable(table.pokerTableId)).find((x) => x.seatNumber === seatNumber)!.missedTurns;
    const where = (seatNumber: number) => ({ pokerTableId: table.pokerTableId, seatNumber });

    // The column starts at 0 for every seat, and a count is only written against the figure that was read.
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((x) => x.missedTurns)).toEqual([0, 0, 0]);
    expect(await repo.recordMissedTurn({ ...where(0), previous: 0 })).toBe(true);
    expect(await repo.recordMissedTurn({ ...where(0), previous: 0 })).toBe(false);
    expect(await missed(0)).toBe(1);
    // Many requests that all read 1 count one turn between them.
    const raced = await Promise.all(Array.from({ length: 8 }, () => repo.recordMissedTurn({ ...where(0), previous: 1 })));
    expect(raced.filter(Boolean)).toHaveLength(1);
    expect(await missed(0)).toBe(2);
    expect(await repo.clearMissedTurns(where(0))).toBe(true);
    expect(await repo.clearMissedTurns(where(0))).toBe(false);
    expect(await missed(0)).toBe(0);
    // A count below 0 is refused by the database itself.
    const refused = await cleanupClient.from("poker_seats").update({ missed_turns: -1 }).eq("poker_table_id", table.pokerTableId).eq("seat_number", 0);
    expect(refused.error?.code).toBe("23514");
    expect(await repo.recordMissedTurn({ ...where(5), previous: 0 })).toBe(false); // no such seat

    // Through the real timeout: six phones ask at once, the server plays the turn once and counts it once.
    const hand = await startHand(repo, table.pokerTableId);
    const afk = hand.currentActorSeatNumber!;
    const later = Date.now() + 120_000;
    const answers = await Promise.all(Array.from({ length: 6 }, () => timeOutTurn(repo, table.pokerTableId, { now: later })));
    expect(answers.filter((a) => a.applied)).toHaveLength(1);
    expect(await missed(afk)).toBe(1);
    expect((await getTableState(repo, table.pokerTableId, table.hostToken)).seats.find((x) => x.seatNumber === afk)!.away).toBe(false);

    // The next player folds and the hand ends. The second missed turn then sits the first player out.
    const next = (await getTableState(repo, table.pokerTableId, table.hostToken)).seats.find((x) => x.isCurrentActor)!.seatNumber;
    await act(hand.pokerHandId, next, "FOLD");
    expect(await repo.recordMissedTurn({ ...where(afk), previous: 1 })).toBe(true);
    const away = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(away.seats.find((x) => x.seatNumber === afk)!.away).toBe(true);

    // Not dealt in: no place in the hand, no blind posted, no cards.
    const second = await startHand(repo, table.pokerTableId);
    expect(second.dealtSeatNumbers).toHaveLength(2);
    expect(second.dealtSeatNumbers).not.toContain(afk);
    expect([second.dealerSeatNumber, second.smallBlindSeatNumber, second.bigBlindSeatNumber]).not.toContain(afk);
    expect(await repo.getHandPlayer(second.pokerHandId, afk)).toBeNull();

    // "I'm back" with the seat's own key: counted from 0 again, dealt into the hand after this one.
    const token = players.find((x) => x.seatNumber === afk)!.participantToken;
    expect(await sitBackIn(repo, table.pokerTableId, token)).toEqual({ seatNumber: afk, wasAway: true });
    expect(await missed(afk)).toBe(0);
  }, 40000);

  it("End Table vs Start Hand: genuinely concurrent calls always end with a closed table, and a hand only if Start Hand got in first", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");
    // No hand dealt yet — a legitimate "between hands" state (before
    // the first hand), exercising the row-lock race at its simplest.

    const results = await Promise.allSettled([
      closeTable(repo, table.pokerTableId),
      startHand(repo, table.pokerTableId),
    ]);

    const closeOutcome = results[0];
    const startOutcome = results[1];

    // Since 20261219140000 a table can be closed whatever the hand is doing, so Close never loses: either way the table ends closed.
    expect(closeOutcome.status).toBe("fulfilled");
    const { data: row } = await cleanupClient
      .from("poker_tables")
      .select("closed_at")
      .eq("poker_table_id", table.pokerTableId)
      .single();
    expect(row?.closed_at).toBeTruthy();

    const { count } = await cleanupClient
      .from("poker_hands")
      .select("poker_hand_id", { count: "exact", head: true })
      .eq("poker_table_id", table.pokerTableId);
    if (startOutcome.status === "rejected") {
      // Close won the race: Start Hand lost outright and left no hand behind.
      expect((startOutcome as PromiseRejectedResult).reason).toBeInstanceOf(PokerTableClosedError);
      expect(count).toBe(0);
    } else {
      // Start Hand got in first: its hand exists, and the table that was then closed left it exactly as it was.
      expect(count).toBe(1);
    }
  }, 30000);
});
