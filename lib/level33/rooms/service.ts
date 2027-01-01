import { createHash, randomUUID } from "node:crypto";

import { hasBlockedWord } from "../../gaming/nameRules";
import { actInRoom, cleanName, createRoom, joinRoom, readRoom, RoomError, whoIs, type Room, type RoomStore, type RoomView } from "../rehearsal/room";
import { CodeTakenError, OwnerHasRoomError, type Level33RoomRepository, type RoomChange, type StoredRoom } from "./repository";

/**
 * The rooms of Level 33 over a repository. Each request reads the room,
 * applies the same pure rules as ever, and writes it back only if nobody else
 * wrote in between; otherwise it reads again.
 */

/** A room nobody closed is deleted this long after it was opened (founder, 2026-12-13). */
export const ROOM_LIFETIME_MS = 48 * 60 * 60 * 1000;
// each lost round means somebody else's write landed, so a full room needs one try per phone
const ATTEMPTS = 30;

type Document = Omit<Room, "photos">;
export type ServedRoom = RoomView & { expiresAt: number };

const hashOwner = (ownerKey: unknown): string => {
  if (typeof ownerKey !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(ownerKey)) throw new RoomError("BAD_INPUT", "owner");
  return createHash("sha256").update(ownerKey, "utf8").digest("hex");
};

/** The stored room as the in-process map the room code works on. Picture bytes are not loaded. */
function open(stored: StoredRoom): { store: RoomStore; room: Room } {
  const room: Room = {
    // a copy: the room code changes what it is given, and the comparison below needs the original
    ...(structuredClone(stored.document) as Document),
    photos: new Map(stored.photos.map((photo) => [photo.key, { version: photo.version, image: "" }])),
  };
  return { store: new Map([[room.code, room]]), room };
}

const documentOf = (room: Room): Document => {
  const { photos: _photos, ...document } = room;
  return document;
};

/** The same text for the same content, whatever order a database hands the keys back in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function changeOf(stored: StoredRoom, room: Room): RoomChange | null {
  const had = new Set(stored.photos.map((photo) => photo.key));
  const putPhotos = Array.from(room.photos)
    .filter(([key, photo]) => !had.has(key) && photo.image !== "")
    .map(([key, photo]) => ({ key, version: photo.version, image: photo.image }));
  const deletePhotos = Array.from(had).filter((key) => !room.photos.has(key));
  const document = documentOf(room);
  const same = putPhotos.length === 0 && deletePhotos.length === 0 && canonical(document) === canonical(stored.document);
  return same ? null : { document, putPhotos, deletePhotos };
}

export class Level33RoomService {
  constructor(private repo: Level33RoomRepository) {}

  /** An open room by code; one past its 48 hours is deleted on sight. */
  private async stored(code: unknown, now: number): Promise<StoredRoom> {
    const stored = typeof code === "string" ? await this.repo.load(code.toUpperCase()) : null;
    if (stored && stored.expiresAt <= now) await this.repo.close(stored.roomId);
    if (!stored || stored.expiresAt <= now) throw new RoomError("NOT_FOUND");
    return stored;
  }

  /**
   * One open room each. With `replace`, the one still open is deleted first:
   * that is how somebody who lost their phone opens a new one.
   */
  async create(name: unknown, ownerKey: unknown, replace: boolean, now: number, account?: string): Promise<{ code: string; memberId: string; token: string }> {
    // Before anything: with `replace` the room still open is erased, and a refused name must not cost it.
    if (hasBlockedWord(cleanName(name))) throw new RoomError("NAME_NOT_ALLOWED");
    const owner = hashOwner(ownerKey);
    const existing = await this.repo.openRoomOf(owner);
    if (existing && (replace || existing.expiresAt <= now)) await this.repo.close(existing.roomId);
    else if (existing) throw new RoomError("ALREADY_OPEN", existing.code);
    for (let attempt = 0; ; attempt += 1) {
      const store: RoomStore = new Map();
      const created = createRoom(store, name, now, account);
      try {
        await this.repo.create({ roomId: randomUUID(), code: created.code, ownerKey: owner, document: documentOf(store.get(created.code)!), expiresAt: now + ROOM_LIFETIME_MS });
        return created;
      } catch (error) {
        if (error instanceof OwnerHasRoomError) throw new RoomError("ALREADY_OPEN");
        if (!(error instanceof CodeTakenError) || attempt >= 6) throw error;
      }
    }
  }

  /** Applies `change` to the latest version of the room, again if somebody else was first. */
  private async write<T>(code: unknown, now: number, change: (store: RoomStore, room: Room) => T): Promise<T> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const stored = await this.stored(code, now);
      const { store, room } = open(stored);
      const result = change(store, room);
      const next = changeOf(stored, room);
      if (!next || (await this.repo.save(stored.roomId, stored.version, next))) return result;
    }
    throw new RoomError("BUSY");
  }

  join(code: unknown, name: unknown, now: number, account?: string, take = false) {
    return this.write(code, now, (store, room) => joinRoom(store, room.code, name, account, take));
  }

  async act(code: unknown, token: unknown, action: Record<string, unknown>, now: number): Promise<void> {
    await this.write(code, now, (store, room) => actInRoom(store, room.code, token, action, now));
  }

  /** What this member may see. Whatever is overdue is applied and kept if nobody else got there first. */
  async read(code: unknown, token: unknown, now: number): Promise<ServedRoom> {
    const stored = await this.stored(code, now);
    const { store, room } = open(stored);
    const view = readRoom(store, room.code, token, now);
    const next = changeOf(stored, room);
    if (next) await this.repo.save(stored.roomId, stored.version, next);
    return { ...view, expiresAt: stored.expiresAt };
  }

  /** One picture, for members of its room only: a member's selfie in use, or one the album names. */
  async photo(code: unknown, token: unknown, id: unknown, now: number): Promise<{ image: string }> {
    const stored = await this.stored(code, now);
    const { room } = open(stored);
    whoIs(room, token);
    const image = typeof id === "string" ? await this.repo.photo(stored.roomId, room.current[id] ?? id) : null;
    if (!image) throw new RoomError("NOT_FOUND");
    return { image };
  }

  /** Whoever opened the room closes it: everything in it is deleted at once. */
  async close(code: unknown, token: unknown, now: number): Promise<void> {
    const stored = await this.stored(code, now);
    if (!whoIs(open(stored).room, token).isHost) throw new RoomError("FORBIDDEN", "only whoever opened the room can close it");
    await this.repo.close(stored.roomId);
  }
}
