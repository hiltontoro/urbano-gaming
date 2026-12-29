import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { NextGame, NextGameOffer, NextGameStatus, VsSide } from "../types";
import type { NextGameRepository } from "./nextGameRepository";

const TABLE = "vs_next_games";
const DAY_MS = 24 * 60 * 60 * 1000;

export class SupabaseNextGameRepository implements NextGameRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceKey: string) {
    // Next.js 14 keeps fetch results in its Data Cache unless told otherwise, and a cached proposal would be a wrong one.
    this.client = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit),
      },
    });
  }

  async put(offer: Omit<NextGameOffer, "status" | "createdAt">): Promise<void> {
    const { error } = await this.client.from(TABLE).upsert(
      {
        from_code: offer.fromCode,
        from_match_number: offer.fromMatchNumber,
        from_side: offer.fromSide,
        to_game: offer.toGame,
        to_code: offer.toCode,
        status: "PENDING",
        created_at: new Date().toISOString(),
        answered_at: null,
      },
      { onConflict: "from_code" }
    );
    if (error) throw error;
    // Yesterday's proposals serve nobody. Failing to sweep them does not undo the one just made.
    await this.client.from(TABLE).delete().lt("created_at", new Date(Date.now() - DAY_MS).toISOString());
  }

  async find(fromCode: string): Promise<NextGameOffer | null> {
    const { data, error } = await this.client
      .from(TABLE)
      .select("from_code, from_match_number, from_side, to_game, to_code, status, created_at")
      .eq("from_code", fromCode)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return {
      fromCode: data.from_code as string,
      fromMatchNumber: data.from_match_number as number,
      fromSide: data.from_side as VsSide,
      toGame: data.to_game as NextGame,
      toCode: data.to_code as string,
      status: data.status as NextGameStatus,
      createdAt: Date.parse(data.created_at as string),
    };
  }

  async answer(input: { fromCode: string; answerer: VsSide; toCode: string; accept: boolean }): Promise<boolean> {
    const { data, error } = await this.client
      .from(TABLE)
      .update({ status: input.accept ? "ACCEPTED" : "DECLINED", answered_at: new Date().toISOString() })
      .eq("from_code", input.fromCode)
      .eq("to_code", input.toCode)
      .eq("status", "PENDING")
      .neq("from_side", input.answerer)
      .select("from_code");
    if (error) throw error;
    return (data ?? []).length === 1;
  }
}
