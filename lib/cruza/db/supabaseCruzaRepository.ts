import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import { playerNameKey } from "../../duel/rules";
import { RoomCodeRegistryCollisionError } from "../../rooms/types";
import { CRUZA_RULES } from "../rules";
import {
  CruzaError,
  type ComputedTurn,
  type CruzaErrorCode,
  type CruzaOpening,
  type CruzaPreview,
  type CruzaPuzzle,
  type CruzaRoomData,
  type CruzaSide,
  type CruzaSnapshot,
} from "../types";
import type { CruzaRepository, CruzaSeat } from "./cruzaRepository";

interface PostgrestLikeError {
  code?: string;
  message?: string;
}

// Every named failure the migration's functions can raise, matched by equality.
const NAMED_ERRORS: Record<string, CruzaErrorCode> = {
  CRUZA_ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  CRUZA_ROOM_CLOSED: "ROOM_CLOSED",
  CRUZA_ROOM_FULL: "ROOM_FULL",
  CRUZA_NAME_TAKEN: "NAME_TAKEN",
  CRUZA_PLAYER_NOT_FOUND: "PLAYER_NOT_FOUND",
  CRUZA_NOT_READY: "NOT_READY",
  CRUZA_STALE_MATCH: "STALE_MATCH",
  CRUZA_STALE_TURN: "STALE_TURN",
  CRUZA_MATCH_IN_PROGRESS: "MATCH_IN_PROGRESS",
  CRUZA_NOT_PLAYING: "NOT_PLAYING",
  CRUZA_NOT_YOUR_TURN: "NOT_YOUR_TURN",
};

export function translateCruzaError(error: PostgrestLikeError): Error | null {
  const message = error.message ?? "";
  if (error.code === "P0001") {
    const code = NAMED_ERRORS[message];
    return code ? new CruzaError(code) : null;
  }
  if (error.code === "23505") {
    if (message.includes("rooms_room_code_unique") || message.includes("cruza_rooms_room_code_unique")) {
      return new RoomCodeRegistryCollisionError();
    }
    // Backstops under the room lock.
    if (message.includes("cruza_room_players_name_unique")) return new CruzaError("NAME_TAKEN");
    if (message.includes("cruza_room_players_pkey")) return new CruzaError("ROOM_FULL");
  }
  return null;
}

export class SupabaseCruzaRepository implements CruzaRepository {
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
    if (error) throw translateCruzaError(error) ?? error;
    return data;
  }

  async createRoom(input: { roomId: string; roomCode: string; turnSeconds: number; displayName: string; tokenHash: string }): Promise<void> {
    await this.call("create_cruza_room_atomically", {
      p_cruza_room_id: input.roomId,
      p_room_code: input.roomCode,
      p_turn_seconds: input.turnSeconds,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
    });
  }

  async previewRoom(roomCode: string): Promise<CruzaPreview> {
    const data = (await this.call("preview_cruza_room", { p_room_code: roomCode })) as CruzaPreview;
    return { challenger: data.challenger, open: data.open, turnSeconds: data.turnSeconds };
  }

  async joinRoom(input: { roomCode: string; displayName: string; tokenHash: string; opening: CruzaOpening }): Promise<{ roomId: string }> {
    const roomId = (await this.call("join_cruza_room_atomically", {
      p_room_code: input.roomCode,
      p_display_name: input.displayName,
      p_display_name_key: playerNameKey(input.displayName),
      p_token_hash: input.tokenHash,
      ...openingArgs(input.opening),
    })) as string;
    return { roomId };
  }

  async findSeatByTokenHash(tokenHash: string): Promise<CruzaSeat | null> {
    const { data, error } = await this.client
      .from("cruza_room_players")
      .select("cruza_room_id, side")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (error) throw error;
    return data ? { roomId: data.cruza_room_id as string, side: data.side as CruzaSide } : null;
  }

  async findSeatByName(roomCode: string, nameKey: string): Promise<CruzaSeat | null> {
    const room = await this.client
      .from("cruza_rooms")
      .select("cruza_room_id, status, last_activity_at")
      .eq("room_code", roomCode)
      .maybeSingle();
    if (room.error) throw room.error;
    // The rule of cruza_lock_live_room: a room that is closed, or unused for a day, holds no seats.
    if (!room.data || room.data.status === "CLOSED") return null;
    if (Date.parse(room.data.last_activity_at as string) < Date.now() - CRUZA_RULES.idleMs) return null;
    const { data, error } = await this.client
      .from("cruza_room_players")
      .select("cruza_room_id, side")
      .eq("cruza_room_id", room.data.cruza_room_id as string)
      .eq("display_name_key", nameKey)
      .maybeSingle();
    if (error) throw error;
    return data ? { roomId: data.cruza_room_id as string, side: data.side as CruzaSide } : null;
  }

  async replaceSeatToken(seat: CruzaSeat, nameKey: string, tokenHash: string): Promise<boolean> {
    const { data, error } = await this.client
      .from("cruza_room_players")
      .update({ token_hash: tokenHash })
      .eq("cruza_room_id", seat.roomId)
      .eq("side", seat.side)
      .eq("display_name_key", nameKey)
      .select("side");
    if (error) throw error;
    return (data?.length ?? 0) > 0;
  }

  async readRoom(roomId: string): Promise<CruzaSnapshot> {
    const data = (await this.call("read_cruza_room_atomically", { p_cruza_room_id: roomId })) as {
      now: number;
      room: CruzaRoomData;
      puzzle: CruzaPuzzle | null;
    };
    return { now: data.now, room: data.room, puzzle: data.puzzle };
  }

  async play(roomId: string, side: CruzaSide, matchNumber: number, turnNumber: number, turn: ComputedTurn): Promise<void> {
    await this.call("play_cruza_turn_atomically", {
      p_cruza_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
      p_turn_number: turnNumber,
      p_cells: turn.cells,
      p_words: turn.words,
      p_wrong: turn.wrong,
      p_points: turn.points,
      p_home_rack: turn.racks.HOME,
      p_away_rack: turn.racks.AWAY,
      p_next: turn.next,
      // The database names the winner from the scores it holds.
      p_finished: turn.end !== null,
    });
  }

  async resign(roomId: string, side: CruzaSide, matchNumber: number): Promise<void> {
    await this.call("resign_cruza_match_atomically", {
      p_cruza_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
    });
  }

  async requestRematch(roomId: string, side: CruzaSide, matchNumber: number, opening: CruzaOpening): Promise<void> {
    await this.call("request_cruza_rematch_atomically", {
      p_cruza_room_id: roomId,
      p_side: side,
      p_match_number: matchNumber,
      ...openingArgs(opening),
    });
  }

  async pickPuzzle(roomId: string | null): Promise<CruzaPuzzle | null> {
    return ((await this.call("pick_cruza_puzzle", { p_cruza_room_id: roomId })) as CruzaPuzzle | null) ?? null;
  }

  async purgeIdleRooms(): Promise<number> {
    return (await this.call("purge_idle_cruza_rooms", {})) as number;
  }
}

function openingArgs(opening: CruzaOpening): Record<string, unknown> {
  return {
    p_puzzle_id: opening.puzzleId,
    p_starter: opening.starter,
    p_home_rack: opening.racks.HOME,
    p_away_rack: opening.racks.AWAY,
  };
}
