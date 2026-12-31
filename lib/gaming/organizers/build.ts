import { SupabaseOrganizerRepository } from "./supabaseRepository";
import type { OrganizerRepository } from "./repository";

export const buildOrganizerRepo = (credentials: { url: string; serviceKey: string }): OrganizerRepository =>
  new SupabaseOrganizerRepository(credentials.url, credentials.serviceKey);
