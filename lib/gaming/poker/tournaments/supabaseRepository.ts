import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { PokerTournamentRepository } from "./repository";
import {
  PokerTournamentCodeCollisionError,
  PokerTournamentFullError,
  PokerTournamentNotFoundError,
  PokerTournamentRegistrationClosedError,
  type PokerTournamentRecord,
  type PokerTournamentTableRecord,
} from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
function toRecord(row: any): PokerTournamentRecord {
  return {
    tournamentId: row.tournament_id,
    code: row.code,
    hostAuthUserId: row.host_auth_user_id,
    name: row.name,
    playerLimit: row.player_limit,
    startingStack: row.starting_stack,
    roundMinutes: row.round_minutes,
    finalLevelMinutes: row.final_level_minutes,
    status: row.status,
    seatingClaimedAt: row.seating_claimed_at === null ? null : new Date(row.seating_claimed_at).toISOString(),
    currentRound: row.current_round,
    winnerName: row.winner_name,
    createdAt: row.created_at,
  };
}

function known(message: string): Error | null {
  if (message.includes("POKER_TOURNAMENT_NOT_FOUND")) return new PokerTournamentNotFoundError();
  if (message.includes("POKER_TOURNAMENT_FULL")) return new PokerTournamentFullError();
  if (message.includes("POKER_TOURNAMENT_CLOSED")) return new PokerTournamentRegistrationClosedError();
  return null;
}

/** Server only (service role). The tables are in 20261231120000_poker_multitable_tournaments.sql. */
export class SupabasePokerTournamentRepository implements PokerTournamentRepository {
  private client: SupabaseClient;
  constructor(url: string, serviceKey: string) {
    this.client = createClient(url, serviceKey, { auth: { persistSession: false } });
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<any> {
    const { data, error } = await this.client.rpc(name, args);
    if (error) throw known(error.message) ?? new Error(`${name} failed: ${error.message}`);
    return data;
  }

  async create(record: PokerTournamentRecord) {
    const { error } = await this.client.from("poker_tournaments").insert({
      tournament_id: record.tournamentId,
      code: record.code,
      host_auth_user_id: record.hostAuthUserId,
      name: record.name,
      player_limit: record.playerLimit,
      starting_stack: record.startingStack,
      round_minutes: record.roundMinutes,
      final_level_minutes: record.finalLevelMinutes,
    });
    if (error?.code === "23505") throw new PokerTournamentCodeCollisionError();
    if (error) throw new Error(`create poker tournament failed: ${error.message}`);
  }

  async getByCode(code: string) {
    const { data, error } = await this.client.from("poker_tournaments").select("*").eq("code", code).maybeSingle();
    if (error) throw new Error(`read poker tournament failed: ${error.message}`);
    return data ? toRecord(data) : null;
  }

  async listByHost(hostAuthUserId: string) {
    const { data, error } = await this.client
      .from("poker_tournaments")
      .select("*")
      .eq("host_auth_user_id", hostAuthUserId)
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) throw new Error(`list poker tournaments failed: ${error.message}`);
    return (data ?? []).map(toRecord);
  }

  async listEntries(tournamentId: string) {
    const { data, error } = await this.client
      .from("poker_tournament_entries")
      .select("gaming_member_id, display_name, registered_at, table_number, eliminated_round")
      .eq("tournament_id", tournamentId)
      .order("registered_at", { ascending: true });
    if (error) throw new Error(`list poker tournament entries failed: ${error.message}`);
    return (data ?? []).map((row: any) => ({
      gamingMemberId: row.gaming_member_id,
      displayName: row.display_name,
      registeredAt: row.registered_at,
      tableNumber: row.table_number,
      eliminatedRound: row.eliminated_round,
    }));
  }

  async listTables(tournamentId: string): Promise<PokerTournamentTableRecord[]> {
    const { data, error } = await this.client
      .from("poker_tournament_tables")
      .select("round, table_number, poker_table_id, advance_count")
      .eq("tournament_id", tournamentId)
      .order("round", { ascending: true })
      .order("table_number", { ascending: true });
    if (error) throw new Error(`list poker tournament tables failed: ${error.message}`);
    return (data ?? []).map((row: any) => ({
      round: row.round,
      tableNumber: row.table_number,
      pokerTableId: row.poker_table_id,
      advanceCount: row.advance_count,
    }));
  }

  async register(input: { tournamentId: string; gamingMemberId: string; displayName: string }) {
    await this.rpc("register_poker_tournament", {
      p_tournament_id: input.tournamentId,
      p_gaming_member_id: input.gamingMemberId,
      p_display_name: input.displayName,
    });
  }

  async unregister(input: { tournamentId: string; gamingMemberId: string }) {
    await this.rpc("unregister_poker_tournament", {
      p_tournament_id: input.tournamentId,
      p_gaming_member_id: input.gamingMemberId,
    });
  }

  async claimSeating(input: { tournamentId: string; round: number; claimedAt: string; staleBefore: string }) {
    const free = input.round === 0 ? "REGISTRATION" : "SEATED";
    const { data, error } = await this.client
      .from("poker_tournaments")
      .update({ status: "SEATING", seating_claimed_at: input.claimedAt })
      .eq("tournament_id", input.tournamentId)
      .eq("current_round", input.round)
      .or(`status.eq.${free},and(status.eq.SEATING,seating_claimed_at.lt."${input.staleBefore}")`)
      .select("tournament_id");
    if (error) throw new Error(`claim poker tournament seating failed: ${error.message}`);
    return (data ?? []).length === 1;
  }

  async releaseSeating(tournamentId: string, claimedAt: string) {
    await this.rpc("release_poker_tournament_seating", { p_tournament_id: tournamentId, p_claimed_at: claimedAt });
  }

  async saveRound(input: Parameters<PokerTournamentRepository["saveRound"]>[0]) {
    const saved = await this.rpc("save_poker_tournament_round", {
      p_tournament_id: input.tournamentId,
      p_claimed_at: input.claimedAt,
      p_tables: input.tables.map((t) => ({
        round: t.round,
        table_number: t.tableNumber,
        poker_table_id: t.pokerTableId,
        advance_count: t.advanceCount,
        member_ids: t.gamingMemberIds,
      })),
      p_eliminated: input.eliminatedMemberIds,
      p_finished: input.finished !== undefined,
      p_winner_name: input.finished?.winnerName ?? null,
    });
    return saved === true;
  }
}
