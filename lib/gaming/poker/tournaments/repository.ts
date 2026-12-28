import type { PokerTournamentEntry, PokerTournamentRecord, PokerTournamentTableRecord } from "./types";

export interface PokerTournamentRepository {
  /** PokerTournamentCodeCollisionError when the code is taken. */
  create(record: PokerTournamentRecord): Promise<void>;
  getByCode(code: string): Promise<PokerTournamentRecord | null>;
  listByHost(hostAuthUserId: string): Promise<PokerTournamentRecord[]>;
  /** In the order they signed up. */
  listEntries(tournamentId: string): Promise<PokerTournamentEntry[]>;
  listTables(tournamentId: string): Promise<PokerTournamentTableRecord[]>;

  /**
   * Atomic, under a lock on the tournament: a member who is already in stays in (nothing changes); otherwise
   * PokerTournamentRegistrationClosedError once seating has begun, PokerTournamentFullError at the limit.
   */
  register(input: { tournamentId: string; gamingMemberId: string; displayName: string }): Promise<void>;
  /** Atomic: PokerTournamentRegistrationClosedError once seating has begun. Not being registered is not an error. */
  unregister(input: { tournamentId: string; gamingMemberId: string }): Promise<void>;

  /**
   * One request at a time draws a round's tables. The first draw claims a tournament in REGISTRATION (and registration closes);
   * the next ones claim it SEATED at `round`, the round that has just been played. It becomes SEATING. A claim older than
   * `staleBefore` (a request that died half way) may be taken over. false when somebody else holds it or the round moved on.
   */
  claimSeating(input: { tournamentId: string; round: number; claimedAt: string; staleBefore: string }): Promise<boolean>;
  /** Gives the claim back: to REGISTRATION before the first round, to SEATED after it. */
  releaseSeating(tournamentId: string, claimedAt: string): Promise<void>;
  /**
   * Atomic, only for the claim's holder. Those in `eliminatedMemberIds` are out in the round just played. With `tables`, they are
   * the next round's and the tournament is SEATED; with `finished`, it is over.
   */
  saveRound(input: {
    tournamentId: string;
    claimedAt: string;
    tables: Array<PokerTournamentTableRecord & { gamingMemberIds: string[] }>;
    eliminatedMemberIds: string[];
    finished?: { winnerName: string | null };
  }): Promise<boolean>;
}
