import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { DailyPlay } from "../types";
import type { PalabraRepository } from "./repository";

type PlayRow = { day: string; guesses: string[]; solved: boolean };
const toPlay = (row: PlayRow): DailyPlay => ({ day: row.day, guesses: row.guesses, solved: row.solved });

export class SupabasePalabraRepository implements PalabraRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceRoleKey: string) {
    // no-store: Next 14 would otherwise cache this client's reads and answer a player with a stale game.
    this.client = createClient(supabaseUrl, supabaseServiceRoleKey, {
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit) },
    });
  }

  async wordFor(day: string) {
    const { data, error } = await this.client.from("daily_words").select("word").eq("day", day).maybeSingle();
    if (error) throw error;
    return (data as { word: string } | null)?.word ?? null;
  }

  async usedWords() {
    // One row per day ever played: the newest thousand are more than the pool holds.
    const { data, error } = await this.client.from("daily_words").select("word").order("day", { ascending: false }).limit(1000);
    if (error) throw error;
    return (data ?? []).map((row: { word: string }) => row.word);
  }

  async keepWord(day: string, word: string) {
    const { error } = await this.client.from("daily_words").upsert({ day, word }, { onConflict: "day", ignoreDuplicates: true });
    if (error) throw error;
    const kept = await this.wordFor(day);
    if (!kept) throw new Error("daily word was not kept");
    return kept;
  }

  async play(gamingMemberId: string, day: string) {
    const { data, error } = await this.client
      .from("daily_word_plays")
      .select("day, guesses, solved")
      .eq("gaming_member_id", gamingMemberId)
      .eq("day", day)
      .maybeSingle();
    if (error) throw error;
    return data ? toPlay(data as PlayRow) : null;
  }

  async addGuess(gamingMemberId: string, day: string, guess: string, solved: boolean) {
    const { data, error } = await this.client.rpc("add_daily_word_guess", {
      p_gaming_member_id: gamingMemberId,
      p_day: day,
      p_guess: guess,
      p_solved: solved,
    });
    if (error) throw error;
    const row = (data as PlayRow[] | null)?.[0];
    return row ? toPlay(row) : null;
  }

  async plays(gamingMemberId: string) {
    const { data, error } = await this.client
      .from("daily_word_plays")
      .select("day, guesses, solved")
      .eq("gaming_member_id", gamingMemberId)
      .order("day", { ascending: false })
      .limit(1000);
    if (error) throw error;
    return (data ?? []).map((row) => toPlay(row as PlayRow));
  }
}
