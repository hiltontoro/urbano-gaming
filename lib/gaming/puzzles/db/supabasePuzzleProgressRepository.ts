import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { PuzzleGame, SolvedLevel } from "../types";
import type { PuzzleProgressRepository } from "./puzzleProgressRepository";

export class SupabasePuzzleProgressRepository implements PuzzleProgressRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceRoleKey: string) {
    // no-store: Next 14 would otherwise cache this client's reads and answer a player with a stale list.
    this.client = createClient(supabaseUrl, supabaseServiceRoleKey, {
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit) },
    });
  }

  async listForMember(gamingMemberId: string): Promise<SolvedLevel[]> {
    const { data, error } = await this.client
      .from("puzzle_level_progress")
      .select("game, level_id, best_moves")
      .eq("gaming_member_id", gamingMemberId);
    if (error) throw error;
    return (data ?? []).map((row: { game: string; level_id: string; best_moves: number }) => ({
      game: row.game as PuzzleGame,
      levelId: row.level_id,
      bestMoves: row.best_moves,
    }));
  }

  async recordSolved(input: SolvedLevel & { gamingMemberId: string }): Promise<void> {
    const { error } = await this.client.rpc("record_puzzle_level_solved", {
      p_gaming_member_id: input.gamingMemberId,
      p_game: input.game,
      p_level_id: input.levelId,
      p_moves: input.bestMoves,
    });
    if (error) throw error;
  }
}
