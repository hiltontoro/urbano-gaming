import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import { playerNameKey } from "../../duel/rules";
import { RoomCodeRegistryCollisionError } from "../../rooms/types";
import { RADAR_RULES } from "../rules";
import {
  RadarError,
  type RadarErrorCode,
  type RadarPreview,
  type RadarRoomData,
  type RadarSide,
  type RadarSnapshot,
} from "../types";
import type { RadarRepository, RadarSeat } from "./radarRepository";

interface PostgrestLikeError {
  code?: string;
  message?: string;
}

// Every named failure the migration's functions can raise, matched by equality.
const NAMED_ERRORS: Record<string, RadarErrorCode> = {
  RADAR_ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  RADAR_ROOM_CLOSED: "ROOM_CLOSED",
  RADAR_ROOM_FULL: "ROOM_FULL",
  RADAR_NAME_TAKEN: "NAME_TAKEN",
  RADAR_PLAYER_NOT_FOUND: "PLAYER_NOT_FOUND",
  RADAR_NOT_READY: "NOT_READY",
  RADAR_INVALID_SETUP: "INVALID_SETUP",
  RADAR_SETUP_ALREADY_COMMITTED: "SETUP_ALREADY_COMMITTED",
  RADAR_STALE_MATCH: "STALE_MATCH",
  RADAR_MATCH_IN_PROGRESS: "MATCH_IN_PROGRESS",
  RADAR_NOT_PLAYING: "NOT_PLAYING",
  RADAR_NOT_YOUR_TURN: "NOT_YOUR_TURN",
  RADAR_INVALID_CELL: "INVALID_CELL",
  RADAR_ALREADY_FIRED: "ALREADY_FIRED",
};

export function translateRadarError(error: PostgrestLikeError): Error | null {
  const message = error.message ?? "";
  if (error.code === "P0001") {
    const code = NAMED_ERRORS[message];
    return code ? new RadarError(code) : null;
  }
  if (error.code === "23505") {
    if (message.includes("rooms_room_code_unique") || message.includes("radar_rooms_room_code_unique")) {
      return new RoomCodeRegistryCollisionError();
    }
    // Backstops under the room lock.
    if (message.includes("radar_room_players_name_unique")) return new RadarError("NAME_TAKEN");
    if (message.includes("radar_room_players_pkey")) return new RadarError("ROOM_FULL");
    if (message.includes("radar_room_shots_cell_unique")) return new RadarError("ALREADY_FIRED");
  }
  return null;
}

export class SupabaseRadarRepository implements RadarRepository {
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
    if (error) throw translateRadarError(error) ?? error;
    return data;
  }

  async createRoom(input: { roomId: string; roomCode: string; displayName: string; tokenHash: string }): Promise<void> {
    await this.call("create_radar_room_atomically", {
      p_radar_room_id: input.roomId,
      p_room_code: input.roomCode,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
    });
  }

  async previewRoom(roomCode: string): Promise<RadarPreview> {
    const data = (await this.call("preview_radar_room", { p_room_code: roomCode })) as RadarPreview;
    return { challenger: data.challenger, open: data.open };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string }): Promise<{ roomId: string }> {
    const roomId = (await this.call("join_radar_room_atomically", {
      p_room_code: input.roomCode,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
    })) as string;
    return { roomId };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<RadarSeat | null> {
    const { data, error } = await this.client
      .from("radar_room_players")
      .select("radar_room_id, side")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (error) throw error;
    return data ? { roomId: data.radar_room_id as string, side: data.side as RadarSide } : null;
  }

  async findSeatByNameKey(roomCode: string, nameKey: string): Promise<RadarSeat | null> {
    const room = await this.client
      .from("radar_rooms")
      .select("radar_room_id, status, last_activity_at")
      .eq("room_code", roomCode)
      .maybeSingle();
    if (room.error) throw room.error;
    // The rule of radar_lock_live_room: a closed room, or one nobody used for a day, has no seat to give back.
    if (!room.data || room.data.status === "CLOSED") return null;
    if (Date.parse(room.data.last_activity_at as string) < Date.now() - RADAR_RULES.idleMs) return null;
    const seat = await this.client
      .from("radar_room_players")
      .select("radar_room_id, side")
      .eq("radar_room_id", room.data.radar_room_id as string)
      .eq("display_name_key", nameKey)
      .maybeSingle();
    if (seat.error) throw seat.error;
    return seat.data ? { roomId: seat.data.radar_room_id as string, side: seat.data.side as RadarSide } : null;
  }

  async replaceSeatToken(seat: RadarSeat, nameKey: string, tokenHash: string): Promise<boolean> {
    const { data, error } = await this.client
      .from("radar_room_players")
      .update({ token_hash: tokenHash })
      .eq("radar_room_id", seat.roomId)
      .eq("side", seat.side)
      .eq("display_name_key", nameKey)
      .select("side");
    if (error) throw error;
    return (data?.length ?? 0) === 1;
  }

  async readRoom(roomId: string): Promise<RadarSnapshot> {
    const data = (await this.call("read_radar_room_atomically", { p_radar_room_id: roomId })) as {
      now: number;
      room: RadarRoomData;
    };
    return { now: data.now, room: data.room };
  }

  async commitForms(roomId: string, side: RadarSide, matchNumber: number, forms: unknown): Promise<void> {
    await this.call("commit_radar_forms_atomically", {
      p_radar_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
      p_forms: forms,
    });
  }

  async fire(roomId: string, side: RadarSide, matchNumber: number, row: number, col: number): Promise<void> {
    await this.call("fire_radar_shot_atomically", {
      p_radar_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
      p_row: row,
      p_col: col,
    });
  }

  async requestRematch(roomId: string, side: RadarSide, matchNumber: number): Promise<void> {
    await this.call("request_radar_rematch_atomically", {
      p_radar_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
    });
  }

  async purgeIdleRooms(): Promise<number> {
    return (await this.call("purge_idle_radar_rooms", {})) as number;
  }
}
