import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { OrganizerRepository } from "./repository";
import type { EarlyRequest, OrganizerKind } from "./types";

const request = (row: Record<string, any>): EarlyRequest => ({
  requestId: row.request_id,
  gamingMemberId: row.gaming_member_id,
  kind: row.kind,
  name: row.name,
  startsAt: new Date(row.starts_at).toISOString(),
  status: row.status,
  createdAt: row.created_at,
});

export class SupabaseOrganizerRepository implements OrganizerRepository {
  private client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseServiceKey: string) {
    this.client = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false },
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
    });
  }

  async kindsOf(gamingMemberId: string) {
    const { data, error } = await this.client.from("organizer_permissions").select("kind").eq("gaming_member_id", gamingMemberId);
    if (error) throw new Error(`read organizer permissions failed: ${error.message}`);
    return (data ?? []).map((row) => row.kind as OrganizerKind);
  }

  async listPermissions() {
    const { data, error } = await this.client.from("organizer_permissions").select("gaming_member_id, kind").order("granted_at");
    if (error) throw new Error(`list organizer permissions failed: ${error.message}`);
    return (data ?? []).map((row) => ({ gamingMemberId: row.gaming_member_id as string, kind: row.kind as OrganizerKind }));
  }

  async grant(input: { gamingMemberId: string; kind: OrganizerKind; grantedBy: string }) {
    const { error } = await this.client.from("organizer_permissions").upsert(
      { gaming_member_id: input.gamingMemberId, kind: input.kind, granted_by_gaming_member_id: input.grantedBy },
      { onConflict: "gaming_member_id,kind", ignoreDuplicates: true }
    );
    if (error) throw new Error(`grant organizer permission failed: ${error.message}`);
  }

  async revoke(input: { gamingMemberId: string; kind: OrganizerKind }) {
    const { error } = await this.client.from("organizer_permissions").delete().eq("gaming_member_id", input.gamingMemberId).eq("kind", input.kind);
    if (error) throw new Error(`revoke organizer permission failed: ${error.message}`);
  }

  async saveRequest(input: { gamingMemberId: string; kind: OrganizerKind; name: string; startsAt: string }) {
    const removed = await this.client.from("organizer_early_requests").delete()
      .eq("gaming_member_id", input.gamingMemberId).eq("kind", input.kind).eq("status", "PENDING");
    if (removed.error) throw new Error(`replace early request failed: ${removed.error.message}`);
    const { error } = await this.client.from("organizer_early_requests")
      .insert({ gaming_member_id: input.gamingMemberId, kind: input.kind, name: input.name, starts_at: input.startsAt });
    if (error) throw new Error(`save early request failed: ${error.message}`);
  }

  async listRequests(filter: { gamingMemberId?: string; status?: "PENDING" }) {
    let query = this.client.from("organizer_early_requests").select("*").order("created_at", { ascending: false }).limit(200);
    if (filter.gamingMemberId) query = query.eq("gaming_member_id", filter.gamingMemberId);
    if (filter.status) query = query.eq("status", filter.status);
    const { data, error } = await query;
    if (error) throw new Error(`list early requests failed: ${error.message}`);
    return (data ?? []).map(request);
  }

  async decideRequest(input: { requestId: string; accept: boolean; decidedBy: string }) {
    const { data, error } = await this.client.from("organizer_early_requests")
      .update({ status: input.accept ? "APPROVED" : "REJECTED", decided_by_gaming_member_id: input.decidedBy, decided_at: new Date().toISOString() })
      .eq("request_id", input.requestId).eq("status", "PENDING").select("request_id");
    if (error) throw new Error(`decide early request failed: ${error.message}`);
    return (data ?? []).length === 1;
  }

  async spendRequest(input: { gamingMemberId: string; kind: OrganizerKind; startsAt: string }) {
    const found = await this.client.from("organizer_early_requests").select("request_id")
      .eq("gaming_member_id", input.gamingMemberId).eq("kind", input.kind).eq("status", "APPROVED").lte("starts_at", input.startsAt)
      .order("created_at").limit(5);
    if (found.error) throw new Error(`read early requests failed: ${found.error.message}`);
    for (const row of found.data ?? []) {
      // The condition on status makes this the atomic step: two creations cannot spend the same approval.
      const { data, error } = await this.client.from("organizer_early_requests").update({ status: "USED" })
        .eq("request_id", row.request_id).eq("status", "APPROVED").select("request_id");
      if (error) throw new Error(`spend early request failed: ${error.message}`);
      if ((data ?? []).length === 1) return row.request_id as string;
    }
    return null;
  }

  async restoreRequest(requestId: string) {
    const { error } = await this.client.from("organizer_early_requests").update({ status: "APPROVED" }).eq("request_id", requestId).eq("status", "USED");
    if (error) throw new Error(`restore early request failed: ${error.message}`);
  }
}
