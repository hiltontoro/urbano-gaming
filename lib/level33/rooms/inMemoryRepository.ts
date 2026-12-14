import { CodeTakenError, OwnerHasRoomError, type Level33RoomRepository, type NewRoom, type RoomChange, type StoredRoom } from "./repository";

interface Row {
  roomId: string;
  code: string;
  ownerKey: string | null;
  open: boolean;
  version: number;
  expiresAt: number;
  document: string | null;
  photos: Map<string, { version: number; image: string }>;
}

/** The rehearsal's store: this process's memory, nothing on disk. */
export class InMemoryLevel33RoomRepository implements Level33RoomRepository {
  private rows = new Map<string, Row>();

  private byId(roomId: string): Row | undefined {
    return Array.from(this.rows.values()).find((row) => row.roomId === roomId);
  }

  async create(room: NewRoom): Promise<void> {
    if (this.rows.has(room.code)) throw new CodeTakenError();
    // checked and written without yielding, as the database's unique index does
    if (Array.from(this.rows.values()).some((row) => row.open && row.ownerKey === room.ownerKey)) throw new OwnerHasRoomError();
    this.rows.set(room.code, { ...room, open: true, version: 1, document: JSON.stringify(room.document), photos: new Map() });
  }

  async load(code: string): Promise<StoredRoom | null> {
    const row = this.rows.get(code);
    if (!row || !row.open) return null;
    return {
      roomId: row.roomId,
      code: row.code,
      version: row.version,
      expiresAt: row.expiresAt,
      document: JSON.parse(row.document as string),
      photos: Array.from(row.photos, ([key, photo]) => ({ key, version: photo.version })),
    };
  }

  async openRoomOf(ownerKey: string): Promise<{ roomId: string; code: string; expiresAt: number } | null> {
    const row = Array.from(this.rows.values()).find((r) => r.open && r.ownerKey === ownerKey);
    return row ? { roomId: row.roomId, code: row.code, expiresAt: row.expiresAt } : null;
  }

  async save(roomId: string, expectedVersion: number, change: RoomChange): Promise<boolean> {
    const row = this.byId(roomId);
    if (!row || !row.open || row.version !== expectedVersion) return false;
    row.version += 1;
    row.document = JSON.stringify(change.document);
    for (const key of change.deletePhotos) row.photos.delete(key);
    for (const photo of change.putPhotos) row.photos.set(photo.key, { version: photo.version, image: photo.image });
    return true;
  }

  async close(roomId: string): Promise<void> {
    const row = this.byId(roomId);
    if (!row) return;
    row.open = false;
    row.ownerKey = null;
    row.document = null;
    row.photos.clear();
  }

  async photo(roomId: string, key: string): Promise<string | null> {
    return this.byId(roomId)?.photos.get(key)?.image ?? null;
  }
}
