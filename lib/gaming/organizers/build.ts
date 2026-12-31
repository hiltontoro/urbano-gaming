import { SupabaseAuthorityRepository } from "../authority/db/supabaseAuthorityRepository";
import { SupabaseOrganizerRepository } from "./supabaseRepository";
import type { OrganizerRepository } from "./repository";

export const buildOrganizerRepo = (credentials: { url: string; serviceKey: string }): OrganizerRepository =>
  new SupabaseOrganizerRepository(credentials.url, credentials.serviceKey);

/** Whether this member is URBANO itself (active OPERATIONAL authority). */
export const isUrbanoMember = (credentials: { url: string; serviceKey: string }, gamingMemberId: string) => () =>
  new SupabaseAuthorityRepository(credentials.url, credentials.serviceKey).hasActiveAuthority(gamingMemberId, "OPERATIONAL");
