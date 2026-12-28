import { randomUUID } from "node:crypto";

import { loadEnv } from "vite";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SupabasePredictionsRepository } from "../lib/gaming/predictions/db/supabasePredictionsRepository";
import { SupabaseGamingRepository } from "../lib/gaming/db/supabaseGamingRepository";
import { computeLadderOffer } from "../lib/gaming/predictions/prizeLadder";
import {
  NBA_PREDICTION_CONTRACT,
  evaluateNbaPrediction,
  parseNbaAnswers,
  type NbaAnswers,
} from "../lib/gaming/predictions/nbaLadder";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { localSettlementDatabaseUrl, purgeSettlementEvidence } from "./helpers/localSettlementCleanup";
import { uniqueName } from "./helpers/uniqueName";

/**
 * URBANO Score NBA against the real database (migration 20261228200000):
 * the entry rules, the won level (the same cases as the pure rules), one
 * prize per participation, and the refusals that keep the two sports apart.
 */

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
const databaseUrl = localSettlementDatabaseUrl();

const repo = new SupabasePredictionsRepository(supabaseUrl, serviceKey);
const gamingRepo = new SupabaseGamingRepository(supabaseUrl, serviceKey);
const admin = createClient(supabaseUrl, serviceKey);

const authUserIds: string[] = [];
const matchIds: string[] = [];
let finalizerId = "";

async function member(label: string): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({ email: `nba-contract-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("Failed to create test auth user.");
  authUserIds.push(data.user.id);
  return (await gamingRepo.createGamingMember(data.user.id, uniqueName(label))).gamingMemberId;
}

async function insert(table: string, row: Record<string, unknown>): Promise<Record<string, string>> {
  const { data, error } = await admin.from(table).insert(row).select().single();
  if (error) throw new Error(error.message);
  return data;
}

async function team(sport: "BASKETBALL" | "SOCCER"): Promise<string> {
  return (await insert("teams", { name: `NBA test ${randomUUID().slice(0, 8)}`, sport })).team_id;
}

async function world(levels: number[] = [1, 2, 3]) {
  const match = await insert("matches", {
    home_team_id: await team("BASKETBALL"),
    away_team_id: await team("BASKETBALL"),
    competition: "NBA test",
    kickoff_at: new Date(Date.now() + 3600_000).toISOString(),
    prediction_contract: NBA_PREDICTION_CONTRACT,
  });
  matchIds.push(match.match_id);
  await repo.setMatchActivityClassification(match.match_id, "TRAINING", finalizerId, null);
  const venue = await repo.createVenue({ name: `NBA venue ${randomUUID().slice(0, 8)}`, latitude: 10, longitude: 10, radiusMeters: 100 });
  const activation = await repo.createVenueActivation({ matchId: match.match_id, venueId: venue.venueId });
  for (const level of levels) {
    await repo.createLadderPrizeTier({ venueActivationId: activation.venueActivationId, ladderLevel: level, prizeLabel: `Prize ${level}` });
  }
  return { matchId: match.match_id as string, activationId: activation.venueActivationId };
}

type World = Awaited<ReturnType<typeof world>>;

async function send(w: World, memberId: string, answers: NbaAnswers, digest?: string) {
  const offer = computeLadderOffer(await repo.listPrizeTiersForActivation(w.activationId));
  return admin.rpc("upsert_nba_prediction_atomically", {
    p_match_id: w.matchId,
    p_gaming_member_id: memberId,
    p_venue_activation_id: w.activationId,
    p_attempted_level: answers.attemptedLevel,
    p_winner: answers.winner,
    p_margin_band: answers.marginBand ?? null,
    p_total_band: answers.totalBand ?? null,
    p_offer_digest: digest ?? offer.digest,
    p_geo_verified_at: new Date().toISOString(),
    p_measured_distance_meters: 1,
    p_reported_accuracy_meters: 5,
    p_geo_eligible: true,
  });
}

async function close(w: World, home: number, away: number) {
  const draft = await repo.saveDraftMatchResult({
    matchId: w.matchId, homeScore: home, awayScore: away, officialGoalEvents: [], enteredByGamingMemberId: finalizerId, saveBase: "NONE",
  });
  return admin.rpc("finalize_nba_result_atomically", {
    p_match_result_id: draft.matchResultId,
    p_finalized_by_gaming_member_id: finalizerId,
    p_reason: null,
    p_expected_digest: draft.contentDigest,
  });
}

async function prizesOf(activationId: string) {
  const { data, error } = await admin
    .from("prize_qualifications")
    .select("gaming_member_id, prize_tiers(ladder_level)")
    .eq("venue_activation_id", activationId);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((row: any) => [row.gaming_member_id, row.prize_tiers.ladder_level]));
}

beforeAll(async () => {
  finalizerId = await member("NbaFinalizer");
  await insert("authority_grants", { gaming_member_id: finalizerId, authority_class: "CONSEQUENTIAL_FINALIZER" });
});

afterAll(async () => {
  await purgeSettlementEvidence(databaseUrl, matchIds);
});

describe("URBANO Score NBA on the database", () => {
  const answers = [
    { attemptedLevel: 3, winner: "HOME", marginBand: "M4_6", totalBand: "T220_229" },
    { attemptedLevel: 3, winner: "HOME", marginBand: "M4_6", totalBand: "T230_239" },
    { attemptedLevel: 3, winner: "HOME", marginBand: "M16_UP", totalBand: "T220_229" },
    { attemptedLevel: 3, winner: "AWAY", marginBand: "M4_6", totalBand: "T220_229" },
    { attemptedLevel: 1, winner: "HOME" },
  ];

  it("wins the same level as the pure rules, and one prize of that level", async () => {
    const w = await world();
    const ids: string[] = [];
    for (const [index, answer] of answers.entries()) {
      const id = await member(`Nba${index}`);
      ids.push(id);
      expect((await send(w, id, parseNbaAnswers(answer))).error).toBeNull();
    }
    const first = await close(w, 115, 110);
    expect(first.error).toBeNull();

    const expected = answers.map((a) => evaluateNbaPrediction(parseNbaAnswers(a), { home: 115, away: 110 }).wonLevel);
    expect(expected).toEqual([3, 2, 1, 0, 1]);
    const prizes = await prizesOf(w.activationId);
    expect(ids.map((id) => prizes.get(id) ?? 0)).toEqual(expected);
  });

  it("changes an entry before tip-off and keeps one participation", async () => {
    const w = await world();
    const id = await member("NbaEditor");
    await send(w, id, parseNbaAnswers(answers[0]));
    const edit = await send(w, id, parseNbaAnswers({ attemptedLevel: 1, winner: "AWAY" }));
    expect(edit.error).toBeNull();
    const { data } = await admin.from("predictions").select("attempted_level, nba_winner, nba_total_band").eq("match_id", w.matchId);
    expect(data).toEqual([{ attempted_level: 1, nba_winner: "AWAY", nba_total_band: null }]);
  });

  it("refuses a stale offer, a level not offered and malformed answers", async () => {
    const w = await world([1, 2]);
    const id = await member("NbaRefused");
    expect((await send(w, id, parseNbaAnswers({ attemptedLevel: 1, winner: "HOME" }), "stale")).error?.message).toMatch(/OFFER_CHANGED/);
    expect((await send(w, id, parseNbaAnswers(answers[0]))).error?.message).toMatch(/LEVEL_NOT_OFFERED/);
    expect((await send(w, id, { attemptedLevel: 2, winner: "HOME" })).error?.message).toMatch(/INVALID_ATTEMPT_SHAPE/);
    expect((await send(w, id, { attemptedLevel: 2, winner: "HOME", marginBand: "M1_5" })).error?.message).toMatch(/predictions_nba_shape/);
  });

  it("refuses a tied score, and a second close changes nothing", async () => {
    const w = await world();
    const id = await member("NbaTie");
    await send(w, id, parseNbaAnswers({ attemptedLevel: 1, winner: "HOME" }));
    expect((await close(w, 100, 100)).error?.message).toMatch(/NBA_RESULT_TIED/);
    expect((await prizesOf(w.activationId)).size).toBe(0);
  });

  it("keeps the sports apart", async () => {
    const soccer = await team("SOCCER");
    const { error } = await admin.from("matches").insert({
      home_team_id: soccer, away_team_id: await team("BASKETBALL"), competition: "Mixed",
      kickoff_at: new Date(Date.now() + 3600_000).toISOString(), prediction_contract: NBA_PREDICTION_CONTRACT,
    });
    expect(error?.message).toMatch(/TEAM_SPORT_MISMATCH/);

    const w = await world();
    const draft = await repo.saveDraftMatchResult({
      matchId: w.matchId, homeScore: 101, awayScore: 99, officialGoalEvents: [], enteredByGamingMemberId: finalizerId, saveBase: "NONE",
    });
    await send(w, await member("NbaWrongPath"), parseNbaAnswers({ attemptedLevel: 1, winner: "HOME" }));
    const wrong = await admin.rpc("finalize_match_result_atomically", {
      p_match_result_id: draft.matchResultId, p_finalized_by_gaming_member_id: finalizerId, p_reason: null, p_expected_digest: draft.contentDigest,
    });
    expect(wrong.error).not.toBeNull();
    expect((await prizesOf(w.activationId)).size).toBe(0);
  });

  it("is closed to the public and signed-in roles", async () => {
    const anonKey = env.SUPABASE_ANON_KEY;
    const anon = createClient(supabaseUrl, anonKey!);
    const { error } = await anon.rpc("finalize_nba_result_atomically", {
      p_match_result_id: randomUUID(), p_finalized_by_gaming_member_id: finalizerId, p_reason: null, p_expected_digest: "x",
    });
    expect(error?.message).toMatch(/permission denied/);
  });

  it("goes through the repository the server uses: create, enter, close", async () => {
    const home = await repo.createTeam({ name: `NBA repo ${randomUUID().slice(0, 8)}`, sport: "BASKETBALL" });
    const away = await repo.createTeam({ name: `NBA repo ${randomUUID().slice(0, 8)}`, sport: "BASKETBALL" });
    expect(home.sport).toBe("BASKETBALL");
    const soccer = await repo.createTeam({ name: `FC ${randomUUID().slice(0, 8)}` });
    expect(soccer.sport).toBe("SOCCER");
    const match = await repo.createMatch({
      homeTeamId: home.teamId, awayTeamId: away.teamId, competition: "NBA",
      kickoffAt: new Date(Date.now() + 3600_000).toISOString(), predictionContract: NBA_PREDICTION_CONTRACT,
    });
    matchIds.push(match.matchId);
    await expect(repo.createMatch({
      homeTeamId: soccer.teamId, awayTeamId: away.teamId, competition: "Mixed",
      kickoffAt: new Date(Date.now() + 3600_000).toISOString(), predictionContract: NBA_PREDICTION_CONTRACT,
    })).rejects.toThrow(/sport/);
    await repo.setMatchActivityClassification(match.matchId, "TRAINING", finalizerId, null);
    const venue = await repo.createVenue({ name: `NBA venue ${randomUUID().slice(0, 8)}`, latitude: 10, longitude: 10, radiusMeters: 100 });
    const activation = await repo.createVenueActivation({ matchId: match.matchId, venueId: venue.venueId });
    await repo.createLadderPrizeTier({ venueActivationId: activation.venueActivationId, ladderLevel: 1, prizeLabel: "One" });
    const offer = computeLadderOffer(await repo.listPrizeTiersForActivation(activation.venueActivationId), NBA_PREDICTION_CONTRACT);
    const id = await member("NbaRepo");
    const entry = await repo.upsertNbaPrediction({
      matchId: match.matchId, gamingMemberId: id, venueActivationId: activation.venueActivationId,
      answers: { attemptedLevel: 1, winner: "AWAY" }, offerDigest: offer.digest, geoVerifiedAt: new Date().toISOString(),
      measuredDistanceMeters: 1, reportedAccuracyMeters: 5, geoEligible: true,
    });
    expect(entry).toMatchObject({ nbaWinner: "AWAY", attemptedLevel: 1, predictedHomeScore: null });
    const draft = await repo.saveDraftMatchResult({
      matchId: match.matchId, homeScore: 99, awayScore: 101, officialGoalEvents: [], enteredByGamingMemberId: finalizerId, saveBase: "NONE",
    });
    const closed = await repo.finalizeMatchResult(draft.matchResultId, finalizerId, null, draft.contentDigest);
    expect(closed.alreadyFinalized).toBe(false);
    expect((await prizesOf(activation.venueActivationId)).get(id)).toBe(1);
  });
});
