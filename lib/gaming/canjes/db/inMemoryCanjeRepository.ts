import { randomUUID } from "node:crypto";

import { CANJE_REFUSALS, CanjeError, type CanjeRedemption, type StaffRecord } from "../types";
import type { CanjeRepository } from "./canjeRepository";

/** What the in-memory twin asks of the prize storage behind it: the same facts the database functions read and write. */
export interface CanjeLedger {
  isOperator(gamingMemberId: string): boolean;
  venueExists(venueId: string): boolean;
  memberByEmail(email: string): string | null;
  activation(venueActivationId: string): { venueId: string; started: boolean; cancelled: boolean; maxLevel: number; hasPredictions: boolean } | null;
  writePrizes(venueActivationId: string, labels: string[]): void;
  prize(prizeQualificationId: string): {
    venueId: string;
    gamingMemberId: string;
    raffleEntry: boolean;
    redeemedAt: string | null;
    supersededAt: string | null;
    fulfilled: boolean;
    held: boolean;
  } | null;
  markRedeemed(prizeQualificationId: string, byGamingMemberId: string, at: string): void;
}

const refuse = (code: keyof typeof CANJE_REFUSALS) => new CanjeError(CANJE_REFUSALS[code]![0], CANJE_REFUSALS[code]![1]);

export class InMemoryCanjeRepository implements CanjeRepository {
  private staff: Array<StaffRecord & { revokedAt: string | null }> = [];
  private venuePrizes = new Map<string, string[]>();

  constructor(private readonly ledger: CanjeLedger, private readonly now: () => number = Date.now) {}

  private active(venueId: string, gamingMemberId: string) {
    return this.staff.find((s) => s.venueId === venueId && s.gamingMemberId === gamingMemberId && s.revokedAt === null);
  }

  async isOperator(gamingMemberId: string) {
    return this.ledger.isOperator(gamingMemberId);
  }

  async listActiveStaffForMember(gamingMemberId: string) {
    return this.staff.filter((s) => s.gamingMemberId === gamingMemberId && s.revokedAt === null);
  }

  async listActiveStaffForVenues(venueIds: string[]) {
    return this.staff.filter((s) => venueIds.includes(s.venueId) && s.revokedAt === null);
  }

  async grantStaff(actorId: string, venueId: string, email: string) {
    if (!this.ledger.isOperator(actorId)) throw refuse("CANJE_NOT_ALLOWED");
    if (!this.ledger.venueExists(venueId)) throw refuse("CANJE_VENUE_NOT_FOUND");
    const member = this.ledger.memberByEmail(email.trim().toLowerCase());
    if (!member) throw refuse("CANJE_ACCOUNT_NOT_FOUND");
    const existing = this.active(venueId, member);
    if (existing) return existing.staffId;
    const staffId = randomUUID();
    this.staff.push({ staffId, venueId, gamingMemberId: member, grantedAt: new Date(this.now()).toISOString(), revokedAt: null });
    return staffId;
  }

  async revokeStaff(_actorId: string, venueId: string, staffId: string) {
    const found = this.staff.find((s) => s.staffId === staffId && s.venueId === venueId && s.revokedAt === null);
    if (found) found.revokedAt = new Date(this.now()).toISOString();
  }

  async listVenuePrizes(venueIds: string[]) {
    return venueIds.flatMap((venueId) => (this.venuePrizes.get(venueId) ?? []).map((prizeLabel, index) => ({ venueId, ladderLevel: index + 1, prizeLabel })));
  }

  async setVenuePrizes(venueId: string, labels: string[]) {
    this.venuePrizes.set(venueId, [...labels]);
  }

  async setActivationPrizes(actorId: string, venueActivationId: string, labels: string[]) {
    const activation = this.ledger.activation(venueActivationId);
    if (!activation) throw refuse("CANJE_MATCH_NOT_FOUND");
    if (!this.ledger.isOperator(actorId) && !this.active(activation.venueId, actorId)) throw refuse("CANJE_NOT_ALLOWED");
    if (activation.cancelled || activation.started) throw refuse("CANJE_MATCH_CLOSED");
    if (activation.hasPredictions) throw refuse("OFFER_FROZEN");
    if (labels.length < 1 || labels.length > activation.maxLevel || labels.some((l) => !l.trim() || [...l.trim()].length > 80)) throw refuse("CANJE_PRIZES_INVALID");
    this.ledger.writePrizes(venueActivationId, labels.map((l) => l.trim()));
  }

  async activationsWithPredictions(venueActivationIds: string[]) {
    return new Set(venueActivationIds.filter((id) => this.ledger.activation(id)?.hasPredictions));
  }

  async redeem(actorId: string, prizeQualificationId: string): Promise<CanjeRedemption> {
    const prize = this.ledger.prize(prizeQualificationId);
    if (!prize || (!this.ledger.isOperator(actorId) && !this.active(prize.venueId, actorId))) throw refuse("CANJE_NOT_ALLOWED");
    if (prize.raffleEntry) return { outcome: "REFUSED", redeemedAt: null, refusal: "RAFFLE_ENTRY" };
    if (prize.redeemedAt) return { outcome: "ALREADY_REDEEMED", redeemedAt: prize.redeemedAt, refusal: null };
    const refusal = prize.gamingMemberId === actorId ? "OWN_PRIZE" : prize.supersededAt ? "SUPERSEDED" : prize.fulfilled ? "FULFILLED" : prize.held ? "HELD" : null;
    if (refusal) return { outcome: "REFUSED", redeemedAt: null, refusal };
    const at = new Date(this.now()).toISOString();
    this.ledger.markRedeemed(prizeQualificationId, actorId, at);
    return { outcome: "REDEEMED", redeemedAt: at, refusal: null };
  }
}
