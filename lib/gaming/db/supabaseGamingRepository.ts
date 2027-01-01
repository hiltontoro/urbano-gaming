import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { GamingRepository } from "./gamingRepository";
import type { GamingMemberRecord } from "../types";
import {
  EmptyGamingDisplayNameError,
  GamingDisplayNameTakenError,
  GamingDisplayNameTooLongError,
} from "../types";
import { displayNameKey, isDisplayNameTaken } from "../displayName";

/**
 * Supabase-backed GamingRepository. Always constructed with the
 * service_role key, exactly like SupabaseSessionRepository — this
 * table is reached only through the server, never directly from the
 * browser (see 0045's migration comment on the local/production RLS
 * divergence).
 */
export class SupabaseGamingRepository implements GamingRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceKey: string) {
    // no-store: the profile is read live on every request, never from Next's data cache.
    this.client = createClient(supabaseUrl, supabaseServiceKey, {
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" } as RequestInit) },
    });
  }

  async resolveGamingMemberByAuthUserId(
    authUserId: string
  ): Promise<GamingMemberRecord | null> {
    const { data, error } = await this.client
      .from("gaming_members")
      .select("*")
      .eq("auth_user_id", authUserId)
      .maybeSingle();

    if (error) throw error;
    if (!data) return null;

    return {
      gamingMemberId: data.gaming_member_id,
      authUserId: data.auth_user_id,
      displayName: data.display_name,
      createdAt: data.created_at,
      ...(data.display_name_key === null ? { holdsNoNameKey: true } : {}),
    };
  }

  async isDisplayNameShared(member: GamingMemberRecord): Promise<boolean> {
    const key = displayNameKey(member.displayName);
    const holder = await this.client.from("gaming_members").select("gaming_member_id").eq("display_name_key", key).maybeSingle();
    if (holder.error) throw holder.error;
    if (holder.data && holder.data.gaming_member_id !== member.gamingMemberId) return true;
    // The holder is this member, or nobody: the others that can still have the name are old repeats without a key.
    const rest = await this.client.from("gaming_members").select("display_name").is("display_name_key", null)
      .neq("gaming_member_id", member.gamingMemberId);
    if (rest.error) throw rest.error;
    return !!rest.data?.some((row) => displayNameKey(row.display_name) === key);
  }

  async createGamingMember(
    authUserId: string,
    displayName: string
  ): Promise<GamingMemberRecord> {
    const { data, error } = await this.client.rpc(
      "create_gaming_member_atomically",
      {
        p_auth_user_id: authUserId,
        p_display_name: displayName,
      }
    );

    if (error) {
      if (isDisplayNameTaken(error)) throw new GamingDisplayNameTakenError();
      // The database's own refusal of a name with nothing to see, or one that turns the text around (20261224120000).
      if (error.code === "23514" && error.message.includes("DISPLAY_NAME_INVALID")) {
        throw new EmptyGamingDisplayNameError();
      }

      // gaming_members_display_name_length_check (0045) is the schema-
      // level backstop to createGamingMember.ts's own validation — only
      // reachable if a caller ever bypasses that validation directly
      // against this repository.
      if (
        error.code === "23514" &&
        error.message.includes("gaming_members_display_name_length_check")
      ) {
        const trimmed = displayName.trim();
        throw trimmed.length === 0
          ? new EmptyGamingDisplayNameError()
          : new GamingDisplayNameTooLongError();
      }

      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;

    return {
      gamingMemberId: row.gaming_member_id,
      authUserId: row.auth_user_id,
      displayName: row.display_name,
      createdAt: row.created_at,
    };
  }
}
