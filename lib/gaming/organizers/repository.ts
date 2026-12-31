import type { EarlyRequest, OrganizerKind } from "./types";

export interface OrganizerRepository {
  kindsOf(gamingMemberId: string): Promise<OrganizerKind[]>;
  listPermissions(): Promise<{ gamingMemberId: string; kind: OrganizerKind }[]>;
  /** Granting twice changes nothing. */
  grant(input: { gamingMemberId: string; kind: OrganizerKind; grantedBy: string }): Promise<void>;
  revoke(input: { gamingMemberId: string; kind: OrganizerKind }): Promise<void>;
  /** Replaces the member's pending request of that kind. */
  saveRequest(input: { gamingMemberId: string; kind: OrganizerKind; name: string; startsAt: string }): Promise<void>;
  /** Newest first. */
  listRequests(filter: { gamingMemberId?: string; status?: "PENDING" }): Promise<EarlyRequest[]>;
  /** false when it is no longer pending. */
  decideRequest(input: { requestId: string; accept: boolean; decidedBy: string }): Promise<boolean>;
  /** Atomic: spends one approved request that allows this start, and says which; null when there is none. */
  spendRequest(input: { gamingMemberId: string; kind: OrganizerKind; startsAt: string }): Promise<string | null>;
  /** Puts a spent request back, when what it was spent on could not be made. */
  restoreRequest(requestId: string): Promise<void>;
}
