import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import { RoomCodeRegistryCollisionError } from "../../rooms/types";
import { playerNameKey } from "../rules";
import {
  DuelError,
  type DuelErrorCode,
  type DuelPreview,
  type DuelRoomData,
  type DuelSide,
  type DuelSnapshot,
} from "../types";
import type { DuelRepository, DuelSeat } from "./duelRepository";

interface PostgrestLikeError {
  code?: string;
  message?: string;
}

// Every named failure the migration's functions can raise. The message of a
// `raise exception 'X'` is exactly X, so matching is by equality, never by
// substring.
const NAMED_ERRORS: Record<string, DuelErrorCode> = {
  DUEL_ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  DUEL_ROOM_CLOSED: "ROOM_CLOSED",
  DUEL_ROOM_FULL: "ROOM_FULL",
  DUEL_NAME_TAKEN: "NAME_TAKEN",
  DUEL_PLAYER_NOT_FOUND: "PLAYER_NOT_FOUND",
  DUEL_NOT_READY: "NOT_READY",
  DUEL_CATEGORY_UNAVAILABLE: "CATEGORY_UNAVAILABLE",
  DUEL_INVALID_QUESTION_COUNT: "INVALID_QUESTION_COUNT",
  DUEL_MATCH_IN_PROGRESS: "MATCH_IN_PROGRESS",
  DUEL_STALE_MATCH: "STALE_MATCH",
  DUEL_CATEGORY_CHANGED: "CATEGORY_CHANGED",
  DUEL_ROUND_NOT_FOUND: "ROUND_NOT_FOUND",
  DUEL_ROUND_NOT_OPEN: "ROUND_NOT_OPEN",
  DUEL_ROUND_CLOSED: "ROUND_CLOSED",
  DUEL_ALREADY_ANSWERED: "ALREADY_ANSWERED",
  DUEL_INVALID_ANSWER: "INVALID_ANSWER",
  DUEL_NOT_REPORTABLE: "NOT_REPORTABLE",
};

export function translateDuelError(error: PostgrestLikeError): Error | null {
  const message = error.message ?? "";
  // A written answer too large for the integer column: the service refuses it first, this is the backstop.
  if (error.code === "22003") return new DuelError("INVALID_ANSWER");
  if (error.code === "P0001") {
    const code = NAMED_ERRORS[message];
    return code ? new DuelError(code) : null;
  }
  if (error.code === "23505") {
    if (message.includes("rooms_room_code_unique") || message.includes("duel_rooms_room_code_unique")) {
      return new RoomCodeRegistryCollisionError();
    }
    // Backstops under the room lock.
    if (message.includes("duel_room_players_name_unique")) return new DuelError("NAME_TAKEN");
    if (message.includes("duel_room_players_pkey")) return new DuelError("ROOM_FULL");
    if (message.includes("duel_room_answers_pkey")) return new DuelError("ALREADY_ANSWERED");
  }
  return null;
}

export class SupabaseDuelRepository implements DuelRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceKey: string) {
    // Next.js 14 keeps fetch results in its Data Cache unless told otherwise,
    // and a cached read of a running game would be a wrong game.
    this.client = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit),
      },
    });
  }

  private async call(fn: string, args: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await this.client.rpc(fn, args);
    if (error) throw translateDuelError(error) ?? error;
    return data;
  }

  async activeQuestionCounts(): Promise<Map<string, number>> {
    const rows = (await this.call("count_duel_questions_by_category", {})) as Array<{
      category: string;
      active_questions: number;
    }>;
    return new Map(rows.map((row) => [row.category, row.active_questions]));
  }

  async createRoom(input: {
    roomId: string;
    roomCode: string;
    category: string;
    questionCount: number;
    displayName: string;
    tokenHash: string;
  }): Promise<void> {
    await this.call("create_duel_room_atomically", {
      p_duel_room_id: input.roomId,
      p_room_code: input.roomCode,
      p_category: input.category,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
      p_question_count: input.questionCount,
    });
  }

  async previewRoom(roomCode: string): Promise<DuelPreview> {
    const data = (await this.call("preview_duel_room", { p_room_code: roomCode })) as DuelPreview;
    return {
      challenger: data.challenger,
      category: data.category,
      questionCount: data.questionCount,
      open: data.open,
    };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }> {
    const roomId = (await this.call("join_duel_room_atomically", {
      p_room_code: input.roomCode,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
    })) as string;
    return { roomId };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<DuelSeat | null> {
    const { data, error } = await this.client
      .from("duel_room_players")
      .select("duel_room_id, side")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (error) throw error;
    return data ? { roomId: data.duel_room_id as string, side: data.side as DuelSide } : null;
  }

  async readRoom(roomId: string): Promise<DuelSnapshot> {
    const data = (await this.call("read_duel_room_atomically", { p_duel_room_id: roomId })) as {
      now: number;
      room: DuelRoomData;
    };
    return { now: data.now, room: data.room };
  }

  async confirm(roomId: string, side: DuelSide): Promise<void> {
    await this.call("confirm_duel_player_atomically", { p_duel_room_id: roomId, p_side: side });
  }

  async submitAnswer(roomId: string, side: DuelSide, roundId: string, answer: number): Promise<void> {
    await this.call("submit_duel_room_answer_atomically", {
      p_duel_room_id: roomId,
      p_side: side,
      p_round_id: roundId,
      p_answer: answer,
    });
  }

  async requestRematch(roomId: string, side: DuelSide, matchNumber: number, category: string | null): Promise<void> {
    await this.call("request_duel_rematch_atomically", {
      p_duel_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
      p_category: category,
    });
  }

  async reportQuestion(roomId: string, side: DuelSide, roundId: string): Promise<void> {
    await this.call("report_duel_question_atomically", {
      p_duel_room_id: roomId,
      p_side: side,
      p_round_id: roundId,
    });
  }

  async purgeIdleRooms(): Promise<number> {
    return (await this.call("purge_idle_duel_rooms", {})) as number;
  }
}
