import type { FifaEntry, FifaGamertag, FifaReport, FifaResult, FifaTournamentRecord } from "./types";

/** The photos of final scores. Private: only the server reads and writes them. */
export interface FifaPhotoStore {
  save(path: string, jpeg: Uint8Array): Promise<void>;
  load(path: string): Promise<Uint8Array | null>;
  remove(path: string): Promise<void>;
}

export interface FifaRepository {
  /** FifaCodeCollisionError when the code is taken. */
  create(record: FifaTournamentRecord): Promise<void>;
  getByCode(code: string): Promise<FifaTournamentRecord | null>;
  listByHost(hostAuthUserId: string): Promise<FifaTournamentRecord[]>;
  /** Still taking names, newest first. */
  listOpen(): Promise<FifaTournamentRecord[]>;
  /** Those this member signed up for, newest first. */
  listByMember(gamingMemberId: string): Promise<FifaTournamentRecord[]>;
  /** In the order they signed up. */
  listEntries(tournamentId: string): Promise<FifaEntry[]>;
  listResults(tournamentId: string): Promise<FifaResult[]>;

  /** Atomic: already in stays in; otherwise FifaRegistrationClosedError after the draw, FifaTournamentFullError at the limit. */
  register(input: { tournamentId: string; gamingMemberId: string; displayName: string }): Promise<void>;
  /** Atomic: FifaRegistrationClosedError after the draw. Not being registered is not an error. */
  unregister(input: { tournamentId: string; gamingMemberId: string }): Promise<void>;
  /** Atomic. `memberIds` in draw order. false when the tournament is no longer at `version`. */
  saveDraw(input: { tournamentId: string; version: number; memberIds: string[] }): Promise<boolean>;
  getGamertags(gamingMemberIds: string[]): Promise<Map<string, FifaGamertag>>;
  saveGamertag(gamingMemberId: string, gamertag: FifaGamertag): Promise<void>;
  listReports(tournamentId: string): Promise<FifaReport[]>;
  /**
   * Atomic; replaces this member's report of the match and, with `confirm`, records that result in the same step.
   * false when the tournament is no longer at `version`.
   */
  saveReport(input: { tournamentId: string; version: number; report: FifaReport; confirm: boolean }): Promise<boolean>;
  /** Atomic; replaces the match's result. false when the tournament is no longer at `version`. */
  saveResult(input: { tournamentId: string; version: number; result: FifaResult }): Promise<boolean>;
}
