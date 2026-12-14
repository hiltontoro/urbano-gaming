/**
 * Who opened each room or table, and what that person may do with it from the admin portal: see the ones still open and close them.
 * The record is an addition to a room, never a condition of it: if it cannot be written, the room is opened anyway and is simply not listed.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type RoomKind = "SESSION" | "POKER_TABLE";
export interface RoomRef {
  kind: RoomKind;
  id: string;
}
export interface OpenRoom extends RoomRef {
  roomCode: string;
  experience: "TRIVIA" | "QUIZ" | "DUEL" | "POKER";
  createdAt: string;
}

export interface RoomOwnerRepository {
  record(room: RoomRef, authUserId: string): Promise<void>;
  owner(room: RoomRef): Promise<string | null>;
  /** The rooms of one account that are still open, newest first. A session of any other experience (a voting contest, say) is never here. */
  openRooms(authUserId: string): Promise<OpenRoom[]>;
}

const LISTED = ["TRIVIA", "QUIZ", "DUEL"] as const;
export const listedExperience = (capabilities: readonly string[] | null | undefined) =>
  LISTED.find((name) => (capabilities ?? []).includes(name)) ?? null;

export class SupabaseRoomOwnerRepository implements RoomOwnerRepository {
  private client: SupabaseClient;
  constructor(url: string, serviceKey: string) {
    this.client = createClient(url, serviceKey, {
      auth: { persistSession: false },
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit) },
    });
  }

  async record(room: RoomRef, authUserId: string) {
    const { error } = await this.client.from("gaming_room_owners").insert({ room_kind: room.kind, room_id: room.id, auth_user_id: authUserId });
    if (error) throw error;
  }

  async owner(room: RoomRef) {
    const { data, error } = await this.client
      .from("gaming_room_owners")
      .select("auth_user_id")
      .eq("room_kind", room.kind)
      .eq("room_id", room.id)
      .maybeSingle();
    if (error) throw error;
    return data ? (data.auth_user_id as string) : null;
  }

  async openRooms(authUserId: string): Promise<OpenRoom[]> {
    const { data, error } = await this.client
      .from("gaming_room_owners")
      .select("room_kind, room_id, created_at")
      .eq("auth_user_id", authUserId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    const owned = (data ?? []) as { room_kind: RoomKind; room_id: string; created_at: string }[];
    const ids = (kind: RoomKind) => owned.filter((row) => row.room_kind === kind).map((row) => row.room_id);

    const found = new Map<string, Pick<OpenRoom, "roomCode" | "experience">>();
    if (ids("SESSION").length) {
      const sessions = await this.client
        .from("sessions")
        .select("session_id, room_code, declared_capabilities")
        .in("session_id", ids("SESSION"))
        .neq("state", "SESSION_COMPLETE");
      if (sessions.error) throw sessions.error;
      for (const row of sessions.data ?? []) {
        const experience = listedExperience(row.declared_capabilities);
        if (experience) found.set(row.session_id, { roomCode: row.room_code, experience });
      }
    }
    if (ids("POKER_TABLE").length) {
      const tables = await this.client.from("poker_tables").select("poker_table_id, room_code").in("poker_table_id", ids("POKER_TABLE")).is("closed_at", null);
      if (tables.error) throw tables.error;
      for (const row of tables.data ?? []) found.set(row.poker_table_id, { roomCode: row.room_code, experience: "POKER" });
    }
    return owned.flatMap((row) => {
      const room = found.get(row.room_id);
      return room ? [{ kind: row.room_kind, id: row.room_id, createdAt: row.created_at, ...room }] : [];
    });
  }
}

/** Writes the record and never fails the caller: the room already exists. */
export async function recordRoomOwner(repo: RoomOwnerRepository, room: RoomRef, authUserId: string): Promise<void> {
  try {
    await repo.record(room, authUserId);
  } catch (err) {
    console.error("RECORD_ROOM_OWNER failed:", (err as { code?: string })?.code ?? "unknown");
  }
}
