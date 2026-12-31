import { randomUUID } from "node:crypto";

import { loadEnv } from "vite";
import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { SupabasePredictionsRepository } from "../lib/gaming/predictions/db/supabasePredictionsRepository";
import { SupabaseGamingRepository } from "../lib/gaming/db/supabaseGamingRepository";
import { computeLadderOffer } from "../lib/gaming/predictions/prizeLadder";
import { KickoffPassedError, ReleaseNotAllowedError, SlotTakenError } from "../lib/gaming/predictions/types";
import { buildSlotView } from "../lib/gaming/predictions/timeSlot";
import { buildLadderWorld, submitAs, type LadderEnv, type LadderWorld } from "./helpers/progressiveLadderScenarios";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { uniqueName } from "./helpers/uniqueName";

/** One match per time slot against the real database (migration 20261231260000): the trigger, the release function and who may call it. */

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required.");

const repo = new SupabasePredictionsRepository(supabaseUrl, serviceKey);
const gamingRepo = new SupabaseGamingRepository(supabaseUrl, serviceKey);
const admin = createClient(supabaseUrl, serviceKey);
const HOUR = 3_600_000;
const ONE_PICK = { attemptedLevel: 1, scoreline: { home: 1, away: 0 } };
let ladder: LadderEnv;

async function member(label: string): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({ email: `slot-contract-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("Failed to create test auth user.");
  return (await gamingRepo.createGamingMember(data.user.id, uniqueName(label))).gamingMemberId;
}

async function venue(slotMinutes: number | null): Promise<string> {
  const { venueId } = await repo.createVenue({ name: uniqueName("Slot venue"), latitude: 10, longitude: 10, radiusMeters: 100 });
  const { error } = await admin.from("venues").update({ slot_minutes: slotMinutes }).eq("venue_id", venueId);
  if (error) throw new Error(error.message);
  return venueId;
}

async function matchAt(venueId: string, base: number, offset: number) {
  const world = await buildLadderWorld(ladder, { offeredLevels: [1], kickoffAt: new Date(base + offset * HOUR).toISOString() });
  const activation = await repo.createVenueActivation({ matchId: world.matchId, venueId });
  await repo.createLadderPrizeTier({ venueActivationId: activation.venueActivationId, ladderLevel: 1, prizeLabel: "Prize" });
  return { ...world, activationId: activation.venueActivationId };
}

const pick = async (world: LadderWorld, who: string) =>
  submitAs(ladder, world, who, ONE_PICK, { offerDigest: computeLadderOffer(await repo.listPrizeTiersForActivation(world.activationId)).digest });

beforeAll(async () => {
  const finalizerId = await member("SlotOperator");
  const { error } = await admin.from("authority_grants").insert({ gaming_member_id: finalizerId, authority_class: "CONSEQUENTIAL_FINALIZER" });
  if (error) throw new Error(error.message);
  ladder = { repo, newMember: member, finalizerId, operatorId: finalizerId };
}, 60_000);

describe("one match per time slot, real database", () => {
  it("allows 10, 12, 2 and 4, refuses closer matches, and keeps edits and other members free", async () => {
    const venueId = await venue(120), who = await member("Slot"), base = Date.now() + 48 * HOUR;
    const chosen = await matchAt(venueId, base, 0);
    await pick(chosen, who);
    await pick(chosen, who);
    for (const offset of [2, 4, 6]) await pick(await matchAt(venueId, base, offset), who);
    const near = await matchAt(venueId, base, 0.25);
    await expect(pick(near, who)).rejects.toThrow(SlotTakenError);
    await pick(near, await member("Slot"));
    expect(await repo.listPredictionsForMember(who)).toHaveLength(4);
  }, 60_000);

  it("two requests at the same moment leave exactly one", async () => {
    const venueId = await venue(120), who = await member("Slot"), base = Date.now() + 72 * HOUR;
    const worlds = [await matchAt(venueId, base, 0), await matchAt(venueId, base, 0.25)];
    for (let round = 0; round < 5; round++) {
      const results = await Promise.allSettled(worlds.map((world) => pick(world, who)));
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const [kept] = await repo.listPredictionsForMember(who);
      await repo.releaseSlotPrediction(kept.matchId, who);
    }
  }, 60_000);

  it("releases before kickoff, keeps a record, and refuses after it or without the rule", async () => {
    const venueId = await venue(120), who = await member("Slot"), base = Date.now() + 96 * HOUR;
    const chosen = await matchAt(venueId, base, 0), wanted = await matchAt(venueId, base, 0.25);
    await pick(chosen, who);
    expect((await buildSlotView(repo, wanted.matchId, who))?.taken).toMatchObject([{ matchId: chosen.matchId, changeable: true }]);
    await repo.releaseSlotPrediction(chosen.matchId, who);
    await pick(wanted, who);
    const { data } = await admin.from("prediction_releases").select("match_id").eq("gaming_member_id", who);
    expect(data).toEqual([{ match_id: chosen.matchId }]);
    await expect(repo.releaseSlotPrediction(chosen.matchId, who)).rejects.toThrow(ReleaseNotAllowedError);
    const { error } = await admin.from("matches").update({ kickoff_at: new Date(Date.now() - 1000).toISOString() }).eq("match_id", wanted.matchId);
    expect(error).toBeNull();
    await expect(repo.releaseSlotPrediction(wanted.matchId, who)).rejects.toThrow(KickoffPassedError);

    const free = await venue(null), first = await matchAt(free, base, 0);
    await pick(first, who);
    await pick(await matchAt(free, base, 0), who);
    await expect(repo.releaseSlotPrediction(first.matchId, who)).rejects.toThrow(ReleaseNotAllowedError);
  }, 60_000);

  it("is not callable with the public key", async () => {
    const publicClient = createClient(supabaseUrl, env.SUPABASE_ANON_KEY);
    const call = await publicClient.rpc("release_slot_prediction_atomically", { p_match_id: randomUUID(), p_gaming_member_id: randomUUID() });
    expect(call.error?.code).toBe("42501");
    const read = await publicClient.from("prediction_releases").select("*");
    expect(read.error?.code).toBe("42501");
  });
});
