import type { CanjeRedemption, StaffRecord } from "../types";

/** What the portal stores of its own. Prizes, matches and winners are read from the predictions repository. */
export interface CanjeRepository {
  /** URBANO itself: it may work every business. */
  isOperator(gamingMemberId: string): Promise<boolean>;
  listActiveStaffForMember(gamingMemberId: string): Promise<StaffRecord[]>;
  listActiveStaffForVenues(venueIds: string[]): Promise<StaffRecord[]>;
  /** Returns the staff id; giving an access that is already active changes nothing. */
  grantStaff(actorId: string, venueId: string, email: string): Promise<string>;
  revokeStaff(actorId: string, venueId: string, staffId: string): Promise<void>;
  listVenuePrizes(venueIds: string[]): Promise<Array<{ venueId: string; ladderLevel: number; prizeLabel: string }>>;
  setVenuePrizes(venueId: string, labels: string[]): Promise<void>;
  setActivationPrizes(actorId: string, venueActivationId: string, labels: string[]): Promise<void>;
  /** Of these activations, the ones that already have a participation. */
  activationsWithPredictions(venueActivationIds: string[]): Promise<Set<string>>;
  redeem(actorId: string, prizeQualificationId: string): Promise<CanjeRedemption>;
}
