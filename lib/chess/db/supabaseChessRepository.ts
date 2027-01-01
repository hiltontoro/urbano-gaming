import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import { playerNameKey } from "../../duel/rules";
import { RoomCodeRegistryCollisionError } from "../../rooms/types";
import { CHESS_RULES } from "../rules";
import {
  ChessError,
  type ChessDrawAction,
  type ChessErrorCode,
  type ChessPreview,
  type ChessRoomData,
  type ChessSide,
  type ChessSnapshot,
  type ComputedMove,
} from "../types";
import type { ChessRepository, ChessSeat } from "./chessRepository";

interface PostgrestLikeError {
  code?: string;
  message?: string;
}

// Every named failure the migration's functions can raise, matched by equality.
const NAMED_ERRORS: Record<string, ChessErrorCode> = {
  CHESS_ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  CHESS_ROOM_CLOSED: "ROOM_CLOSED",
  CHESS_ROOM_FULL: "ROOM_FULL",
  CHESS_NAME_TAKEN: "NAME_TAKEN",
  CHESS_PLAYER_NOT_FOUND: "PLAYER_NOT_FOUND",
  CHESS_NOT_READY: "NOT_READY",
  CHESS_STALE_MATCH: "STALE_MATCH",
  CHESS_STALE_POSITION: "STALE_POSITION",
  CHESS_MATCH_IN_PROGRESS: "MATCH_IN_PROGRESS",
  CHESS_NOT_PLAYING: "NOT_PLAYING",
  CHESS_NOT_YOUR_TURN: "NOT_YOUR_TURN",
  CHESS_NO_DRAW_OFFER: "NO_DRAW_OFFER",
  CHESS_INVALID_DRAW_ACTION: "INVALID_DRAW_ACTION",
};

export function translateChessError(error: PostgrestLikeError): Error | null {
  const message = error.message ?? "";
  if (error.code === "P0001") {
    const code = NAMED_ERRORS[message];
    return code ? new ChessError(code) : null;
  }
  if (error.code === "23505") {
    if (message.includes("rooms_room_code_unique") || message.includes("chess_rooms_room_code_unique")) {
      return new RoomCodeRegistryCollisionError();
    }
    // Backstops under the room lock.
    if (message.includes("chess_room_players_name_unique")) return new ChessError("NAME_TAKEN");
    if (message.includes("chess_room_players_pkey")) return new ChessError("ROOM_FULL");
  }
  return null;
}

export class SupabaseChessRepository implements ChessRepository {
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
    if (error) throw translateChessError(error) ?? error;
    return data;
  }

  async createRoom(input: { roomId: string; roomCode: string; minutes: number; displayName: string; tokenHash: string }): Promise<void> {
    await this.call("create_chess_room_atomically", {
      p_chess_room_id: input.roomId,
      p_room_code: input.roomCode,
      p_minutes: input.minutes,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
    });
  }

  async previewRoom(roomCode: string): Promise<ChessPreview> {
    const data = (await this.call("preview_chess_room", { p_room_code: roomCode })) as ChessPreview;
    return { challenger: data.challenger, open: data.open, minutes: data.minutes };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }> {
    const roomId = (await this.call("join_chess_room_atomically", {
      p_room_code: input.roomCode,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
    })) as string;
    return { roomId };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<ChessSeat | null> {
    const { data, error } = await this.client
      .from("chess_room_players")
      .select("chess_room_id, side")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (error) throw error;
    return data ? { roomId: data.chess_room_id as string, side: data.side as ChessSide } : null;
  }

  async findSeatByName(roomCode: string, nameKey: string): Promise<ChessSeat | null> {
    const room = await this.client
      .from("chess_rooms")
      .select("chess_room_id, status, last_activity_at")
      .eq("room_code", roomCode)
      .maybeSingle();
    if (room.error) throw room.error;
    // The rule of chess_lock_live_room: a room that is closed, or unused for a day, holds no seats.
    if (!room.data || room.data.status === "CLOSED") return null;
    if (Date.parse(room.data.last_activity_at as string) < Date.now() - CHESS_RULES.idleMs) return null;
    const { data, error } = await this.client
      .from("chess_room_players")
      .select("chess_room_id, side")
      .eq("chess_room_id", room.data.chess_room_id as string)
      .eq("display_name_key", nameKey)
      .maybeSingle();
    if (error) throw error;
    return data ? { roomId: data.chess_room_id as string, side: data.side as ChessSide } : null;
  }

  async replaceSeatToken(seat: ChessSeat, nameKey: string, tokenHash: string): Promise<boolean> {
    const { data, error } = await this.client
      .from("chess_room_players")
      .update({ token_hash: tokenHash })
      .eq("chess_room_id", seat.roomId)
      .eq("side", seat.side)
      .eq("display_name_key", nameKey)
      .select("side");
    if (error) throw error;
    return (data?.length ?? 0) > 0;
  }

  async readRoom(roomId: string): Promise<ChessSnapshot> {
    const data = (await this.call("read_chess_room_atomically", { p_chess_room_id: roomId })) as {
      now: number;
      room: ChessRoomData;
    };
    return { now: data.now, room: data.room };
  }

  async play(roomId: string, side: ChessSide, matchNumber: number, ply: number, move: ComputedMove): Promise<void> {
    await this.call("play_chess_move_atomically", {
      p_chess_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
      p_ply: ply,
      p_uci: move.uci,
      p_fen: move.fen,
      p_key: move.key,
      p_irreversible: move.irreversible,
      p_winner: move.winner,
      p_end_reason: move.endReason,
      p_home_can_mate: move.canMate.HOME,
      p_away_can_mate: move.canMate.AWAY,
    });
  }

  async resign(roomId: string, side: ChessSide, matchNumber: number): Promise<void> {
    await this.call("resign_chess_match_atomically", {
      p_chess_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
    });
  }

  async answerDraw(roomId: string, side: ChessSide, matchNumber: number, action: ChessDrawAction): Promise<void> {
    await this.call("answer_chess_draw_atomically", {
      p_chess_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
      p_action: action,
    });
  }

  async requestRematch(roomId: string, side: ChessSide, matchNumber: number): Promise<void> {
    await this.call("request_chess_rematch_atomically", {
      p_chess_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
    });
  }

  async purgeIdleRooms(): Promise<number> {
    return (await this.call("purge_idle_chess_rooms", {})) as number;
  }
}
