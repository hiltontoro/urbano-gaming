/** VIRTUAL: videogames. IN_PERSON: soccer, padel and other sports. Separate permissions; URBANO gives them. */
export type OrganizerKind = "VIRTUAL" | "IN_PERSON";
export const ORGANIZER_KINDS: readonly OrganizerKind[] = ["VIRTUAL", "IN_PERSON"];
export const isOrganizerKind = (value: unknown): value is OrganizerKind => value === "VIRTUAL" || value === "IN_PERSON";

export type EarlyRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "USED";
export interface EarlyRequest {
  requestId: string;
  gamingMemberId: string;
  kind: OrganizerKind;
  name: string;
  startsAt: string;
  status: EarlyRequestStatus;
  createdAt: string;
}

export class OrganizerInputError extends Error {}
