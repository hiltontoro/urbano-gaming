import { InMemoryRoomStore } from "../../rooms/db/inMemoryRoomRepository";

import type { ConfesionesMatch } from "../../confesiones/types";
import type { ImpostorMatch } from "../../impostor/types";
import type { PizarrazoMatch } from "../../pizarrazo/types";
import type { PuraPajaMatch } from "../../purapaja/types";
import type { SumazoMatch } from "../../sumazo/types";
import type { Match } from "../../papelitos/types";
import {
  PartyRoomError,
  closePartyRoom,
  createPartyRoom,
  joinPartyRoom,
  removeMember as removeMemberFromRoom,
  transferHost as transferRoomHost,
  findMember,
  type ActiveMatchStatus,
  type PartyRoom,
  type PartyGame,
} from "../partyRoom";
import { assertStorableGameMatch, assertStorableMatch } from "./matchStorageRules";
import {
  MatchVersionConflictError,
  SEAT_RECOVERY_TTL_MS,
  type JoinResult,
  type PartyRepository,
  type StoredConfesionesMatch,
  type StoredImpostorMatch,
  type StoredPizarrazoMatch,
  type StoredPuraPajaMatch,
  type StoredSumazoMatch,
  type StoredMatch,
  type TokenOwner,
} from "./partyRepository";

interface MatchRow {
  roomId: string;
  match: Match;
  version: number;
  seq: number;
  updatedAt: number;
}

type GameMatch = ImpostorMatch | PizarrazoMatch | ConfesionesMatch | PuraPajaMatch | SumazoMatch;

/** A match of any game kept in party_game_matches. */
interface GameRow {
  game: PartyGame;
  roomId: string;
  match: GameMatch;
  version: number;
  updatedAt: number;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * In-memory Party Room persistence. It keeps the same promises the Postgres
 * one makes (see partyRepository.ts) and is held to the same contract suite.
 * The Room Registry store is shared, so a code already issued to a Session
 * or a Poker table collides here exactly as it does in the database.
 */
export class InMemoryPartyRepository implements PartyRepository {
  private rooms = new Map<string, PartyRoom>();
  private roomIdByCode = new Map<string, string>();
  private tokens = new Map<string, TokenOwner>();
  private tokenHashByMember = new Map<string, string>();
  private matches = new Map<string, MatchRow>();
  /** The other games' matches (party_game_matches); at most one row per room. */
  private gameMatches = new Map<string, GameRow>();
  /** PR-6: at most one pending code per member, kept as a hash. */
  private recoveries = new Map<string, TokenOwner & { expiresAt: number }>();
  private seq = 0;

  constructor(
    private readonly registry: InMemoryRoomStore = new InMemoryRoomStore(),
    private readonly clock: () => number = () => Date.now()
  ) {}

  // -- reads ---------------------------------------------------------------

  private latestRow(roomId: string): MatchRow | null {
    let best: MatchRow | null = null;
    for (const row of this.matches.values()) {
      if (row.roomId === roomId && (best === null || row.seq > best.seq)) best = row;
    }
    return best;
  }

  private gameRow(roomId: string): GameRow | null {
    return [...this.gameMatches.values()].find((row) => row.roomId === roomId) ?? null;
  }

  /** The room as callers see it: the stored room plus its latest match reference. */
  private view(room: PartyRoom): PartyRoom {
    const v = clone(room);
    // Creating a match of either game removes the last result of both, so a room
    // never has one of each.
    const latest = this.latestRow(room.id);
    const other = this.gameRow(room.id);
    v.activeMatch = latest
      ? { id: latest.match.id, game: "PAPELITOS", status: latest.match.status as ActiveMatchStatus }
      : other
        ? { id: other.match.id, game: other.game, status: other.match.status }
        : null;
    return v;
  }

  private requireRoom(roomId: string): PartyRoom {
    const room = this.rooms.get(roomId);
    if (!room) throw new PartyRoomError("ROOM_NOT_FOUND");
    return this.view(room);
  }

  async getRoom(roomId: string): Promise<PartyRoom | null> {
    const room = this.rooms.get(roomId);
    return room ? this.view(room) : null;
  }

  async getRoomByCode(roomCode: string): Promise<PartyRoom | null> {
    const id = this.roomIdByCode.get(roomCode);
    return id ? this.getRoom(id) : null;
  }

  async findMemberByTokenHash(tokenHash: string): Promise<TokenOwner | null> {
    const owner = this.tokens.get(tokenHash);
    return owner ? { ...owner } : null;
  }

  // -- room commands ---------------------------------------------------------

  private store(room: PartyRoom): void {
    const stored = clone(room);
    stored.activeMatch = null; // derived on read, never stored
    this.rooms.set(room.id, stored);
  }

  private setToken(roomId: string, memberId: string, tokenHash: string): void {
    const previous = this.tokenHashByMember.get(memberId);
    if (previous) this.tokens.delete(previous);
    this.tokens.set(tokenHash, { roomId, memberId });
    this.tokenHashByMember.set(memberId, tokenHash);
  }

  private dropRecoveries(matches: (pending: TokenOwner) => boolean): void {
    for (const [hash, pending] of this.recoveries) {
      if (matches(pending)) this.recoveries.delete(hash);
    }
  }

  private dropToken(memberId: string): void {
    const previous = this.tokenHashByMember.get(memberId);
    if (previous) this.tokens.delete(previous);
    this.tokenHashByMember.delete(memberId);
  }

  async createRoom(input: {
    roomId: string;
    roomCode: string;
    memberId: string;
    displayName: string;
    accountId: string | null;
    tokenHash: string;
  }): Promise<PartyRoom> {
    if (this.tokens.has(input.tokenHash)) {
      throw new Error("token hash already in use");
    }
    const room = createPartyRoom({
      id: input.roomId,
      code: input.roomCode,
      host: { memberId: input.memberId, displayName: input.displayName, accountId: input.accountId },
      now: this.clock(),
    });
    // The registry is the single authority for codes (global, never reused).
    // It throws before anything below is stored.
    this.registry.register(input.roomCode, "PARTY_ROOM", input.roomId);
    this.store(room);
    this.roomIdByCode.set(input.roomCode, input.roomId);
    this.setToken(input.roomId, input.memberId, input.tokenHash);
    return this.view(room);
  }

  async joinRoom(input: {
    roomCode: string;
    memberId: string;
    displayName: string;
    accountId: string | null;
    tokenHash: string;
  }): Promise<JoinResult> {
    const roomId = this.roomIdByCode.get(input.roomCode);
    if (!roomId) throw new PartyRoomError("ROOM_NOT_FOUND");
    const room = this.requireRoom(roomId);

    const seat =
      input.accountId === null
        ? undefined
        : room.members.find((m) => m.removedAt === null && m.accountId === input.accountId);
    // Check the rules first, take the token only when they all pass.
    const next = joinPartyRoom(room, {
      memberId: input.memberId,
      displayName: input.displayName,
      accountId: input.accountId,
      now: this.clock(),
    });
    if (seat) {
      this.setToken(roomId, seat.id, input.tokenHash);
      this.dropRecoveries((p) => p.memberId === seat.id);
      return { room: this.view(this.rooms.get(roomId)!), memberId: seat.id, outcome: "REJOINED" };
    }
    if (this.tokens.has(input.tokenHash)) {
      throw new Error("token hash already in use");
    }
    this.store(next);
    this.setToken(roomId, input.memberId, input.tokenHash);
    return { room: this.view(next), memberId: input.memberId, outcome: "JOINED" };
  }

  async issueSeatRecovery(
    roomId: string,
    actorMemberId: string,
    memberId: string,
    recoveryHash: string
  ): Promise<{ expiresAt: number }> {
    const room = this.requireRoom(roomId);
    if (room.hostMemberId !== actorMemberId) throw new PartyRoomError("NOT_HOST");
    if (!findMember(room, memberId)) throw new PartyRoomError("UNKNOWN_MEMBER");
    const expiresAt = this.clock() + SEAT_RECOVERY_TTL_MS;
    this.dropRecoveries((p) => p.memberId === memberId);
    this.recoveries.set(recoveryHash, { roomId, memberId, expiresAt });
    return { expiresAt };
  }

  async claimSeat(recoveryHash: string, tokenHash: string): Promise<TokenOwner> {
    const pending = this.recoveries.get(recoveryHash);
    const room = pending ? this.rooms.get(pending.roomId) : undefined;
    if (
      !pending ||
      !room ||
      room.status !== "OPEN" ||
      !findMember(room, pending.memberId) ||
      pending.expiresAt <= this.clock()
    ) {
      throw new PartyRoomError("RECOVERY_INVALID");
    }
    if (this.tokens.has(tokenHash)) {
      throw new Error("token hash already in use");
    }
    this.recoveries.delete(recoveryHash);
    this.setToken(pending.roomId, pending.memberId, tokenHash);
    return { roomId: pending.roomId, memberId: pending.memberId };
  }

  async removeMember(roomId: string, actorMemberId: string, memberId: string): Promise<PartyRoom> {
    const room = this.requireRoom(roomId);
    const next = removeMemberFromRoom(room, actorMemberId, memberId, this.clock());
    const latest = this.latestRow(roomId);
    if (latest && latest.match.status === "SETUP" && latest.match.players.some((p) => p.memberId === memberId)) {
      // The service removes the player from the match first, then the seat.
      throw new PartyRoomError("MATCH_ACTIVE", "the member is still a player of the match being set up");
    }
    this.store(next);
    this.dropToken(memberId);
    return this.view(next);
  }

  async transferHost(roomId: string, actorMemberId: string, newHostMemberId: string): Promise<PartyRoom> {
    const room = this.requireRoom(roomId);
    const next = transferRoomHost(room, actorMemberId, newHostMemberId);
    this.store(next);
    // PR-6: codes a host asked for stop working when the role moves.
    this.dropRecoveries((p) => p.roomId === roomId);
    // The match's host is always the room's host: handing the room over hands
    // the match over, in the same step.
    for (const row of this.matches.values()) {
      if (row.roomId === roomId && (row.match.status === "SETUP" || row.match.status === "PLAYING")) {
        row.match = { ...row.match, hostMemberId: newHostMemberId };
        row.version += 1;
        row.updatedAt = this.clock();
      }
    }
    return this.view(next);
  }

  /** PR-8: ending the session erases the matches, the members and every token. */
  private wipe(roomId: string, closed: PartyRoom, members: PartyRoom["members"]): void {
    this.store(closed);
    for (const member of members) this.dropToken(member.id);
    this.dropRecoveries((p) => p.roomId === roomId);
    for (const [id, row] of this.matches) {
      if (row.roomId === roomId) this.matches.delete(id);
    }
    for (const [id, row] of this.gameMatches) {
      if (row.roomId === roomId) this.gameMatches.delete(id);
    }
  }

  async closeRoom(roomId: string, actorMemberId: string): Promise<PartyRoom> {
    const room = this.requireRoom(roomId);
    const next = closePartyRoom(room, actorMemberId);
    if (room.status === "OPEN") {
      this.wipe(roomId, next, room.members);
    }
    return this.view(next);
  }

  // -- match commands --------------------------------------------------------

  /** Everyone playing a match in setup is still in the room. */
  private requirePlayersAreMembers(match: Match, roomId: string): void {
    if (match.status !== "SETUP") return;
    const room = this.rooms.get(roomId)!;
    if (match.players.some((p) => !findMember(room, p.memberId))) {
      throw new PartyRoomError("UNKNOWN_MEMBER");
    }
  }

  async createMatch(match: Match): Promise<StoredMatch> {
    const room = this.requireRoom(match.roomId);
    if (room.status !== "OPEN") throw new PartyRoomError("ROOM_CLOSED");
    if (match.status !== "SETUP") throw new PartyRoomError("INVALID_MATCH_STATE", "a new match starts in setup");
    if (match.hostMemberId !== room.hostMemberId) throw new PartyRoomError("NOT_HOST");
    if (room.activeMatch && (room.activeMatch.status === "SETUP" || room.activeMatch.status === "PLAYING")) {
      throw new PartyRoomError("MATCH_ACTIVE");
    }
    if (this.matches.has(match.id)) throw new Error("match id already exists");
    assertStorableMatch(match, { id: match.id, roomId: room.id });
    this.requirePlayersAreMembers(match, room.id);
    // PR-8: no history. The last result stayed only so it could be shown;
    // starting another match replaces it.
    for (const [id, row] of this.matches) {
      if (row.roomId === room.id) this.matches.delete(id);
    }
    for (const [id, row] of this.gameMatches) {
      if (row.roomId === room.id) this.gameMatches.delete(id);
    }
    const stored = clone(match);
    this.matches.set(match.id, {
      roomId: room.id,
      match: stored,
      version: 1,
      seq: ++this.seq,
      updatedAt: this.clock(),
    });
    return { match: clone(stored), version: 1 };
  }

  async getMatch(matchId: string): Promise<StoredMatch | null> {
    const row = this.matches.get(matchId);
    return row ? { match: clone(row.match), version: row.version } : null;
  }

  async getLatestMatch(roomId: string): Promise<StoredMatch | null> {
    const row = this.latestRow(roomId);
    return row ? { match: clone(row.match), version: row.version } : null;
  }

  async saveMatch(matchId: string, expectedVersion: number, next: Match): Promise<StoredMatch> {
    // Same order as the Supabase repository: a state that is malformed on its
    // own is refused first, then the database-side checks run in the order
    // the function makes them (found, final, version, direction, room).
    assertStorableMatch(next, { id: matchId, roomId: next.roomId });
    const row = this.matches.get(matchId);
    if (!row) throw new PartyRoomError("MATCH_NOT_FOUND");
    if (row.match.status === "FINISHED" || row.match.status === "CANCELLED") {
      throw new PartyRoomError("MATCH_CLOSED");
    }
    if (row.version !== expectedVersion) throw new MatchVersionConflictError();
    if (row.match.status === "PLAYING" && next.status === "SETUP") {
      throw new PartyRoomError("INVALID_MATCH_STATE", "a started match does not go back to setup");
    }
    if (next.roomId !== row.roomId) {
      throw new PartyRoomError("INVALID_MATCH_STATE", "a match cannot move to another room");
    }
    this.requirePlayersAreMembers(next, row.roomId);
    row.match = clone(next);
    row.version += 1;
    row.updatedAt = this.clock();
    return { match: clone(row.match), version: row.version };
  }

  createImpostorMatch(match: ImpostorMatch, actorMemberId: string): Promise<StoredImpostorMatch> {
    return this.createGameMatch("IMPOSTOR", match, actorMemberId);
  }

  getLatestImpostorMatch(roomId: string): Promise<StoredImpostorMatch | null> {
    return this.latestGameMatch<ImpostorMatch>("IMPOSTOR", roomId);
  }

  saveImpostorMatch(matchId: string, expectedVersion: number, next: ImpostorMatch): Promise<StoredImpostorMatch> {
    return this.saveGameMatch(matchId, expectedVersion, next);
  }

  createPizarrazoMatch(match: PizarrazoMatch, actorMemberId: string): Promise<StoredPizarrazoMatch> {
    return this.createGameMatch("PIZARRAZO", match, actorMemberId);
  }

  getLatestPizarrazoMatch(roomId: string): Promise<StoredPizarrazoMatch | null> {
    return this.latestGameMatch<PizarrazoMatch>("PIZARRAZO", roomId);
  }

  savePizarrazoMatch(matchId: string, expectedVersion: number, next: PizarrazoMatch): Promise<StoredPizarrazoMatch> {
    return this.saveGameMatch(matchId, expectedVersion, next);
  }

  createConfesionesMatch(match: ConfesionesMatch, actorMemberId: string): Promise<StoredConfesionesMatch> {
    return this.createGameMatch("CONFESIONES", match, actorMemberId);
  }

  getLatestConfesionesMatch(roomId: string): Promise<StoredConfesionesMatch | null> {
    return this.latestGameMatch<ConfesionesMatch>("CONFESIONES", roomId);
  }

  saveConfesionesMatch(matchId: string, expectedVersion: number, next: ConfesionesMatch): Promise<StoredConfesionesMatch> {
    return this.saveGameMatch(matchId, expectedVersion, next);
  }

  createPuraPajaMatch(match: PuraPajaMatch, actorMemberId: string): Promise<StoredPuraPajaMatch> {
    return this.createGameMatch("PURA_PAJA", match, actorMemberId);
  }

  getLatestPuraPajaMatch(roomId: string): Promise<StoredPuraPajaMatch | null> {
    return this.latestGameMatch<PuraPajaMatch>("PURA_PAJA", roomId);
  }

  savePuraPajaMatch(matchId: string, expectedVersion: number, next: PuraPajaMatch): Promise<StoredPuraPajaMatch> {
    return this.saveGameMatch(matchId, expectedVersion, next);
  }

  createSumazoMatch(match: SumazoMatch, actorMemberId: string): Promise<StoredSumazoMatch> {
    return this.createGameMatch("SUMAZO", match, actorMemberId);
  }

  getLatestSumazoMatch(roomId: string): Promise<StoredSumazoMatch | null> {
    return this.latestGameMatch<SumazoMatch>("SUMAZO", roomId);
  }

  saveSumazoMatch(matchId: string, expectedVersion: number, next: SumazoMatch): Promise<StoredSumazoMatch> {
    return this.saveGameMatch(matchId, expectedVersion, next);
  }

  // -- every game kept in party_game_matches ----------------------------------

  private async createGameMatch<M extends GameMatch>(
    game: PartyGame,
    match: M,
    actorMemberId: string
  ): Promise<{ match: M; version: number }> {
    const room = this.requireRoom(match.roomId);
    if (room.status !== "OPEN") throw new PartyRoomError("ROOM_CLOSED");
    if (room.hostMemberId !== actorMemberId) throw new PartyRoomError("NOT_HOST");
    if (match.status !== "PLAYING") throw new PartyRoomError("INVALID_MATCH_STATE", "a new match starts playing");
    if (room.activeMatch && (room.activeMatch.status === "SETUP" || room.activeMatch.status === "PLAYING")) {
      throw new PartyRoomError("MATCH_ACTIVE");
    }
    if (this.gameMatches.has(match.id)) throw new Error("match id already exists");
    assertStorableGameMatch(match, { id: match.id, roomId: room.id });
    if (match.players.some((p) => !findMember(room, p.memberId))) throw new PartyRoomError("UNKNOWN_MEMBER");
    for (const [id, row] of this.matches) {
      if (row.roomId === room.id) this.matches.delete(id);
    }
    for (const [id, row] of this.gameMatches) {
      if (row.roomId === room.id) this.gameMatches.delete(id);
    }
    this.gameMatches.set(match.id, { game, roomId: room.id, match: clone(match), version: 1, updatedAt: this.clock() });
    return { match: clone(match), version: 1 };
  }

  private async latestGameMatch<M extends GameMatch>(
    game: PartyGame,
    roomId: string
  ): Promise<{ match: M; version: number } | null> {
    const row = this.gameRow(roomId);
    return row && row.game === game ? { match: clone(row.match) as M, version: row.version } : null;
  }

  private async saveGameMatch<M extends GameMatch>(
    matchId: string,
    expectedVersion: number,
    next: M
  ): Promise<{ match: M; version: number }> {
    assertStorableGameMatch(next, { id: matchId, roomId: next.roomId });
    const row = this.gameMatches.get(matchId);
    if (!row) throw new PartyRoomError("MATCH_NOT_FOUND");
    if (row.match.status !== "PLAYING") throw new PartyRoomError("MATCH_CLOSED");
    if (row.version !== expectedVersion) throw new MatchVersionConflictError();
    if (next.roomId !== row.roomId) {
      throw new PartyRoomError("INVALID_MATCH_STATE", "a match cannot move to another room");
    }
    row.match = clone(next);
    row.version += 1;
    row.updatedAt = this.clock();
    return { match: clone(row.match) as M, version: row.version };
  }

  // -- test and operations hooks (not part of PartyRepository) ---------------

  /** Stands in for the five minutes passing on a member's pending seat code. */
  expireSeatRecovery(memberId: string): void {
    for (const pending of this.recoveries.values()) {
      if (pending.memberId === memberId) pending.expiresAt = this.clock() - 1;
    }
  }

  /**
   * The same rule as the database's scheduled purge of idle rooms (PR-8): a room
   * nobody joined, played in or touched for `idleMs` is ended and erased as if
   * its host had ended the session. Returns how many it ended.
   */
  purgeIdleRooms(idleMs: number): number {
    const cutoff = this.clock() - idleMs;
    let count = 0;
    for (const room of [...this.rooms.values()]) {
      if (room.status !== "OPEN") continue;
      let last = room.createdAt;
      for (const member of room.members) last = Math.max(last, member.joinedAt);
      for (const row of [...this.matches.values(), ...this.gameMatches.values()]) {
        if (row.roomId === room.id) last = Math.max(last, row.updatedAt);
      }
      if (last < cutoff) {
        const closed = closePartyRoom(this.view(room), room.hostMemberId!);
        this.wipe(room.id, closed, room.members);
        count += 1;
      }
    }
    return count;
  }

  /**
   * The same rule as the database's scheduled purge (SL-6 for abandoned games):
   * a match in setup or playing that nobody touched for `idleMs` is cancelled
   * and its texts erased. Returns how many it cancelled.
   */
  purgeAbandonedMatches(idleMs: number): number {
    const cutoff = this.clock() - idleMs;
    let count = 0;
    for (const row of this.matches.values()) {
      if ((row.match.status === "SETUP" || row.match.status === "PLAYING") && row.updatedAt < cutoff) {
        row.match = {
          ...row.match,
          status: "CANCELLED",
          turn: null,
          slips: [],
          submissions: {},
          finishedAt: this.clock(),
        };
        row.version += 1;
        // updatedAt stays: it is when somebody last played (PR-8).
        count += 1;
      }
    }
    return count;
  }
}


