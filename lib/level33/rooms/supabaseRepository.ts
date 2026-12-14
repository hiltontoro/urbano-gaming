import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { CodeTakenError, OwnerHasRoomError, type Level33RoomRepository, type NewRoom, type RoomChange, type StoredRoom } from "./repository";

function fail(error: { code?: string; message?: string }): never {
  const message = error.message ?? "";
  if (error.code === "23505" && message.includes("level33_rooms_room_code_unique")) throw new CodeTakenError();
  if (error.code === "23505" && message.includes("level33_rooms_one_open_per_owner")) throw new OwnerHasRoomError();
  throw error;
}

/** Rooms in Postgres (migration 20261213120000). Server only: the tables are closed to client roles. */
export class SupabaseLevel33RoomRepository implements Level33RoomRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceKey: string) {
    this.client = createClient(supabaseUrl, supabaseServiceKey, {
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit) },
    });
  }

  async create(room: NewRoom): Promise<void> {
    const { error } = await this.client.from("level33_rooms").insert({
      room_id: room.roomId,
      room_code: room.code,
      owner_key: room.ownerKey,
      document: room.document,
      expires_at: new Date(room.expiresAt).toISOString(),
    });
    if (error) fail(error);
  }

  async load(code: string): Promise<StoredRoom | null> {
    const { data, error } = await this.client
      .from("level33_rooms")
      // the pictures' keys, never their bytes
      .select("room_id, room_code, version, expires_at, document, level33_room_photos(photo_key, taken_at)")
      .eq("room_code", code)
      .eq("status", "OPEN")
      .maybeSingle();
    if (error) fail(error);
    if (!data) return null;
    return {
      roomId: data.room_id as string,
      code: data.room_code as string,
      version: data.version as number,
      expiresAt: Date.parse(data.expires_at as string),
      document: data.document,
      photos: (data.level33_room_photos as { photo_key: string; taken_at: number }[]).map((row) => ({ key: row.photo_key, version: Number(row.taken_at) })),
    };
  }

  async openRoomOf(ownerKey: string): Promise<{ roomId: string; code: string; expiresAt: number } | null> {
    const { data, error } = await this.client
      .from("level33_rooms")
      .select("room_id, room_code, expires_at")
      .eq("owner_key", ownerKey)
      .eq("status", "OPEN")
      .maybeSingle();
    if (error) fail(error);
    return data ? { roomId: data.room_id as string, code: data.room_code as string, expiresAt: Date.parse(data.expires_at as string) } : null;
  }

  async save(roomId: string, expectedVersion: number, change: RoomChange): Promise<boolean> {
    const { data, error } = await this.client.rpc("save_level33_room_atomically", {
      p_room_id: roomId,
      p_expected_version: expectedVersion,
      p_document: change.document,
      p_put_photos: change.putPhotos.map((photo) => ({ key: photo.key, takenAt: photo.version, image: photo.image })),
      p_delete_photos: change.deletePhotos,
    });
    if (error) fail(error);
    return data === true;
  }

  async close(roomId: string): Promise<void> {
    const { error } = await this.client.rpc("close_level33_room_atomically", { p_room_id: roomId });
    if (error) fail(error);
  }

  async photo(roomId: string, key: string): Promise<string | null> {
    const { data, error } = await this.client.from("level33_room_photos").select("image").eq("room_id", roomId).eq("photo_key", key).maybeSingle();
    if (error) fail(error);
    return data ? (data.image as string) : null;
  }
}
