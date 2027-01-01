import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import { playerNameKey } from "../../duel/rules";
import { RoomCodeRegistryCollisionError } from "../../rooms/types";
import { LINEA_RULES } from "../rules";
import {
  LineaError,
  type LineaErrorCode,
  type LineaGame,
  type LineaPreview,
  type LineaRoomData,
  type LineaSide,
  type LineaSnapshot,
} from "../types";
import type { LineaRepository, LineaSeat } from "./lineaRepository";

interface PostgrestLikeError {
  code?: string;
  message?: string;
}

// Every named failure the migration's functions can raise, matched by equality.
const NAMED_ERRORS: Record<string, LineaErrorCode> = {
  LINEA_ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  LINEA_ROOM_CLOSED: "ROOM_CLOSED",
  LINEA_ROOM_FULL: "ROOM_FULL",
  LINEA_NAME_TAKEN: "NAME_TAKEN",
  LINEA_PLAYER_NOT_FOUND: "PLAYER_NOT_FOUND",
  LINEA_NOT_READY: "NOT_READY",
  LINEA_STALE_MATCH: "STALE_MATCH",
  LINEA_MATCH_IN_PROGRESS: "MATCH_IN_PROGRESS",
  LINEA_NOT_PLAYING: "NOT_PLAYING",
  LINEA_NOT_YOUR_TURN: "NOT_YOUR_TURN",
  LINEA_INVALID_CELL: "INVALID_CELL",
  LINEA_CELL_TAKEN: "CELL_TAKEN",
};

export function translateLineaError(error: PostgrestLikeError): Error | null {
  const message = error.message ?? "";
  if (error.code === "P0001") {
    const code = NAMED_ERRORS[message];
    return code ? new LineaError(code) : null;
  }
  if (error.code === "23505") {
    if (message.includes("rooms_room_code_unique") || message.includes("linea_rooms_room_code_unique")) {
      return new RoomCodeRegistryCollisionError();
    }
    // Backstops under the room lock.
    if (message.includes("linea_room_players_name_unique")) return new LineaError("NAME_TAKEN");
    if (message.includes("linea_room_players_pkey")) return new LineaError("ROOM_FULL");
    if (message.includes("linea_room_moves_cell_unique")) return new LineaError("CELL_TAKEN");
  }
  return null;
}

export class SupabaseLineaRepository implements LineaRepository {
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
    if (error) throw translateLineaError(error) ?? error;
    return data;
  }

  async createRoom(input: { roomId: string; roomCode: string; game: LineaGame; displayName: string; tokenHash: string }): Promise<void> {
    await this.call("create_linea_room_atomically", {
      p_linea_room_id: input.roomId,
      p_room_code: input.roomCode,
      p_game: input.game,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
    });
  }

  async previewRoom(roomCode: string): Promise<LineaPreview> {
    const data = (await this.call("preview_linea_room", { p_room_code: roomCode })) as LineaPreview;
    return { game: data.game, challenger: data.challenger, open: data.open };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }> {
    const roomId = (await this.call("join_linea_room_atomically", {
      p_room_code: input.roomCode,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
    })) as string;
    return { roomId };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<LineaSeat | null> {
    const { data, error } = await this.client
      .from("linea_room_players")
      .select("linea_room_id, side")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (error) throw error;
    return data ? { roomId: data.linea_room_id as string, side: data.side as LineaSide } : null;
  }

  async findSeatByName(roomCode: string, nameKey: string): Promise<LineaSeat | null> {
    const room = await this.client
      .from("linea_rooms")
      .select("linea_room_id, status, last_activity_at")
      .eq("room_code", roomCode)
      .maybeSingle();
    if (room.error) throw room.error;
    // The rule of linea_lock_live_room: a room that is closed, or unused for a day, holds no seats.
    if (!room.data || room.data.status === "CLOSED") return null;
    if (Date.parse(room.data.last_activity_at as string) < Date.now() - LINEA_RULES.idleMs) return null;
    const { data, error } = await this.client
      .from("linea_room_players")
      .select("linea_room_id, side")
      .eq("linea_room_id", room.data.linea_room_id as string)
      .eq("display_name_key", nameKey)
      .maybeSingle();
    if (error) throw error;
    return data ? { roomId: data.linea_room_id as string, side: data.side as LineaSide } : null;
  }

  async replaceSeatToken(seat: LineaSeat, nameKey: string, tokenHash: string): Promise<boolean> {
    const { data, error } = await this.client
      .from("linea_room_players")
      .update({ token_hash: tokenHash })
      .eq("linea_room_id", seat.roomId)
      .eq("side", seat.side)
      .eq("display_name_key", nameKey)
      .select("side");
    if (error) throw error;
    return (data?.length ?? 0) > 0;
  }

  async readRoom(roomId: string): Promise<LineaSnapshot> {
    const data = (await this.call("read_linea_room_atomically", { p_linea_room_id: roomId })) as {
      now: number;
      room: LineaRoomData;
    };
    return { now: data.now, room: data.room };
  }

  async play(roomId: string, side: LineaSide, matchNumber: number, row: number, col: number): Promise<void> {
    await this.call("play_linea_move_atomically", {
      p_linea_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
      p_row: row,
      p_col: col,
    });
  }

  async requestRematch(roomId: string, side: LineaSide, matchNumber: number): Promise<void> {
    await this.call("request_linea_rematch_atomically", {
      p_linea_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
    });
  }

  async purgeIdleRooms(): Promise<number> {
    return (await this.call("purge_idle_linea_rooms", {})) as number;
  }
}
