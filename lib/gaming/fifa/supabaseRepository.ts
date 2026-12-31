import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { FifaPhotoStore, FifaRepository } from "./repository";
import {
  FifaCodeCollisionError,
  FifaRegistrationClosedError,
  FifaRequestNotFoundError,
  FifaTournamentFullError,
  FifaTournamentNotFoundError,
  type FifaDeadline,
  type FifaGamertag,
  type FifaReport,
  type FifaRequestStatus,
  type FifaResult,
  type FifaTournamentRecord,
} from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
function toRecord(row: any): FifaTournamentRecord {
  return {
    tournamentId: row.tournament_id,
    code: row.code,
    hostAuthUserId: row.host_auth_user_id,
    name: row.name,
    playerLimit: row.player_limit,
    entryMode: row.entry_mode === "APPROVAL" ? "APPROVAL" : "DIRECT",
    drawn: row.drawn,
    version: row.version,
    createdAt: row.created_at,
    startsAt: row.starts_at ? new Date(row.starts_at).toISOString() : null,
    cancelledAt: row.cancelled_at ?? null,
    cancelReason: row.cancel_reason ?? null,
  };
}

function known(message: string): Error | null {
  if (message.includes("FIFA_TOURNAMENT_NOT_FOUND")) return new FifaTournamentNotFoundError();
  if (message.includes("FIFA_TOURNAMENT_FULL")) return new FifaTournamentFullError();
  if (message.includes("FIFA_TOURNAMENT_CLOSED")) return new FifaRegistrationClosedError();
  if (message.includes("FIFA_REQUEST_NOT_FOUND")) return new FifaRequestNotFoundError();
  return null;
}

/** Server only (service role). The tables are in 20261231140000_fifa_tournaments.sql. */
export class SupabaseFifaRepository implements FifaRepository {
  private client: SupabaseClient;
  constructor(url: string, serviceKey: string) {
    this.client = createClient(url, serviceKey, { auth: { persistSession: false } });
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<any> {
    const { data, error } = await this.client.rpc(name, args);
    if (error) throw known(error.message) ?? new Error(`${name} failed: ${error.message}`);
    return data;
  }

  async create(record: FifaTournamentRecord) {
    const { error } = await this.client.from("fifa_tournaments").insert({
      tournament_id: record.tournamentId,
      code: record.code,
      host_auth_user_id: record.hostAuthUserId,
      name: record.name,
      player_limit: record.playerLimit,
      entry_mode: record.entryMode,
      starts_at: record.startsAt,
    });
    if (error?.code === "23505") throw new FifaCodeCollisionError();
    if (error) throw new Error(`create fifa tournament failed: ${error.message}`);
  }

  async getByCode(code: string) {
    const { data, error } = await this.client.from("fifa_tournaments").select("*").eq("code", code).maybeSingle();
    if (error) throw new Error(`read fifa tournament failed: ${error.message}`);
    return data ? toRecord(data) : null;
  }

  async listByHost(hostAuthUserId: string) {
    const { data, error } = await this.client
      .from("fifa_tournaments")
      .select("*")
      .eq("host_auth_user_id", hostAuthUserId)
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) throw new Error(`list fifa tournaments failed: ${error.message}`);
    return (data ?? []).map(toRecord);
  }

  async listOpen() {
    const { data, error } = await this.client
      .from("fifa_tournaments")
      .select("*")
      .eq("drawn", false)
      .is("cancelled_at", null)
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) throw new Error(`list open fifa tournaments failed: ${error.message}`);
    return (data ?? []).map(toRecord);
  }

  async listStanding() {
    const { data, error } = await this.client.from("fifa_tournaments").select("*").is("cancelled_at", null).order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error(`list standing fifa tournaments failed: ${error.message}`);
    return (data ?? []).map(toRecord);
  }

  async cancel(input: { tournamentId: string; reason: string }) {
    // The version moves too, so a draw or a score decided just before is refused. Another write in between only makes it try again.
    for (let attempt = 0; attempt < 3; attempt++) {
      const found = await this.client.from("fifa_tournaments").select("version").eq("tournament_id", input.tournamentId).is("cancelled_at", null).maybeSingle();
      if (found.error) throw new Error(`read fifa tournament failed: ${found.error.message}`);
      if (!found.data) return false;
      const { data, error } = await this.client.from("fifa_tournaments")
        .update({ cancelled_at: new Date().toISOString(), cancel_reason: input.reason, version: found.data.version + 1 })
        .eq("tournament_id", input.tournamentId).eq("version", found.data.version).select("tournament_id");
      if (error) throw new Error(`cancel fifa tournament failed: ${error.message}`);
      if ((data ?? []).length === 1) return true;
    }
    throw new Error("cancel fifa tournament failed: it kept changing");
  }

  async listByMember(gamingMemberId: string) {
    const { data, error } = await this.client
      .from("fifa_tournament_entries")
      .select("fifa_tournaments(*)")
      .eq("gaming_member_id", gamingMemberId)
      .order("registered_at", { ascending: false })
      .limit(20);
    if (error) throw new Error(`list joined fifa tournaments failed: ${error.message}`);
    return (data ?? []).map((row: any) => toRecord(row.fifa_tournaments));
  }

  async listEntries(tournamentId: string) {
    const { data, error } = await this.client
      .from("fifa_tournament_entries")
      .select("gaming_member_id, display_name, registered_at, draw_position")
      .eq("tournament_id", tournamentId)
      .order("registered_at", { ascending: true });
    if (error) throw new Error(`list fifa entries failed: ${error.message}`);
    return (data ?? []).map((row: any) => ({
      gamingMemberId: row.gaming_member_id,
      displayName: row.display_name,
      registeredAt: row.registered_at,
      drawPosition: row.draw_position,
    }));
  }

  async listResults(tournamentId: string): Promise<FifaResult[]> {
    const { data, error } = await this.client
      .from("fifa_tournament_results")
      .select("round, match_number, goals_a, goals_b, penalties_a, penalties_b")
      .eq("tournament_id", tournamentId);
    if (error) throw new Error(`list fifa results failed: ${error.message}`);
    return (data ?? []).map((row: any) => ({
      round: row.round,
      match: row.match_number,
      goalsA: row.goals_a,
      goalsB: row.goals_b,
      penaltiesA: row.penalties_a,
      penaltiesB: row.penalties_b,
    }));
  }

  async listDeadlines(tournamentId: string): Promise<FifaDeadline[]> {
    const { data, error } = await this.client.from("fifa_round_deadlines").select("round, due_on").eq("tournament_id", tournamentId);
    if (error) throw new Error(`list fifa deadlines failed: ${error.message}`);
    return (data ?? []).map((row: any) => ({ round: row.round, dueOn: row.due_on }));
  }
  async saveDeadline(input: { tournamentId: string; round: number; dueOn: string | null }) {
    const table = this.client.from("fifa_round_deadlines");
    const { error } =
      input.dueOn === null
        ? await table.delete().eq("tournament_id", input.tournamentId).eq("round", input.round)
        : await table.upsert({ tournament_id: input.tournamentId, round: input.round, due_on: input.dueOn });
    if (error) throw new Error(`save fifa deadline failed: ${error.message}`);
  }

  async getGamertags(gamingMemberIds: string[]) {
    const found = new Map<string, FifaGamertag>();
    if (!gamingMemberIds.length) return found;
    const { data, error } = await this.client.from("fifa_gamertags").select("*").in("gaming_member_id", gamingMemberIds);
    if (error) throw new Error(`read gamertags failed: ${error.message}`);
    for (const row of data ?? []) found.set(row.gaming_member_id, { platform: row.platform, gamertag: row.gamertag });
    return found;
  }
  async saveGamertag(gamingMemberId: string, gamertag: FifaGamertag) {
    const { error } = await this.client
      .from("fifa_gamertags")
      .upsert({ gaming_member_id: gamingMemberId, ...gamertag, updated_at: new Date().toISOString() });
    if (error) throw new Error(`save gamertag failed: ${error.message}`);
  }
  async listReports(tournamentId: string): Promise<FifaReport[]> {
    const { data, error } = await this.client.from("fifa_tournament_reports").select("*").eq("tournament_id", tournamentId);
    if (error) throw new Error(`list fifa reports failed: ${error.message}`);
    return (data ?? []).map((row: any) => ({
      round: row.round,
      match: row.match_number,
      gamingMemberId: row.gaming_member_id,
      opponentMemberId: row.opponent_member_id,
      goalsA: row.goals_a,
      goalsB: row.goals_b,
      penaltiesA: row.penalties_a,
      penaltiesB: row.penalties_b,
      photoPath: row.photo_path,
    }));
  }
  async saveReport(input: { tournamentId: string; version: number; report: FifaReport; confirm: boolean }) {
    const { report } = input;
    return (await this.rpc("save_fifa_report", {
      p_tournament_id: input.tournamentId,
      p_version: input.version,
      p_round: report.round,
      p_match: report.match,
      p_gaming_member_id: report.gamingMemberId,
      p_opponent_member_id: report.opponentMemberId,
      p_goals_a: report.goalsA,
      p_goals_b: report.goalsB,
      p_penalties_a: report.penaltiesA,
      p_penalties_b: report.penaltiesB,
      p_photo_path: report.photoPath,
      p_confirm: input.confirm,
    })) === true;
  }

  async join(input: { tournamentId: string; gamingMemberId: string; displayName: string }) {
    return (await this.rpc("join_fifa_tournament", {
      p_tournament_id: input.tournamentId,
      p_gaming_member_id: input.gamingMemberId,
      p_display_name: input.displayName,
    })) as "REGISTERED" | FifaRequestStatus;
  }
  async listRequests(tournamentId: string) {
    const { data, error } = await this.client
      .from("fifa_tournament_requests")
      .select("request_id, gaming_member_id, display_name, status")
      .eq("tournament_id", tournamentId)
      .order("requested_at", { ascending: true });
    if (error) throw new Error(`list fifa requests failed: ${error.message}`);
    return (data ?? []).map((row: any) => ({
      requestId: row.request_id,
      gamingMemberId: row.gaming_member_id,
      displayName: row.display_name,
      status: row.status as FifaRequestStatus,
    }));
  }
  async listRequestsByMember(gamingMemberId: string) {
    const { data, error } = await this.client
      .from("fifa_tournament_requests")
      .select("status, fifa_tournaments(*)")
      .eq("gaming_member_id", gamingMemberId)
      .order("requested_at", { ascending: false })
      .limit(20);
    if (error) throw new Error(`list requested fifa tournaments failed: ${error.message}`);
    return (data ?? []).map((row: any) => ({ tournament: toRecord(row.fifa_tournaments), status: row.status as FifaRequestStatus }));
  }
  async decideRequest(input: { tournamentId: string; requestId: string; accept: boolean }) {
    await this.rpc("decide_fifa_request", { p_tournament_id: input.tournamentId, p_request_id: input.requestId, p_accept: input.accept });
  }
  async unregister(input: { tournamentId: string; gamingMemberId: string }) {
    await this.rpc("unregister_fifa_tournament", { p_tournament_id: input.tournamentId, p_gaming_member_id: input.gamingMemberId });
  }
  async saveDraw(input: { tournamentId: string; version: number; memberIds: string[] }) {
    return (await this.rpc("draw_fifa_tournament", {
      p_tournament_id: input.tournamentId,
      p_version: input.version,
      p_member_ids: input.memberIds,
    })) === true;
  }
  async saveResult(input: { tournamentId: string; version: number; result: FifaResult }) {
    const { result } = input;
    return (await this.rpc("save_fifa_result", {
      p_tournament_id: input.tournamentId,
      p_version: input.version,
      p_round: result.round,
      p_match: result.match,
      p_goals_a: result.goalsA,
      p_goals_b: result.goalsB,
      p_penalties_a: result.penaltiesA,
      p_penalties_b: result.penaltiesB,
    })) === true;
  }
}

/** Kept in the database (base64 over the wire), where a scheduled job deletes them 30 days after the tournament. */
export class SupabaseFifaPhotoStore implements FifaPhotoStore {
  private client: SupabaseClient;
  constructor(url: string, serviceKey: string) {
    this.client = createClient(url, serviceKey, { auth: { persistSession: false } });
  }
  async save(path: string, jpeg: Uint8Array) {
    const { error } = await this.client.rpc("save_fifa_photo", { p_path: path, p_data: Buffer.from(jpeg).toString("base64") });
    if (error) throw new Error(`save fifa photo failed: ${error.message}`);
  }
  async load(path: string) {
    const { data, error } = await this.client.rpc("read_fifa_photo", { p_path: path });
    if (error) throw new Error(`read fifa photo failed: ${error.message}`);
    return typeof data === "string" ? new Uint8Array(Buffer.from(data, "base64")) : null;
  }
  async remove(path: string) {
    const { error } = await this.client.from("fifa_report_photos").delete().eq("photo_path", path);
    if (error) throw new Error(`remove fifa photo failed: ${error.message}`);
  }
}
