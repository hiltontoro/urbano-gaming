import { randomUUID } from "crypto";
import type { FifaPhotoStore, FifaRepository } from "./repository";
import {
  FifaCodeCollisionError,
  FifaRegistrationClosedError,
  FifaRequestNotFoundError,
  FifaTournamentFullError,
  FifaTournamentNotFoundError,
  type FifaDeadline,
  type FifaEntry,
  type FifaGamertag,
  type FifaReport,
  type FifaRequest,
  type FifaResult,
  type FifaTournamentRecord,
} from "./types";

type Stored = { record: FifaTournamentRecord; entries: FifaEntry[]; results: FifaResult[]; reports: FifaReport[]; requests: FifaRequest[] };

export class InMemoryFifaPhotoStore implements FifaPhotoStore {
  readonly files = new Map<string, Uint8Array>();
  async save(path: string, jpeg: Uint8Array) {
    this.files.set(path, jpeg);
  }
  async load(path: string) {
    return this.files.get(path) ?? null;
  }
  async remove(path: string) {
    this.files.delete(path);
  }
}

export class InMemoryFifaRepository implements FifaRepository {
  private tournaments = new Map<string, Stored>();

  private stored(tournamentId: string): Stored {
    const found = this.tournaments.get(tournamentId);
    if (!found) throw new FifaTournamentNotFoundError();
    return found;
  }

  async create(record: FifaTournamentRecord) {
    if ([...this.tournaments.values()].some((t) => t.record.code === record.code)) throw new FifaCodeCollisionError();
    this.tournaments.set(record.tournamentId, { record: { ...record }, entries: [], results: [], reports: [], requests: [] });
  }
  async getByCode(code: string) {
    const found = [...this.tournaments.values()].find((t) => t.record.code === code);
    return found ? { ...found.record } : null;
  }
  async listByHost(hostAuthUserId: string) {
    return [...this.tournaments.values()].filter((t) => t.record.hostAuthUserId === hostAuthUserId).map((t) => ({ ...t.record })).reverse();
  }
  async listOpen() {
    return [...this.tournaments.values()].filter((t) => !t.record.drawn && !t.record.cancelledAt).map((t) => ({ ...t.record })).reverse();
  }
  async listStanding() {
    return [...this.tournaments.values()].filter((t) => !t.record.cancelledAt).map((t) => ({ ...t.record })).reverse();
  }
  async cancel(input: { tournamentId: string; reason: string }) {
    const found = this.tournaments.get(input.tournamentId);
    if (!found || found.record.cancelledAt) return false;
    found.record.cancelledAt = new Date().toISOString();
    found.record.cancelReason = input.reason;
    found.record.version += 1;
    return true;
  }
  async listByMember(gamingMemberId: string) {
    return [...this.tournaments.values()].filter((t) => t.entries.some((e) => e.gamingMemberId === gamingMemberId)).map((t) => ({ ...t.record })).reverse();
  }
  async listEntries(tournamentId: string) {
    return this.stored(tournamentId).entries.map((e) => ({ ...e }));
  }
  async listResults(tournamentId: string) {
    return this.stored(tournamentId).results.map((r) => ({ ...r }));
  }

  private deadlines = new Map<string, Map<number, string>>();
  async listDeadlines(tournamentId: string): Promise<FifaDeadline[]> {
    return [...(this.deadlines.get(tournamentId) ?? [])].map(([round, dueOn]) => ({ round, dueOn }));
  }
  async saveDeadline(input: { tournamentId: string; round: number; dueOn: string | null }) {
    const rounds = this.deadlines.get(input.tournamentId) ?? new Map<number, string>();
    if (input.dueOn === null) rounds.delete(input.round);
    else rounds.set(input.round, input.dueOn);
    this.deadlines.set(input.tournamentId, rounds);
  }

  private gamertags = new Map<string, FifaGamertag>();
  async getGamertags(gamingMemberIds: string[]) {
    return new Map(gamingMemberIds.filter((id) => this.gamertags.has(id)).map((id) => [id, { ...this.gamertags.get(id)! }]));
  }
  async saveGamertag(gamingMemberId: string, gamertag: FifaGamertag) {
    this.gamertags.set(gamingMemberId, { ...gamertag });
  }
  async listReports(tournamentId: string) {
    return this.stored(tournamentId).reports.map((r) => ({ ...r }));
  }
  async saveReport(input: { tournamentId: string; version: number; report: FifaReport; confirm: boolean }) {
    const t = this.stored(input.tournamentId);
    if (t.record.version !== input.version) return false;
    const { report } = input;
    t.reports = t.reports.filter((r) => r.round !== report.round || r.match !== report.match || r.gamingMemberId !== report.gamingMemberId);
    t.reports.push({ ...report });
    if (input.confirm) {
      const { gamingMemberId: _who, opponentMemberId: _other, photoPath: _photo, ...result } = report;
      t.results = t.results.filter((r) => r.round !== result.round || r.match !== result.match);
      t.results.push(result);
    }
    t.record.version++;
    return true;
  }

  private enter(t: Stored, gamingMemberId: string, displayName: string) {
    t.entries.push({ gamingMemberId, displayName, registeredAt: new Date().toISOString(), drawPosition: null });
  }
  async join(input: { tournamentId: string; gamingMemberId: string; displayName: string }) {
    const t = this.stored(input.tournamentId);
    if (t.entries.some((e) => e.gamingMemberId === input.gamingMemberId)) return "REGISTERED" as const;
    const asked = t.requests.find((r) => r.gamingMemberId === input.gamingMemberId);
    if (asked) return asked.status;
    if (t.record.drawn) throw new FifaRegistrationClosedError();
    if (t.entries.length >= t.record.playerLimit) throw new FifaTournamentFullError();
    t.record.version++;
    if (t.record.entryMode === "APPROVAL") {
      t.requests.push({ requestId: randomUUID(), gamingMemberId: input.gamingMemberId, displayName: input.displayName, status: "PENDING" });
      return "PENDING" as const;
    }
    this.enter(t, input.gamingMemberId, input.displayName);
    return "REGISTERED" as const;
  }
  async listRequests(tournamentId: string) {
    return this.stored(tournamentId).requests.map((r) => ({ ...r }));
  }
  async listRequestsByMember(gamingMemberId: string) {
    return [...this.tournaments.values()]
      .flatMap((t) => t.requests.filter((r) => r.gamingMemberId === gamingMemberId).map((r) => ({ tournament: { ...t.record }, status: r.status })))
      .reverse();
  }
  async decideRequest(input: { tournamentId: string; requestId: string; accept: boolean }) {
    const t = this.stored(input.tournamentId);
    if (t.record.drawn) throw new FifaRegistrationClosedError();
    const asked = t.requests.find((r) => r.requestId === input.requestId);
    if (!asked) throw new FifaRequestNotFoundError();
    if (input.accept) {
      if (t.entries.length >= t.record.playerLimit) throw new FifaTournamentFullError();
      this.enter(t, asked.gamingMemberId, asked.displayName);
      t.requests = t.requests.filter((r) => r !== asked);
    } else {
      asked.status = "REJECTED";
    }
    t.record.version++;
  }
  async unregister(input: { tournamentId: string; gamingMemberId: string }) {
    const t = this.stored(input.tournamentId);
    if (t.record.drawn) throw new FifaRegistrationClosedError();
    t.entries = t.entries.filter((e) => e.gamingMemberId !== input.gamingMemberId);
    t.requests = t.requests.filter((r) => r.gamingMemberId !== input.gamingMemberId || r.status !== "PENDING");
    t.record.version++;
  }
  async saveDraw(input: { tournamentId: string; version: number; memberIds: string[] }) {
    const t = this.stored(input.tournamentId);
    if (t.record.version !== input.version || t.record.drawn) return false;
    for (const entry of t.entries) entry.drawPosition = input.memberIds.indexOf(entry.gamingMemberId) + 1;
    t.record.drawn = true;
    t.record.version++;
    return true;
  }
  async saveResult(input: { tournamentId: string; version: number; result: FifaResult }) {
    const t = this.stored(input.tournamentId);
    if (t.record.version !== input.version) return false;
    t.results = t.results.filter((r) => r.round !== input.result.round || r.match !== input.result.match);
    t.results.push({ ...input.result });
    t.record.version++;
    return true;
  }
}
