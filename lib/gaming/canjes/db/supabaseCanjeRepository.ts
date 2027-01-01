import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { CANJE_REFUSALS, CanjeError, type CanjeRedemption, type StaffRecord } from "../types";
import type { CanjeRepository } from "./canjeRepository";

function translate(error: { message?: string }): never {
  const code = Object.keys(CANJE_REFUSALS).find((key) => String(error.message ?? "").includes(key));
  if (code) throw new CanjeError(CANJE_REFUSALS[code]![0], CANJE_REFUSALS[code]![1]);
  throw error;
}

const staffOf = (row: Record<string, unknown>): StaffRecord => ({
  staffId: String(row.staff_id),
  venueId: String(row.venue_id),
  gamingMemberId: String(row.gaming_member_id),
  grantedAt: String(row.granted_at),
});

export class SupabaseCanjeRepository implements CanjeRepository {
  private client: SupabaseClient;

  constructor(url: string, serviceKey: string) {
    this.client = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      // never answer from Next's fetch cache: an access that was just removed must be seen as removed
      global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
    });
  }

  async isOperator(gamingMemberId: string) {
    const { data, error } = await this.client.rpc("canje_is_operator", { p_member: gamingMemberId });
    if (error) translate(error);
    return data === true;
  }

  async listActiveStaffForMember(gamingMemberId: string) {
    const { data, error } = await this.client.from("canje_venue_staff").select("*").eq("gaming_member_id", gamingMemberId).is("revoked_at", null);
    if (error) translate(error);
    return (data ?? []).map(staffOf);
  }

  async listActiveStaffForVenues(venueIds: string[]) {
    if (venueIds.length === 0) return [];
    const { data, error } = await this.client.from("canje_venue_staff").select("*").in("venue_id", venueIds).is("revoked_at", null);
    if (error) translate(error);
    return (data ?? []).map(staffOf);
  }

  async grantStaff(actorId: string, venueId: string, email: string) {
    const { data, error } = await this.client.rpc("canje_grant_staff", { p_actor: actorId, p_venue_id: venueId, p_email: email });
    if (error) translate(error);
    return String(data);
  }

  async revokeStaff(actorId: string, venueId: string, staffId: string) {
    const { error } = await this.client
      .from("canje_venue_staff")
      .update({ revoked_at: new Date().toISOString(), revoked_by_gaming_member_id: actorId })
      .eq("staff_id", staffId)
      .eq("venue_id", venueId)
      .is("revoked_at", null);
    if (error) translate(error);
  }

  async listVenuePrizes(venueIds: string[]) {
    if (venueIds.length === 0) return [];
    const { data, error } = await this.client.from("canje_venue_prizes").select("*").in("venue_id", venueIds).order("ladder_level");
    if (error) translate(error);
    return (data ?? []).map((row) => ({ venueId: String(row.venue_id), ladderLevel: Number(row.ladder_level), prizeLabel: String(row.prize_label) }));
  }

  async setVenuePrizes(venueId: string, labels: string[]) {
    if (labels.length > 0) {
      const { error } = await this.client
        .from("canje_venue_prizes")
        .upsert(labels.map((label, index) => ({ venue_id: venueId, ladder_level: index + 1, prize_label: label })), { onConflict: "venue_id,ladder_level" });
      if (error) translate(error);
    }
    const { error } = await this.client.from("canje_venue_prizes").delete().eq("venue_id", venueId).gt("ladder_level", labels.length);
    if (error) translate(error);
  }

  async setActivationPrizes(actorId: string, venueActivationId: string, labels: string[]) {
    const { error } = await this.client.rpc("canje_set_activation_prizes", { p_actor: actorId, p_activation_id: venueActivationId, p_labels: labels });
    if (error) translate(error);
  }

  async activationsWithPredictions(venueActivationIds: string[]) {
    const found = new Set<string>();
    // one bounded question per activation: whether there is at least one, never how many nor whose
    for (const id of venueActivationIds) {
      const { data, error } = await this.client.from("predictions").select("venue_activation_id").eq("venue_activation_id", id).limit(1);
      if (error) translate(error);
      if (data && data.length > 0) found.add(id);
    }
    return found;
  }

  async redeem(actorId: string, prizeQualificationId: string): Promise<CanjeRedemption> {
    const { data, error } = await this.client.rpc("canje_redeem", { p_actor: actorId, p_prize_qualification_id: prizeQualificationId });
    if (error) translate(error);
    const row = Array.isArray(data) ? data[0] : data;
    return { outcome: row.outcome, redeemedAt: row.redeemed_at ?? null, refusal: row.refusal ?? null };
  }
}
