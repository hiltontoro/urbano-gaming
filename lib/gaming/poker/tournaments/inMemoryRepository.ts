import type { PokerTournamentRepository } from "./repository";
import {
  PokerTournamentCodeCollisionError,
  PokerTournamentFullError,
  PokerTournamentNotFoundError,
  PokerTournamentRegistrationClosedError,
  type PokerTournamentEntry,
  type PokerTournamentRecord,
  type PokerTournamentTableRecord,
} from "./types";

export class InMemoryPokerTournamentRepository implements PokerTournamentRepository {
  private tournaments = new Map<string, PokerTournamentRecord>();
  private entries = new Map<string, PokerTournamentEntry[]>();
  private tables = new Map<string, PokerTournamentTableRecord[]>();

  private find(tournamentId: string): PokerTournamentRecord {
    const tournament = this.tournaments.get(tournamentId);
    if (!tournament) throw new PokerTournamentNotFoundError();
    return tournament;
  }

  async create(record: PokerTournamentRecord) {
    if ([...this.tournaments.values()].some((t) => t.code === record.code)) throw new PokerTournamentCodeCollisionError();
    this.tournaments.set(record.tournamentId, { ...record });
    this.entries.set(record.tournamentId, []);
    this.tables.set(record.tournamentId, []);
  }
  async getByCode(code: string) {
    const found = [...this.tournaments.values()].find((t) => t.code === code);
    return found ? { ...found } : null;
  }
  async listByHost(hostAuthUserId: string) {
    return [...this.tournaments.values()].filter((t) => t.hostAuthUserId === hostAuthUserId).map((t) => ({ ...t })).reverse();
  }
  async listEntries(tournamentId: string) {
    return (this.entries.get(tournamentId) ?? []).map((e) => ({ ...e }));
  }
  async listTables(tournamentId: string) {
    return (this.tables.get(tournamentId) ?? []).map((t) => ({ ...t }));
  }
  async register(input: { tournamentId: string; gamingMemberId: string; displayName: string }) {
    const tournament = this.find(input.tournamentId);
    const entries = this.entries.get(input.tournamentId)!;
    if (entries.some((e) => e.gamingMemberId === input.gamingMemberId)) return;
    if (tournament.status !== "REGISTRATION") throw new PokerTournamentRegistrationClosedError();
    if (entries.length >= tournament.playerLimit) throw new PokerTournamentFullError();
    entries.push({
      gamingMemberId: input.gamingMemberId,
      displayName: input.displayName,
      registeredAt: new Date().toISOString(),
      tableNumber: null,
      eliminatedRound: null,
    });
  }
  async unregister(input: { tournamentId: string; gamingMemberId: string }) {
    if (this.find(input.tournamentId).status !== "REGISTRATION") throw new PokerTournamentRegistrationClosedError();
    this.entries.set(
      input.tournamentId,
      this.entries.get(input.tournamentId)!.filter((e) => e.gamingMemberId !== input.gamingMemberId)
    );
  }
  async claimSeating(input: { tournamentId: string; round: number; claimedAt: string; staleBefore: string }) {
    const tournament = this.find(input.tournamentId);
    if (tournament.currentRound !== input.round) return false;
    const stale =
      tournament.status === "SEATING" &&
      tournament.seatingClaimedAt !== null &&
      tournament.seatingClaimedAt < input.staleBefore;
    const free = tournament.status === (input.round === 0 ? "REGISTRATION" : "SEATED");
    if (!free && !stale) return false;
    tournament.status = "SEATING";
    tournament.seatingClaimedAt = input.claimedAt;
    return true;
  }
  async releaseSeating(tournamentId: string, claimedAt: string) {
    const tournament = this.find(tournamentId);
    if (tournament.status !== "SEATING" || tournament.seatingClaimedAt !== claimedAt) return;
    tournament.status = tournament.currentRound === 0 ? "REGISTRATION" : "SEATED";
    tournament.seatingClaimedAt = null;
  }
  async saveRound(input: Parameters<PokerTournamentRepository["saveRound"]>[0]) {
    const tournament = this.find(input.tournamentId);
    if (tournament.status !== "SEATING" || tournament.seatingClaimedAt !== input.claimedAt) return false;
    const entries = this.entries.get(input.tournamentId)!;
    for (const entry of entries) {
      if (!input.eliminatedMemberIds.includes(entry.gamingMemberId)) continue;
      entry.eliminatedRound = tournament.currentRound;
      entry.tableNumber = null;
    }
    for (const table of input.tables) {
      for (const entry of entries) if (table.gamingMemberIds.includes(entry.gamingMemberId)) entry.tableNumber = table.tableNumber;
    }
    this.tables.get(input.tournamentId)!.push(
      ...input.tables.map(({ round, tableNumber, pokerTableId, advanceCount }) => ({ round, tableNumber, pokerTableId, advanceCount }))
    );
    if (input.finished) {
      tournament.status = "FINISHED";
      tournament.winnerName = input.finished.winnerName;
    } else {
      tournament.status = "SEATED";
      tournament.currentRound = input.tables[0].round;
    }
    return true;
  }
}
