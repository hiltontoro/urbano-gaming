/**
 * Where Level 33 rooms are kept. A room is one document (its members,
 * settings and game) plus its pictures. The rules live in the engine and in
 * the room code; a repository only stores, and guarantees what code alone
 * cannot: one writer wins each version, one open room per owner, and nothing
 * of a closed room remains but its code.
 */

export interface NewRoom {
  roomId: string;
  code: string;
  /** Who opened it; a hash, never the key itself. One open room each. */
  ownerKey: string;
  document: unknown;
  expiresAt: number;
}

export interface StoredRoom {
  roomId: string;
  code: string;
  version: number;
  expiresAt: number;
  document: unknown;
  /** The pictures it holds, without their bytes. */
  photos: { key: string; version: number }[];
}

export interface RoomChange {
  document: unknown;
  putPhotos: { key: string; version: number; image: string }[];
  deletePhotos: string[];
}

export class CodeTakenError extends Error {
  constructor() {
    super("that room code is already issued");
    this.name = "CodeTakenError";
  }
}

export class OwnerHasRoomError extends Error {
  constructor() {
    super("this owner already has an open room");
    this.name = "OwnerHasRoomError";
  }
}

export interface Level33RoomRepository {
  create(room: NewRoom): Promise<void>;
  /** An open room by its code; null once it is closed. */
  load(code: string): Promise<StoredRoom | null>;
  openRoomOf(ownerKey: string): Promise<{ roomId: string; code: string; expiresAt: number } | null>;
  /** Saves only if nobody saved since `expectedVersion`; false tells the caller to read again. */
  save(roomId: string, expectedVersion: number, change: RoomChange): Promise<boolean>;
  /** Erases the document and every picture, at once. Closing twice is harmless. */
  close(roomId: string): Promise<void>;
  photo(roomId: string, key: string): Promise<string | null>;
}
