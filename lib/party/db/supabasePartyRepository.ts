import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import { RoomCodeRegistryCollisionError } from "../../rooms/types";
import type { ConfesionesMatch } from "../../confesiones/types";
import type { ImpostorMatch } from "../../impostor/types";
import type { PizarrazoMatch } from "../../pizarrazo/types";
import type { PuraPajaMatch } from "../../purapaja/types";
import type { SumazoMatch } from "../../sumazo/types";
import type { Match } from "../../papelitos/types";
import {
  PartyRoomError,
  memberNameKey,
  type ActiveMatchStatus,
  type PartyMember,
  type PartyRoom,
  type PartyRoomErrorCode,
  type PartyGame,
} from "../partyRoom";
import { assertStorableGameMatch, assertStorableMatch } from "./matchStorageRules";
import {
  MatchVersionConflictError,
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

interface PostgrestLikeError {
  code?: string;
  message?: string;
}

// Every named failure the migration's functions can raise. The message of a
// `raise exception 'X'` is exactly X, so matching is by equality, never by
// substring.
const NAMED_ERRORS: Record<string, PartyRoomErrorCode> = {
  PARTY_ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  PARTY_ROOM_CLOSED: "ROOM_CLOSED",
  PARTY_MATCH_IN_PROGRESS: "MATCH_IN_PROGRESS",
  PARTY_MATCH_ACTIVE: "MATCH_ACTIVE",
  PARTY_NAME_TAKEN: "NAME_TAKEN",
  PARTY_ROOM_FULL: "ROOM_FULL",
  PARTY_NOT_HOST: "NOT_HOST",
  PARTY_UNKNOWN_MEMBER: "UNKNOWN_MEMBER",
  PARTY_INVALID_MATCH_STATE: "INVALID_MATCH_STATE",
  PAPELITOS_MATCH_NOT_FOUND: "MATCH_NOT_FOUND",
  PAPELITOS_MATCH_CLOSED: "MATCH_CLOSED",
  PARTY_RECOVERY_INVALID: "RECOVERY_INVALID",
  PARTY_MATCH_NOT_FOUND: "MATCH_NOT_FOUND",
  PARTY_MATCH_CLOSED: "MATCH_CLOSED",
};

function translateError(error: PostgrestLikeError): Error | null {
  const message = error.message ?? "";
  if (error.code === "P0001") {
    if (message === "PAPELITOS_VERSION_CONFLICT" || message === "PARTY_VERSION_CONFLICT") {
      return new MatchVersionConflictError();
    }
    const code = NAMED_ERRORS[message];
    if (code) return new PartyRoomError(code);
    return null;
  }
  if (error.code === "23505") {
    if (message.includes("rooms_room_code_unique") || message.includes("party_rooms_room_code_unique")) {
      return new RoomCodeRegistryCollisionError();
    }
    if (message.includes("party_members_active_name_unique")) return new PartyRoomError("NAME_TAKEN");
    if (
      message.includes("papelitos_matches_one_active_per_room") ||
      message.includes("party_game_matches_one_active_per_room")
    ) {
      return new PartyRoomError("MATCH_ACTIVE");
    }
    return null;
  }
  if (error.code === "23514" && (message.includes("papelitos_matches_") || message.includes("party_game_matches_"))) {
    return new PartyRoomError("INVALID_MATCH_STATE", "refused by a storage constraint");
  }
  return null;
}

function fail(error: PostgrestLikeError): never {
  throw translateError(error) ?? error;
}

function mapMember(row: Record<string, unknown>): PartyMember {
  return {
    id: row.party_member_id as string,
    displayName: row.display_name as string,
    accountId: (row.gaming_member_id as string | null) ?? null,
    joinedAt: Date.parse(row.joined_at as string),
    removedAt: row.removed_at ? Date.parse(row.removed_at as string) : null,
  };
}

function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class SupabasePartyRepository implements PartyRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceKey: string) {
    // Same Next.js Data Cache workaround every Supabase repository here uses:
    // a cached read of a match would be a stale game.
    this.client = createClient(supabaseUrl, supabaseServiceKey, {
      global: {
        fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit),
      },
    });
  }

  // -- reads ---------------------------------------------------------------

  private async buildRoom(row: Record<string, unknown>): Promise<PartyRoom> {
    const roomId = row.party_room_id as string;
    const [members, latest, other] = await Promise.all([
      this.client
        .from("party_members")
        .select("party_member_id, display_name, gaming_member_id, joined_at, removed_at")
        .eq("party_room_id", roomId)
        .order("joined_at", { ascending: true })
        .order("party_member_id", { ascending: true }),
      this.client
        .from("papelitos_matches")
        .select("match_id, status")
        .eq("party_room_id", roomId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      this.client
        .from("party_game_matches")
        .select("match_id, game, status")
        .eq("party_room_id", roomId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    if (members.error) throw members.error;
    if (latest.error) throw latest.error;
    if (other.error) throw other.error;
    return {
      id: roomId,
      code: row.room_code as string,
      status: row.status as PartyRoom["status"],
      hostMemberId: (row.host_member_id as string | null) ?? null,
      members: (members.data ?? []).map(mapMember),
      // Creating a match of either game removes the last result of both.
      activeMatch: latest.data
        ? {
            id: latest.data.match_id as string,
            game: "PAPELITOS",
            status: latest.data.status as ActiveMatchStatus,
          }
        : other.data
          ? {
              id: other.data.match_id as string,
              game: other.data.game as PartyGame,
              status: other.data.status as ActiveMatchStatus,
            }
          : null,
      createdAt: Date.parse(row.created_at as string),
    };
  }

  async getRoom(roomId: string): Promise<PartyRoom | null> {
    const { data, error } = await this.client
      .from("party_rooms")
      .select("*")
      .eq("party_room_id", roomId)
      .maybeSingle();
    if (error) throw error;
    return data ? this.buildRoom(data) : null;
  }

  async getRoomByCode(roomCode: string): Promise<PartyRoom | null> {
    const { data, error } = await this.client
      .from("party_rooms")
      .select("*")
      .eq("room_code", roomCode)
      .maybeSingle();
    if (error) throw error;
    return data ? this.buildRoom(data) : null;
  }

  private async requireRoom(roomId: string): Promise<PartyRoom> {
    const room = await this.getRoom(roomId);
    if (!room) throw new PartyRoomError("ROOM_NOT_FOUND");
    return room;
  }

  async findMemberByTokenHash(tokenHash: string): Promise<TokenOwner | null> {
    const { data, error } = await this.client
      .from("party_members")
      .select("party_member_id, party_room_id")
      .eq("token_hash", tokenHash)
      .is("removed_at", null)
      .maybeSingle();
    if (error) throw error;
    return data
      ? { roomId: data.party_room_id as string, memberId: data.party_member_id as string }
      : null;
  }

  // -- room commands ---------------------------------------------------------

  async createRoom(input: {
    roomId: string;
    roomCode: string;
    memberId: string;
    displayName: string;
    accountId: string | null;
    tokenHash: string;
  }): Promise<PartyRoom> {
    const { error } = await this.client.rpc("create_party_room_atomically", {
      p_party_room_id: input.roomId,
      p_room_code: input.roomCode,
      p_member_id: input.memberId,
      p_display_name: input.displayName,
      p_display_name_key: memberNameKey(input.displayName),
      p_token_hash: input.tokenHash,
      p_gaming_member_id: input.accountId,
    });
    if (error) fail(error);
    return this.requireRoom(input.roomId);
  }

  async joinRoom(input: {
    roomCode: string;
    memberId: string;
    displayName: string;
    accountId: string | null;
    tokenHash: string;
  }): Promise<JoinResult> {
    const { data, error } = await this.client.rpc("join_party_room_atomically", {
      p_room_code: input.roomCode,
      p_member_id: input.memberId,
      p_display_name: input.displayName,
      p_display_name_key: memberNameKey(input.displayName),
      p_token_hash: input.tokenHash,
      p_gaming_member_id: input.accountId,
    });
    if (error) fail(error);
    const result = data as { partyRoomId: string; memberId: string; outcome: JoinResult["outcome"] };
    return {
      room: await this.requireRoom(result.partyRoomId),
      memberId: result.memberId,
      outcome: result.outcome,
    };
  }

  async issueSeatRecovery(
    roomId: string,
    actorMemberId: string,
    memberId: string,
    recoveryHash: string
  ): Promise<{ expiresAt: number }> {
    const { data, error } = await this.client.rpc("issue_party_seat_recovery_atomically", {
      p_party_room_id: roomId,
      p_actor_member_id: actorMemberId,
      p_member_id: memberId,
      p_recovery_hash: recoveryHash,
    });
    if (error) fail(error);
    return { expiresAt: Date.parse(data as string) };
  }

  async claimSeat(recoveryHash: string, tokenHash: string): Promise<TokenOwner> {
    const { data, error } = await this.client.rpc("claim_party_seat_atomically", {
      p_recovery_hash: recoveryHash,
      p_token_hash: tokenHash,
    });
    if (error) fail(error);
    const result = data as { partyRoomId: string; memberId: string };
    return { roomId: result.partyRoomId, memberId: result.memberId };
  }

  async removeMember(roomId: string, actorMemberId: string, memberId: string): Promise<PartyRoom> {
    const { error } = await this.client.rpc("remove_party_member_atomically", {
      p_party_room_id: roomId,
      p_actor_member_id: actorMemberId,
      p_member_id: memberId,
    });
    if (error) fail(error);
    return this.requireRoom(roomId);
  }

  async transferHost(roomId: string, actorMemberId: string, newHostMemberId: string): Promise<PartyRoom> {
    const { error } = await this.client.rpc("transfer_party_host_atomically", {
      p_party_room_id: roomId,
      p_actor_member_id: actorMemberId,
      p_new_host_member_id: newHostMemberId,
    });
    if (error) fail(error);
    return this.requireRoom(roomId);
  }

  async closeRoom(roomId: string, actorMemberId: string): Promise<PartyRoom> {
    const { error } = await this.client.rpc("close_party_room_atomically", {
      p_party_room_id: roomId,
      p_actor_member_id: actorMemberId,
    });
    if (error) fail(error);
    return this.requireRoom(roomId);
  }

  // -- match commands --------------------------------------------------------

  async createMatch(match: Match): Promise<StoredMatch> {
    assertStorableMatch(match, { id: match.id, roomId: match.roomId });
    const { error } = await this.client.rpc("create_papelitos_match_atomically", {
      p_match_id: match.id,
      p_party_room_id: match.roomId,
      p_state: match,
    });
    if (error) fail(error);
    return { match: roundTrip(match), version: 1 };
  }

  private mapStored(row: Record<string, unknown>): StoredMatch {
    return { match: row.state as Match, version: row.version as number };
  }

  async getMatch(matchId: string): Promise<StoredMatch | null> {
    const { data, error } = await this.client
      .from("papelitos_matches")
      .select("state, version")
      .eq("match_id", matchId)
      .maybeSingle();
    if (error) throw error;
    return data ? this.mapStored(data) : null;
  }

  async getLatestMatch(roomId: string): Promise<StoredMatch | null> {
    const { data, error } = await this.client
      .from("papelitos_matches")
      .select("state, version")
      .eq("party_room_id", roomId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? this.mapStored(data) : null;
  }

  async saveMatch(matchId: string, expectedVersion: number, next: Match): Promise<StoredMatch> {
    assertStorableMatch(next, { id: matchId, roomId: next.roomId });
    const { data, error } = await this.client.rpc("save_papelitos_match_atomically", {
      p_match_id: matchId,
      p_expected_version: expectedVersion,
      p_state: next,
    });
    if (error) fail(error);
    // One round trip per command: the function returns the new version and the
    // state is what the caller just sent, as the database stores it (JSON).
    return { match: roundTrip(next), version: data as number };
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

  private async createGameMatch<M extends { id: string; roomId: string; status: string }>(
    game: PartyGame,
    match: M,
    actorMemberId: string
  ): Promise<{ match: M; version: number }> {
    assertStorableGameMatch(match, { id: match.id, roomId: match.roomId });
    const { error } = await this.client.rpc("create_party_game_match_atomically", {
      p_match_id: match.id,
      p_party_room_id: match.roomId,
      p_actor_member_id: actorMemberId,
      p_game: game,
      p_state: match,
    });
    if (error) fail(error);
    return { match: roundTrip(match), version: 1 };
  }

  private async latestGameMatch<M>(game: PartyGame, roomId: string): Promise<{ match: M; version: number } | null> {
    const { data, error } = await this.client
      .from("party_game_matches")
      .select("state, version")
      .eq("party_room_id", roomId)
      .eq("game", game)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? { match: data.state as M, version: data.version as number } : null;
  }

  private async saveGameMatch<M extends { id: string; roomId: string; status: string }>(
    matchId: string,
    expectedVersion: number,
    next: M
  ): Promise<{ match: M; version: number }> {
    assertStorableGameMatch(next, { id: matchId, roomId: next.roomId });
    const { data, error } = await this.client.rpc("save_party_game_match_atomically", {
      p_match_id: matchId,
      p_expected_version: expectedVersion,
      p_state: next,
    });
    if (error) fail(error);
    return { match: roundTrip(next), version: data as number };
  }
}
