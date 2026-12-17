import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { InMemoryPredictionsRepository } from "../lib/gaming/predictions/db/inMemoryPredictionsRepository";
import { buildLadderWorld, submitAs, settle, type LadderEnv } from "./helpers/progressiveLadderScenarios";
import { THREE_LEVEL_PREDICTION_CONTRACT as CONTRACT, parseProgressiveAnswers, progressiveColumnsOf, computeLadderOffer, progressivePredictionView } from "../lib/gaming/predictions/prizeLadder";
import { buildMemberParticipations } from "../lib/gaming/predictions/participations";

async function setup() {
  const repo = new InMemoryPredictionsRepository();
  repo.authorityRepository.seedAuthority("operator", "CONSEQUENTIAL_FINALIZER");
  const env: LadderEnv = { repo, newMember: async () => randomUUID(), finalizerId: "operator", operatorId: "operator" };
  const world = await buildLadderWorld(env, { offeredLevels: [1, 2, 3] });
  await repo.setMatchPredictionContract(world.matchId, CONTRACT);
  return { repo, env, world };
}

describe("three-question Score contract", () => {
  it("accepts exactly the three prefixes without fabricating a first-team answer", () => {
    const scorer = { kind: "PICKED", playerId: randomUUID() };
    for (const attemptedLevel of [1, 2, 3]) {
      const answers = parseProgressiveAnswers({ attemptedLevel, scoreline: { home: 2, away: 1 }, ...(attemptedLevel >= 2 ? { goalscorer: scorer } : {}), ...(attemptedLevel === 3 ? { goalMinute: { kind: "PICKED", regulation: 90, stoppage: 3 } } : {}) }, CONTRACT);
      expect(answers.firstTeam).toBeUndefined();
      expect(progressiveColumnsOf(answers).firstTeamState).toBe("NOT_ATTEMPTED");
    }
  });
  it("rejects first-team answers, NONE, a gap and a fourth level", () => {
    const base = { attemptedLevel: 2, scoreline: { home: 1, away: 0 }, goalscorer: { kind: "PICKED", playerId: randomUUID() } };
    for (const input of [
      { ...base, firstTeam: { kind: "PICKED", team: "HOME" } },
      { ...base, goalscorer: { kind: "NONE" } },
      { ...base, attemptedLevel: 3, goalMinute: { kind: "NONE" } },
      { ...base, attemptedLevel: 3 },
      { ...base, attemptedLevel: 4 },
    ]) expect(() => parseProgressiveAnswers(input, CONTRACT)).toThrow();
  });
  it("rejects a fourth offered level for this contract while retaining it for the historical ladder", () => {
    const tiers = [1, 2, 3, 4].map(ladderLevel => ({ ladderLevel, prizeLabel: `Prize ${ladderLevel}` }));
    expect(computeLadderOffer(tiers, CONTRACT).available).toBe(false);
    expect(computeLadderOffer(tiers).available).toBe(true);
  });
  it.each([
    [false, false, false, 0], [false, false, true, 0], [false, true, false, 0], [false, true, true, 0],
    [true, false, false, 1], [true, false, true, 1], [true, true, false, 2], [true, true, true, 3],
  ])("score %s, scorer %s, minute %s gives only level %i", async (score, scorer, minute, expected) => {
    const { repo, env, world } = await setup();
    const member = randomUUID();
    const record = await submitAs(env, world, member, {
      attemptedLevel: 3,
      scoreline: score ? { home: 2, away: 1 } : { home: 1, away: 1 },
      goalscorer: { kind: "PICKED", playerId: scorer ? world.players.mbappe : world.players.pedri },
      // Minute 30 belongs to Lewandowski, not the chosen Mbappe: any goal counts.
      goalMinute: { kind: "PICKED", regulation: minute ? 30 : 55, stoppage: null },
    });
    expect(record.predictionContract).toBe(CONTRACT);
    expect(record.firstTeamState).toBe("NOT_ATTEMPTED");
    expect(record.predictedFirstTeamToScore).toBeNull();
    expect(progressivePredictionView(record).predictionContract).toBe(CONTRACT);
    await settle(env, world, "TWO_ONE");
    const evaluation = (await repo.getCurrentEvaluationForPrediction(record.predictionId))!;
    expect(evaluation.ladderLevel).toBe(expected);
    expect(evaluation.firstTeamToScoreCorrect).toBeNull();
    const summary = await repo.metagameRepository.getExperienceSummaryByIdempotencyKey("SOCCER_PREDICTIONS", evaluation.evaluationId);
    expect(summary!.rulesetVersion).toBe("predictions-three-v1");
    expect(summary!.performanceBandKey).toBe(`CORRECT_${evaluation.correctDimensionCount}_OF_3`);
    const prizes = (await repo.listQualificationsForActivation(world.activationId)).filter(x => x.supersededAt === null);
    expect(prizes).toHaveLength(expected === 0 ? 0 : 1);
    if (expected > 0) expect(prizes[0].prizeTierId).toBe(world.tierIdByLevel[Number(expected)]);
    const history = await buildMemberParticipations(repo, member);
    expect(history.participations[0].contract).toBe(CONTRACT);
    expect(history.participations[0].answers.firstTeam).toBeUndefined();
    expect(history.participations[0].answers.goalscorer?.kind).toBe("PICKED");
  });
  it("raffle qualification cannot be redeemed as a bucket", async () => {
    const { repo, env, world } = await setup();
    const record = await submitAs(env, world, randomUUID(), { attemptedLevel: 1, scoreline: { home: 2, away: 1 } });
    await settle(env, world, "TWO_ONE");
    const evaluation = (await repo.getCurrentEvaluationForPrediction(record.predictionId))!;
    const qualification = (await repo.getQualificationForEvaluation(evaluation.evaluationId))!;
    await expect(repo.redeemPrizeQualification(qualification.prizeQualificationId, "operator", null)).rejects.toThrow("RAFFLE_ENTRY_NOT_REDEEMABLE");
    expect((await repo.getQualificationForEvaluation(evaluation.evaluationId))!.redeemedAt).toBeNull();
  });
  it("correction replaces the top qualification with the newly reached level, without accumulating prizes", async () => {
    const { repo, env, world } = await setup();
    const member = randomUUID();
    const record = await submitAs(env, world, member, { attemptedLevel: 3, scoreline: { home: 2, away: 1 }, goalscorer: { kind: "PICKED", playerId: world.players.mbappe }, goalMinute: { kind: "PICKED", regulation: 10, stoppage: null } });
    await settle(env, world, "TWO_ONE");
    expect((await repo.getCurrentEvaluationForPrediction(record.predictionId))!.ladderLevel).toBe(3);
    await settle(env, world, "TWO_ONE_AWAY_FIRST", "Correct goal times");
    const corrected = (await repo.getCurrentEvaluationForPrediction(record.predictionId))!;
    expect(corrected.ladderLevel).toBe(2);
    const active = (await repo.listQualificationsForActivation(world.activationId)).filter(q => q.supersededAt === null);
    expect(active).toHaveLength(1);
    expect(active[0].prizeTierId).toBe(world.tierIdByLevel[2]);
    const summary = await repo.metagameRepository.getExperienceSummaryByIdempotencyKey("SOCCER_PREDICTIONS", corrected.evaluationId);
    expect(summary!.rulesetVersion).toBe("predictions-three-v1");
  });
  it("a 0–0 score can reach only level one, never a bucket or voucher via NONE", async () => {
    const { repo, env, world } = await setup();
    const record = await submitAs(env, world, randomUUID(), { attemptedLevel: 1, scoreline: { home: 0, away: 0 } });
    await expect(submitAs(env, world, randomUUID(), { attemptedLevel: 2, scoreline: { home: 0, away: 0 }, goalscorer: { kind: "NONE" } })).rejects.toThrow();
    await expect(submitAs(env, world, randomUUID(), { attemptedLevel: 2, scoreline: { home: 0, away: 0 }, goalscorer: { kind: "PICKED", playerId: world.players.mbappe } })).rejects.toThrow();
    await settle(env, world, "GOALLESS");
    expect((await repo.getCurrentEvaluationForPrediction(record.predictionId))!.ladderLevel).toBe(1);
  });
  it("preserves replay and offer freeze, rejects outside-location and foreign roster", async () => {
    const { repo, env, world } = await setup();
    const member = randomUUID();
    const answers = { attemptedLevel: 2, scoreline: { home: 2, away: 1 }, goalscorer: { kind: "PICKED", playerId: world.players.mbappe } };
    await expect(submitAs(env, world, member, answers, { geo: { latitude: 0, longitude: 0, accuracyMeters: 5 } })).rejects.toThrow();
    await expect(submitAs(env, world, member, { ...answers, goalscorer: { kind: "PICKED", playerId: randomUUID() } })).rejects.toThrow();
    const record = await submitAs(env, world, member, answers);
    await repo.editMatch(world.matchId, { homeTeamId: world.homeTeamId, awayTeamId: world.awayTeamId, competition: "Test", kickoffAt: new Date(Date.now() - 1000).toISOString() });
    expect((await submitAs(env, world, member, answers)).predictionId).toBe(record.predictionId);
    await expect(submitAs(env, world, randomUUID(), answers)).rejects.toThrow();
    await expect(repo.createLadderPrizeTier({ venueActivationId: world.activationId, ladderLevel: 1, prizeLabel: "changed" })).rejects.toThrow();
  });
});
