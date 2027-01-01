import { SupabaseAuthorityRepository } from "../authority/db/supabaseAuthorityRepository";
import { SupabaseOrganizerRepository } from "./supabaseRepository";
import type { OrganizerRepository } from "./repository";

export const buildOrganizerRepo = (credentials: { url: string; serviceKey: string }): OrganizerRepository =>
  new SupabaseOrganizerRepository(credentials.url, credentials.serviceKey);

/** Whether this member is URBANO itself (active OPERATIONAL authority). */
export const isUrbanoMember = (credentials: { url: string; serviceKey: string }, gamingMemberId: string) => () =>
  new SupabaseAuthorityRepository(credentials.url, credentials.serviceKey).hasActiveAuthority(gamingMemberId, "OPERATIONAL");

/** What the administration account is told where it would join a team or a tournament: it runs things and does not play. */
export const OPERATOR_DOES_NOT_PLAY = "The administration account does not play in tournaments.";

/**
 * Whether a joining action must be refused because the caller is URBANO itself. A lookup that fails lets the action go on: this keeps
 * the owner's two accounts apart, it is not what protects anybody else's data.
 */
export const operatorMayNotPlay = (credentials: { url: string; serviceKey: string }, gamingMemberId: string): Promise<boolean> =>
  Promise.resolve()
    .then(isUrbanoMember(credentials, gamingMemberId))
    .then((operator) => operator === true, () => false);
