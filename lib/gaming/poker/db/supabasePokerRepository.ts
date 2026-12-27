import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "crypto";

import type { PokerRepository } from "./pokerRepository";
import { RoomCodeRegistryCollisionError } from "../../../rooms/types";
import { readTournamentConfig } from "../tournamentRules";
import type {
  PokerTableRecord,
  PokerSeatRecord,
  PokerHandRecord,
  PokerHandPlayerRecord,
  PokerHandActionRecord,
  PokerHandResultRecord,
  PokerActionType,
  PokerMemberHistoryRow,
} from "../types";
import {
  PokerRoomCodeCollisionError,
  PokerTableNotFoundError,
  PokerTableClosedError,
  PokerTableFullError,
  PokerSeatTakenError,
  PokerInvalidSeatError,
  PokerDisplayNameTakenError,
  PokerAccountRequiredError,
  PokerSeatLockedError,
  PokerTableAccessDeniedError,
  NotEnoughSeatedPlayersError,
  InvalidDeckError,
  PokerHandNotFoundError,
  HandNotAcceptingActionsError,
  NotYourTurnError,
  SeatNotInHandError,
  SeatNotEligibleToActError,
  IllegalActionError,
  InvalidActionAmountError,
  HandNotAtShowdownError,
  ChipConservationViolationError,
  PokerTableHasActiveHandError,
} from "../types";

function mapTable(row: any): PokerTableRecord {
  return {
    pokerTableId: row.poker_table_id,
    roomCode: row.room_code,
    hostToken: row.host_token,
    maxSeats: row.max_seats,
    closedAt: row.closed_at,
    createdAt: row.created_at,
    startingStack: row.starting_stack,
    smallBlind: row.small_blind,
    bigBlind: row.big_blind,
    // A database that does not have the column yet (20261222200000) answers without it: every table is an ordinary table.
    recordsHistory: row.records_history === true,
    // The same for the tournament columns (20261226120000): without them every table is an ordinary one.
    tournament: readTournamentConfig(row.tournament),
    tournamentStartedAt: typeof row.tournament_started_at === "string" ? row.tournament_started_at : null,
  };
}

function mapSeat(row: any): PokerSeatRecord {
  return {
    pokerSeatId: row.poker_seat_id,
    pokerTableId: row.poker_table_id,
    seatNumber: row.seat_number,
    displayName: row.display_name,
    normalizedDisplayName: row.normalized_display_name,
    participantToken: row.participant_token,
    joinedAt: row.joined_at,
    stack: row.stack,
    isHost: row.is_host === true,
    // A database that does not have the column yet (20261220120000) answers without it: nobody is away, and play goes on as before.
    missedTurns: typeof row.missed_turns === "number" ? row.missed_turns : 0,
    // Same for this column (20261222200000): without it nobody is tied to an account.
    gamingMemberId: typeof row.gaming_member_id === "string" ? row.gaming_member_id : null,
    finishPlace: typeof row.finish_place === "number" ? row.finish_place : null,
    bustedHandOrdinal: typeof row.busted_hand_ordinal === "number" ? row.busted_hand_ordinal : null,
  };
}

/**
 * deckOrder is only ever read here from a `poker_hands` row this
 * repository itself fetched — never spread from a raw `.select("*")`
 * row into any DTO that could reach an API route without passing
 * through getTableState.ts's own explicit-projection discipline first.
 */
function mapHand(row: any): PokerHandRecord {
  return {
    pokerHandId: row.poker_hand_id,
    pokerTableId: row.poker_table_id,
    handOrdinal: row.hand_ordinal,
    dealerSeatNumber: row.dealer_seat_number,
    dealtSeatNumbers: row.dealt_seat_numbers,
    deckOrder: row.deck_order,
    dealtAt: row.dealt_at ?? row.created_at,
    street: row.street,
    smallBlindSeatNumber: row.small_blind_seat_number,
    bigBlindSeatNumber: row.big_blind_seat_number,
    currentBet: row.current_bet,
    minRaiseAmount: row.min_raise_amount,
    lastRaiseWasFull: row.last_raise_was_full,
    currentActorSeatNumber: row.current_actor_seat_number,
    completedAt: row.completed_at,
  };
}

function mapHandPlayer(row: any): PokerHandPlayerRecord {
  return {
    pokerHandId: row.poker_hand_id,
    seatNumber: row.seat_number,
    committedThisHand: row.committed_this_hand,
    committedThisStreet: row.committed_this_street,
    folded: row.folded,
    allIn: row.all_in,
    actedThisStreet: row.acted_this_street,
  };
}

function mapHandAction(row: any): PokerHandActionRecord {
  return {
    pokerHandActionId: row.poker_hand_action_id,
    pokerHandId: row.poker_hand_id,
    actionOrdinal: row.action_ordinal,
    street: row.street,
    seatNumber: row.seat_number,
    actionType: row.action_type,
    amount: row.amount,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
  };
}

function mapHandResult(row: any): PokerHandResultRecord {
  return {
    pokerHandId: row.poker_hand_id,
    board: row.board,
    pots: row.pots,
    showdownHands: row.showdown_hands,
    completedAt: row.completed_at,
  };
}

function translateNamedError(error: { code?: string; message?: string }): Error | null {
  if (error.code !== "P0001" || typeof error.message !== "string") return null;
  const table: Array<[string, () => Error]> = [
    ["POKER_TABLE_NOT_FOUND", () => new PokerTableNotFoundError()],
    ["POKER_TABLE_CLOSED", () => new PokerTableClosedError()],
    ["POKER_TABLE_FULL", () => new PokerTableFullError()],
    ["POKER_SEAT_TAKEN", () => new PokerSeatTakenError()],
    ["POKER_SEAT_INVALID", () => new PokerInvalidSeatError()],
    ["POKER_ACCOUNT_REQUIRED", () => new PokerAccountRequiredError()],
    ["POKER_SEAT_LOCKED", () => new PokerSeatLockedError()],
    ["POKER_SEAT_NOT_FOUND", () => new PokerTableAccessDeniedError()],
    ["NOT_ENOUGH_SEATED_PLAYERS", () => new NotEnoughSeatedPlayersError()],
    ["INVALID_DECK", () => new InvalidDeckError()],
    ["POKER_HAND_NOT_FOUND", () => new PokerHandNotFoundError()],
    ["HAND_NOT_ACCEPTING_ACTIONS", () => new HandNotAcceptingActionsError()],
    ["NOT_YOUR_TURN", () => new NotYourTurnError()],
    ["SEAT_NOT_IN_HAND", () => new SeatNotInHandError()],
    ["SEAT_NOT_ELIGIBLE_TO_ACT", () => new SeatNotEligibleToActError()],
    ["ILLEGAL_ACTION", () => new IllegalActionError(error.message!.split("ILLEGAL_ACTION: ")[1] ?? error.message!)],
    ["INVALID_AMOUNT", () => new InvalidActionAmountError(error.message!.split("INVALID_AMOUNT: ")[1] ?? error.message!)],
    ["INVALID_ACTION_TYPE", () => new InvalidActionAmountError(error.message!)],
    ["HAND_NOT_AT_SHOWDOWN", () => new HandNotAtShowdownError()],
    ["CHIP_CONSERVATION_VIOLATION", () => new ChipConservationViolationError()],
    ["POKER_TABLE_HAS_ACTIVE_HAND", () => new PokerTableHasActiveHandError()],
  ];
  for (const [code, build] of table) {
    if (error.message.includes(code)) return build();
  }
  return null;
}

export class SupabasePokerRepository implements PokerRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceKey: string) {
    // Same Next.js Data Cache workaround already established for
    // Predictions (see supabasePredictionsRepository.ts's own comment)
    // — applied here proactively rather than rediscovered the same way.
    this.client = createClient(supabaseUrl, supabaseServiceKey, {
      global: {
        fetch: (input, init) =>
          fetch(input, { ...init, cache: "no-store" } as RequestInit),
      },
    });
  }

  // Room Registry Slice 001: was a plain insert; now an atomic RPC
  // (create_poker_table_atomically, 0154) that also registers this
  // table's room code in the same transaction as the poker_tables
  // insert itself — either both persist or neither does. Same columns,
  // same values this method already sent before this Slice; no Poker
  // gameplay behavior changes.
  async createTable(record: PokerTableRecord): Promise<void> {
    const { error } = await this.client.rpc("create_poker_table_atomically", {
      p_poker_table_id: record.pokerTableId,
      p_room_code: record.roomCode,
      p_host_token: record.hostToken,
      p_max_seats: record.maxSeats,
      p_starting_stack: record.startingStack,
      p_small_blind: record.smallBlind,
      p_big_blind: record.bigBlind,
      // Sent only for a table with history, so an ordinary table is created exactly as before, also by a database that does
      // not have the argument yet (20261222200000).
      ...(record.recordsHistory ? { p_records_history: true } : {}),
      // Only for a tournament table, for the same reason (20261226120000).
      ...(record.tournament ? { p_tournament: record.tournament } : {}),
    });
    if (error) {
      if (error.code === "23505" && error.message.includes("poker_tables_room_code_active_unique")) {
        throw new PokerRoomCodeCollisionError();
      }
      if (error.code === "23505" && error.message.includes("rooms_room_code_unique")) {
        throw new RoomCodeRegistryCollisionError();
      }
      throw error;
    }
  }

  async getTableById(pokerTableId: string): Promise<PokerTableRecord | null> {
    const { data, error } = await this.client
      .from("poker_tables")
      .select("*")
      .eq("poker_table_id", pokerTableId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapTable(data) : null;
  }

  async getActiveTableByRoomCode(roomCode: string): Promise<PokerTableRecord | null> {
    const { data, error } = await this.client
      .from("poker_tables")
      .select("*")
      .eq("room_code", roomCode)
      .is("closed_at", null)
      .maybeSingle();
    if (error) throw error;
    return data ? mapTable(data) : null;
  }

  async joinTable(input: {
    pokerTableId: string;
    displayName: string;
    normalizedDisplayName: string;
    participantToken: string;
    seatNumber?: number;
    isHost?: boolean;
    gamingMemberId?: string;
  }): Promise<Omit<PokerSeatRecord, "isHost" | "gamingMemberId">> {
    const { data, error } = await this.client.rpc("join_poker_table_atomically", {
      p_poker_seat_id: randomUUID(),
      p_poker_table_id: input.pokerTableId,
      p_display_name: input.displayName,
      p_normalized_display_name: input.normalizedDisplayName,
      p_participant_token: input.participantToken,
      p_joined_at: new Date().toISOString(),
      // Both sent only when asked for, so a plain join also works against the six-argument function.
      ...(input.seatNumber === undefined ? {} : { p_seat_number: input.seatNumber }),
      ...(input.isHost ? { p_is_host: true } : {}),
      // Only for a member sitting at a table with history; a plain join never mentions it.
      ...(input.gamingMemberId === undefined ? {} : { p_gaming_member_id: input.gamingMemberId }),
    });

    if (error) {
      const translated = translateNamedError(error);
      if (translated) throw translated;
      if (
        error.code === "23505" &&
        error.message.includes("poker_seats_table_display_name_unique")
      ) {
        throw new PokerDisplayNameTakenError();
      }
      if (error.code === "23505" && error.message.includes("poker_seats_table_seat_unique")) {
        throw new PokerSeatTakenError();
      }
      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;
    return mapSeat(row);
  }

  async listSeatsForTable(pokerTableId: string): Promise<PokerSeatRecord[]> {
    const { data, error } = await this.client
      .from("poker_seats")
      .select("*")
      .eq("poker_table_id", pokerTableId)
      .order("seat_number");
    if (error) throw error;
    return (data ?? []).map(mapSeat);
  }

  async leaveSeat(input: { pokerTableId: string; participantToken: string }): Promise<{ seatNumber: number }> {
    const { data, error } = await this.client.rpc("leave_poker_table_atomically", {
      p_poker_table_id: input.pokerTableId,
      p_participant_token: input.participantToken,
    });
    if (error) {
      const translated = translateNamedError(error);
      if (translated) throw translated;
      throw error;
    }
    const row = Array.isArray(data) ? data[0] : data;
    return { seatNumber: row.seat_number as number };
  }

  async recordStandings(input: {
    pokerTableId: string;
    standings: Array<{ seatNumber: number; finishPlace: number; bustedHandOrdinal: number | null }>;
  }): Promise<void> {
    // One statement per seat, and only where no place is recorded yet: the first write wins (migration 20261222200000).
    for (const standing of input.standings) {
      const { error } = await this.client
        .from("poker_seats")
        .update({ finish_place: standing.finishPlace, busted_hand_ordinal: standing.bustedHandOrdinal })
        .eq("poker_table_id", input.pokerTableId)
        .eq("seat_number", standing.seatNumber)
        .is("finish_place", null);
      if (error) throw error;
    }
  }

  async listMemberHistory(gamingMemberId: string, limit: number): Promise<PokerMemberHistoryRow[]> {
    const { data: seats, error: seatsError } = await this.client
      .from("poker_seats")
      .select("poker_table_id, joined_at, stack, finish_place")
      .eq("gaming_member_id", gamingMemberId)
      .order("joined_at", { ascending: false })
      .limit(limit);
    // A database without the column (20261222200000) has no seat tied to a member: there is no history to list.
    if (seatsError && seatsError.code === "42703") return [];
    if (seatsError) throw seatsError;
    if (!seats || seats.length === 0) return [];

    const tableIds = seats.map((row: any) => row.poker_table_id as string);
    const { data: tables, error: tablesError } = await this.client
      .from("poker_tables")
      .select("poker_table_id, room_code, max_seats, closed_at, starting_stack, small_blind, big_blind")
      .in("poker_table_id", tableIds);
    if (tablesError) throw tablesError;
    // Only the table id of every seat is read, to count how many players sat; nobody's name, token or place leaves here.
    const { data: allSeats, error: countError } = await this.client.from("poker_seats").select("poker_table_id").in("poker_table_id", tableIds);
    if (countError) throw countError;

    const tableById = new Map((tables ?? []).map((row: any) => [row.poker_table_id as string, row]));
    const players = new Map<string, number>();
    for (const row of allSeats ?? []) players.set((row as any).poker_table_id, (players.get((row as any).poker_table_id) ?? 0) + 1);

    return seats.flatMap((row: any) => {
      const table: any = tableById.get(row.poker_table_id);
      if (!table) return [];
      return [
        {
          roomCode: table.room_code,
          joinedAt: row.joined_at,
          closedAt: table.closed_at,
          maxSeats: table.max_seats,
          startingStack: table.starting_stack,
          smallBlind: table.small_blind,
          bigBlind: table.big_blind,
          playersAtTable: players.get(row.poker_table_id) ?? 1,
          stack: row.stack,
          finishPlace: typeof row.finish_place === "number" ? row.finish_place : null,
        },
      ];
    });
  }

  async recordMissedTurn(input: { pokerTableId: string; seatNumber: number; previous: number }): Promise<boolean> {
    // Compare and set in one statement: the row changes only if its count is still the one the caller saw.
    const { data, error } = await this.client
      .from("poker_seats")
      .update({ missed_turns: input.previous + 1 })
      .eq("poker_table_id", input.pokerTableId)
      .eq("seat_number", input.seatNumber)
      .eq("missed_turns", input.previous)
      .select("seat_number");
    if (error) throw error;
    return (data ?? []).length > 0;
  }

  async markTournamentStarted(pokerTableId: string, startedAt: string): Promise<void> {
    // Only while it is still null: the first request to get here sets the time, any other leaves it as it is.
    const { error } = await this.client
      .from("poker_tables")
      .update({ tournament_started_at: startedAt })
      .eq("poker_table_id", pokerTableId)
      .not("tournament", "is", null)
      .is("tournament_started_at", null);
    if (error) throw error;
  }

  async raiseBlinds(input: { pokerTableId: string; smallBlind: number; bigBlind: number }): Promise<boolean> {
    // Compare and set in one statement: the row changes only if its big blind is still lower than the new one.
    const { data, error } = await this.client
      .from("poker_tables")
      .update({ small_blind: input.smallBlind, big_blind: input.bigBlind })
      .eq("poker_table_id", input.pokerTableId)
      .lt("big_blind", input.bigBlind)
      .select("poker_table_id");
    if (error) throw error;
    return (data ?? []).length > 0;
  }

  async clearMissedTurns(input: { pokerTableId: string; seatNumber: number }): Promise<boolean> {
    const { data, error } = await this.client
      .from("poker_seats")
      .update({ missed_turns: 0 })
      .eq("poker_table_id", input.pokerTableId)
      .eq("seat_number", input.seatNumber)
      .gt("missed_turns", 0)
      .select("seat_number");
    if (error) throw error;
    return (data ?? []).length > 0;
  }

  async dealHand(input: {
    pokerTableId: string;
    dealerSeatNumber: number;
    dealtSeatNumbers: number[];
    deckOrder: string[];
  }): Promise<{ hand: PokerHandRecord; alreadyDealt: boolean }> {
    const { data, error } = await this.client.rpc("deal_poker_hand_atomically", {
      p_poker_hand_id: randomUUID(),
      p_poker_table_id: input.pokerTableId,
      p_dealer_seat_number: input.dealerSeatNumber,
      p_dealt_seat_numbers: input.dealtSeatNumbers,
      p_deck_order: input.deckOrder,
    });

    if (error) {
      const translated = translateNamedError(error);
      if (translated) throw translated;
      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;
    const alreadyDealt = row.already_dealt as boolean;

    // The RPC's own return shape deliberately omits deck_order (it was
    // never selected as an output column in 0071) — already_dealt:true
    // still needs the full Hand (including deck_order) for
    // getTableState.ts to compute hole cards, so it is fetched
    // explicitly here rather than trusted from the RPC response.
    const hand = await this.getCurrentHandForTable(input.pokerTableId);
    if (!hand) {
      throw new Error("deal_poker_hand_atomically reported success but no Hand row was found.");
    }

    return { hand, alreadyDealt };
  }

  async getCurrentHandForTable(pokerTableId: string): Promise<PokerHandRecord | null> {
    return this.getMostRecentHandForTable(pokerTableId);
  }

  async getMostRecentHandForTable(pokerTableId: string): Promise<PokerHandRecord | null> {
    const { data, error } = await this.client
      .from("poker_hands")
      .select("*")
      .eq("poker_table_id", pokerTableId)
      .order("hand_ordinal", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? mapHand(data) : null;
  }

  async getHandById(pokerHandId: string): Promise<PokerHandRecord | null> {
    const { data, error } = await this.client
      .from("poker_hands")
      .select("*")
      .eq("poker_hand_id", pokerHandId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapHand(data) : null;
  }

  async startHand(input: {
    pokerHandId?: string;
    pokerTableId: string;
    dealerSeatNumber: number;
    dealtSeatNumbers: number[];
    smallBlindSeatNumber: number;
    bigBlindSeatNumber: number;
    preFlopFirstActorSeatNumber: number;
    deckOrder: string[];
  }): Promise<{ hand: PokerHandRecord; alreadyStarted: boolean }> {
    const pokerHandId = input.pokerHandId ?? randomUUID();
    const { data, error } = await this.client.rpc("start_poker_hand_atomically", {
      p_poker_hand_id: pokerHandId,
      p_poker_table_id: input.pokerTableId,
      p_dealer_seat_number: input.dealerSeatNumber,
      p_dealt_seat_numbers: input.dealtSeatNumbers,
      p_small_blind_seat_number: input.smallBlindSeatNumber,
      p_big_blind_seat_number: input.bigBlindSeatNumber,
      p_pre_flop_first_actor_seat_number: input.preFlopFirstActorSeatNumber,
      p_deck_order: input.deckOrder,
    });

    if (error) {
      const translated = translateNamedError(error);
      if (translated) throw translated;
      // A late request for a hand that another one dealt and that has since ended: the insert hits the primary key
      // and the whole call rolls back.
      if (error.code === "23505" && error.message.includes("poker_hands_pkey")) {
        const existing = await this.getHandById(pokerHandId);
        if (existing) return { hand: existing, alreadyStarted: true };
      }
      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;
    const alreadyStarted = row.already_started as boolean;

    const hand = await this.getHandById(row.poker_hand_id);
    if (!hand) {
      throw new Error("start_poker_hand_atomically reported success but no Hand row was found.");
    }
    return { hand, alreadyStarted };
  }

  async getHandPlayers(pokerHandId: string): Promise<PokerHandPlayerRecord[]> {
    const { data, error } = await this.client
      .from("poker_hand_players")
      .select("*")
      .eq("poker_hand_id", pokerHandId)
      .order("seat_number");
    if (error) throw error;
    return (data ?? []).map(mapHandPlayer);
  }

  async getHandPlayer(pokerHandId: string, seatNumber: number): Promise<PokerHandPlayerRecord | null> {
    const { data, error } = await this.client
      .from("poker_hand_players")
      .select("*")
      .eq("poker_hand_id", pokerHandId)
      .eq("seat_number", seatNumber)
      .maybeSingle();
    if (error) throw error;
    return data ? mapHandPlayer(data) : null;
  }

  async applyPlayerAction(input: {
    pokerHandId: string;
    seatNumber: number;
    actionType: PokerActionType;
    amount: number | null;
    idempotencyKey: string;
  }) {
    const { data, error } = await this.client.rpc("apply_player_action_atomically", {
      p_poker_hand_id: input.pokerHandId,
      p_seat_number: input.seatNumber,
      p_action_type: input.actionType,
      p_amount: input.amount,
      p_idempotency_key: input.idempotencyKey,
    });

    if (error) {
      const translated = translateNamedError(error);
      if (translated) throw translated;
      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;
    return {
      pokerHandId: row.poker_hand_id,
      street: row.street,
      currentActorSeatNumber: row.current_actor_seat_number,
      currentBet: row.current_bet,
      handOver: row.hand_over,
      showdownReached: row.showdown_reached,
      earlyWinWinnerSeatNumber: row.early_win_winner_seat_number,
      alreadyApplied: row.already_applied,
    };
  }

  async listActionsForHand(pokerHandId: string): Promise<PokerHandActionRecord[]> {
    const { data, error } = await this.client
      .from("poker_hand_actions")
      .select("*")
      .eq("poker_hand_id", pokerHandId)
      .order("action_ordinal");
    if (error) throw error;
    return (data ?? []).map(mapHandAction);
  }

  async settleShowdown(input: {
    pokerHandId: string;
    board: string[];
    pots: PokerHandResultRecord["pots"];
    showdownHands: PokerHandResultRecord["showdownHands"];
  }): Promise<{ alreadySettled: boolean }> {
    const { data, error } = await this.client.rpc("settle_showdown_atomically", {
      p_poker_hand_id: input.pokerHandId,
      p_board: input.board,
      p_pots: input.pots,
      p_showdown_hands: input.showdownHands,
    });

    if (error) {
      const translated = translateNamedError(error);
      if (translated) throw translated;
      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;
    return { alreadySettled: row.already_settled as boolean };
  }

  async getHandResult(pokerHandId: string): Promise<PokerHandResultRecord | null> {
    const { data, error } = await this.client
      .from("poker_hand_results")
      .select("*")
      .eq("poker_hand_id", pokerHandId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapHandResult(data) : null;
  }

  async closeTable(pokerTableId: string): Promise<{ closedAt: string; alreadyClosed: boolean }> {
    const { data, error } = await this.client.rpc("close_poker_table_atomically", {
      p_poker_table_id: pokerTableId,
    });

    if (error) {
      const translated = translateNamedError(error);
      if (translated) throw translated;
      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;
    return { closedAt: row.closed_at, alreadyClosed: row.already_closed as boolean };
  }
}
