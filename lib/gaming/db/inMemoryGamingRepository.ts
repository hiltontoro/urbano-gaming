import { randomUUID } from "crypto";
import type { GamingRepository } from "./gamingRepository";
import { GamingDisplayNameTakenError, type GamingMemberRecord } from "../types";
import { displayNameKey } from "../displayName";

/**
 * In-memory GamingRepository for behavioral tests — mirrors
 * lib/session/db/inMemorySessionRepository.ts's role: fast, dependency-
 * free, and independently authoritative for the same invariants the
 * real database enforces (idempotent create).
 */
export class InMemoryGamingRepository implements GamingRepository {
  private membersByAuthUserId = new Map<string, GamingMemberRecord>();

  async resolveGamingMemberByAuthUserId(
    authUserId: string
  ): Promise<GamingMemberRecord | null> {
    return this.membersByAuthUserId.get(authUserId) ?? null;
  }

  // Any other member with the name counts, so it answers for whoever holds the name's key as well as for a repeat without one.
  async isDisplayNameShared(member: GamingMemberRecord): Promise<boolean> {
    const key = displayNameKey(member.displayName);
    return [...this.membersByAuthUserId.values()].some(
      (other) => other.gamingMemberId !== member.gamingMemberId && displayNameKey(other.displayName) === key
    );
  }

  async createGamingMember(
    authUserId: string,
    displayName: string
  ): Promise<GamingMemberRecord> {
    // Idempotent under retry/concurrency for the same authUserId,
    // mirroring create_gaming_member_atomically's ON CONFLICT DO
    // NOTHING + re-select: an existing row always wins, never
    // overwritten by a later displayName.
    const existing = this.membersByAuthUserId.get(authUserId);
    if (existing) {
      return existing;
    }

    // One account per visible name, as the database enforces it.
    const key = displayNameKey(displayName);
    if ([...this.membersByAuthUserId.values()].some((other) => displayNameKey(other.displayName) === key)) {
      throw new GamingDisplayNameTakenError();
    }

    const record: GamingMemberRecord = {
      gamingMemberId: randomUUID(),
      authUserId,
      displayName,
      createdAt: new Date().toISOString(),
    };

    this.membersByAuthUserId.set(authUserId, record);
    return record;
  }
}
