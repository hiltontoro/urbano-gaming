/**
 * URBANO Party Room domain (ADR-038, Product/Papelitos_Minigame.md section 3).
 *
 * A Party Room is a persistent, host-owned group under one room code.
 * It owns the code, the open/closed state, the members, the host and a
 * reference to the active match. It owns no game rules and no private
 * match material, and it knows nothing about any minigame's internals.
 *
 * Pure and JSON-serializable like the match engine: every transition
 * returns a new PartyRoom and never mutates its input.
 */

import { hasUnsafeCharacters, visibleText } from "./safeText";

export type PartyRoomStatus = "OPEN" | "CLOSED";
export type PartyGame = "PAPELITOS" | "IMPOSTOR" | "PIZARRAZO" | "CONFESIONES" | "PURA_PAJA" | "SUMAZO";
export type ActiveMatchStatus = "SETUP" | "PLAYING" | "FINISHED" | "CANCELLED";

export interface PartyMember {
  id: string;
  displayName: string;
  /** Gaming Member id for an URBANO account; null for a guest. */
  accountId: string | null;
  joinedAt: number;
  removedAt: number | null;
}

export interface ActiveMatchRef {
  id: string;
  game: PartyGame;
  status: ActiveMatchStatus;
}

export interface PartyRoom {
  id: string;
  code: string;
  status: PartyRoomStatus;
  /** null once the room is closed: nothing about it is kept (PR-8). */
  hostMemberId: string | null;
  members: PartyMember[];
  /** The latest match; once FINISHED or CANCELLED it only marks history. */
  activeMatch: ActiveMatchRef | null;
  createdAt: number;
}

export type PartyRoomErrorCode =
  | "INVALID_NAME"
  | "NAME_NOT_ALLOWED"
  | "NAME_TAKEN"
  | "ROOM_FULL"
  | "ROOM_CLOSED"
  | "MATCH_IN_PROGRESS"
  | "MATCH_ACTIVE"
  | "NOT_HOST"
  | "UNKNOWN_MEMBER"
  | "ROOM_NOT_FOUND"
  | "MATCH_NOT_FOUND"
  | "MATCH_CLOSED"
  | "INVALID_MATCH_STATE"
  | "RECOVERY_INVALID";

export class PartyRoomError extends Error {
  readonly code: PartyRoomErrorCode;

  constructor(code: PartyRoomErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "PartyRoomError";
    this.code = code;
  }
}

export const MAX_MEMBER_NAME_LENGTH = 40;
/** People in a room at one time (founder, December 8, 2026): the largest match (20) plus a referee and a few onlookers. */
export const MAX_ROOM_MEMBERS = 24;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 1 to 40 characters after trimming and collapsing whitespace (PR-2). */
export function cleanMemberName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new PartyRoomError("INVALID_NAME", "not text");
  }
  const text = visibleText(raw);
  if (text.length === 0) {
    throw new PartyRoomError("INVALID_NAME", "empty");
  }
  if (Array.from(text).length > MAX_MEMBER_NAME_LENGTH) {
    throw new PartyRoomError("INVALID_NAME", "too long");
  }
  if (hasUnsafeCharacters(text)) {
    throw new PartyRoomError("INVALID_NAME", "control characters");
  }
  return text;
}

/**
 * What "the same name" means inside a room (PR-2): equal ignoring case.
 * Exported because the database stores this exact key next to the name, so
 * the in-memory model and Postgres can never disagree about a duplicate.
 */
export function memberNameKey(name: string): string {
  return name.toLowerCase();
}

function activeMembers(room: PartyRoom): PartyMember[] {
  return room.members.filter((m) => m.removedAt === null);
}

function requireHost(room: PartyRoom, actorId: string): void {
  if (actorId !== room.hostMemberId) {
    throw new PartyRoomError("NOT_HOST");
  }
}

function matchIsPlaying(room: PartyRoom): boolean {
  return room.activeMatch?.status === "PLAYING";
}

export function findMember(room: PartyRoom, memberId: string): PartyMember | undefined {
  return room.members.find((m) => m.id === memberId && m.removedAt === null);
}

/** PR-3. The seat an account already holds in an open room: joining again with that account moves it to the new device. */
export function accountSeat(room: PartyRoom, accountId: string): PartyMember | undefined {
  return room.status === "OPEN" ? activeMembers(room).find((m) => m.accountId === accountId) : undefined;
}

export function createPartyRoom(input: {
  id: string;
  code: string;
  host: { memberId: string; displayName: string; accountId?: string | null };
  now: number;
}): PartyRoom {
  return {
    id: input.id,
    code: input.code,
    status: "OPEN",
    hostMemberId: input.host.memberId,
    members: [
      {
        id: input.host.memberId,
        displayName: cleanMemberName(input.host.displayName),
        accountId: input.host.accountId ?? null,
        joinedAt: input.now,
        removedAt: null,
      },
    ],
    activeMatch: null,
    createdAt: input.now,
  };
}

/**
 * PR-2, PR-3. A member joins while the room is open and no match is
 * playing. A person who is already a member with the same account is
 * returned unchanged (idempotent re-entry).
 */
export function joinPartyRoom(
  room: PartyRoom,
  input: { memberId: string; displayName: string; accountId?: string | null; now: number }
): PartyRoom {
  const r = clone(room);
  if (r.status !== "OPEN") {
    throw new PartyRoomError("ROOM_CLOSED");
  }
  const accountId = input.accountId ?? null;
  if (accountId !== null && activeMembers(r).some((m) => m.accountId === accountId)) {
    return r;
  }
  if (matchIsPlaying(r)) {
    throw new PartyRoomError("MATCH_IN_PROGRESS");
  }
  const displayName = cleanMemberName(input.displayName);
  if (activeMembers(r).some((m) => memberNameKey(m.displayName) === memberNameKey(displayName))) {
    throw new PartyRoomError("NAME_TAKEN");
  }
  if (activeMembers(r).length >= MAX_ROOM_MEMBERS) {
    throw new PartyRoomError("ROOM_FULL");
  }
  r.members.push({
    id: input.memberId,
    displayName,
    accountId,
    joinedAt: input.now,
    removedAt: null,
  });
  return r;
}

/** PR-4: the host removes a member who is not in a game that is being played. */
export function removeMember(room: PartyRoom, actorId: string, memberId: string, now: number): PartyRoom {
  const r = clone(room);
  requireHost(r, actorId);
  if (matchIsPlaying(r)) {
    throw new PartyRoomError("MATCH_IN_PROGRESS");
  }
  if (memberId === r.hostMemberId) {
    throw new PartyRoomError("NOT_HOST", "the host cannot be removed; hand the role over first");
  }
  const member = findMember(r, memberId);
  if (!member) {
    throw new PartyRoomError("UNKNOWN_MEMBER");
  }
  member.removedAt = now;
  return r;
}

/** PR-4: hands the host role to another member. */
export function transferHost(room: PartyRoom, actorId: string, newHostMemberId: string): PartyRoom {
  const r = clone(room);
  requireHost(r, actorId);
  if (!findMember(r, newHostMemberId)) {
    throw new PartyRoomError("UNKNOWN_MEMBER");
  }
  r.hostMemberId = newHostMemberId;
  return r;
}

/**
 * PR-4, PR-8: the host ends the session at any time, even mid-game. Nothing is
 * kept (no members, no host, no match), only the code stays issued. Ending a
 * room that already ended is a no-op.
 */
export function closePartyRoom(room: PartyRoom, actorId: string): PartyRoom {
  const r = clone(room);
  if (r.status === "CLOSED") {
    return r;
  }
  requireHost(r, actorId);
  r.status = "CLOSED";
  r.hostMemberId = null;
  r.members = [];
  r.activeMatch = null;
  return r;
}

/** PR-7: at most one match in setup or playing at a time. */
export function attachMatch(
  room: PartyRoom,
  actorId: string,
  match: { id: string; game: PartyGame }
): PartyRoom {
  const r = clone(room);
  requireHost(r, actorId);
  if (r.status !== "OPEN") {
    throw new PartyRoomError("ROOM_CLOSED");
  }
  if (r.activeMatch && (r.activeMatch.status === "SETUP" || r.activeMatch.status === "PLAYING")) {
    throw new PartyRoomError("MATCH_ACTIVE");
  }
  r.activeMatch = { id: match.id, game: match.game, status: "SETUP" };
  return r;
}

/** Keeps the room's view of its match in step with the match itself. */
export function syncMatchStatus(room: PartyRoom, matchId: string, status: ActiveMatchStatus): PartyRoom {
  const r = clone(room);
  if (r.activeMatch && r.activeMatch.id === matchId) {
    r.activeMatch.status = status;
  }
  return r;
}
