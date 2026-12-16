import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { InMemoryPredictionsRepository } from "../lib/gaming/predictions/db/inMemoryPredictionsRepository";
import { buildLadderWorld, submitAs, settle, type LadderEnv } from "./helpers/progressiveLadderScenarios";
import { THREE_LEVEL_PREDICTION_CONTRACT as CONTRACT } from "../lib/gaming/predictions/prizeLadder";
vi.mock("@/lib/gaming/predictions/httpAuth", async () => {
  const actual = await vi.importActual<typeof import("../lib/gaming/predictions/httpAuth")>("../lib/gaming/predictions/httpAuth");
  return { ...actual, getSupabaseCredentials: vi.fn(), buildPredictionsRepo: vi.fn(), requireGamingMember: vi.fn(), requirePlatformAuthorityHttp: vi.fn() };
});
import * as httpAuth from "../lib/gaming/predictions/httpAuth";
import { GET as mine } from "../app/api/gaming/predictions/matches/[matchId]/mine/route";
import { POST as redeem } from "../app/api/gaming/predictions/admin/qualifications/[qualificationId]/redeem/route";

describe("three-level Score HTTP views and redemption", () => {
  it.each([1, 2, 3])("level %i returns its actual answers and entitlement kind, and only prizes can be delivered", async level => {
    const repo = new InMemoryPredictionsRepository();
    repo.authorityRepository.seedAuthority("operator", "CONSEQUENTIAL_FINALIZER");
    const env: LadderEnv = { repo, newMember: async () => randomUUID(), finalizerId: "operator", operatorId: "operator" };
    const world = await buildLadderWorld(env, { offeredLevels: [1, 2, 3] });
    await repo.setMatchPredictionContract(world.matchId, CONTRACT);
    const member = randomUUID();
    await submitAs(env, world, member, { attemptedLevel: level, scoreline: { home: 2, away: 1 }, ...(level >= 2 ? { goalscorer: { kind: "PICKED", playerId: world.players.mbappe } } : {}), ...(level === 3 ? { goalMinute: { kind: "PICKED", regulation: 30, stoppage: null } } : {}) });
    await settle(env, world, "TWO_ONE");
    vi.mocked(httpAuth.getSupabaseCredentials).mockReturnValue({ url: "http://127.0.0.1:1", serviceKey: "test-only" });
    vi.mocked(httpAuth.buildPredictionsRepo).mockReturnValue(repo as never);
    vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: member } as never);
    vi.mocked(httpAuth.requirePlatformAuthorityHttp).mockResolvedValue({ gamingMemberId: "operator" } as never);
    const response = await mine(new Request("http://local.test/mine"), { params: { matchId: world.matchId } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.prediction.predictionContract).toBe(CONTRACT);
    expect(body.prediction.attemptedLevel).toBe(level);
    expect(body.prediction.firstTeam).toBeUndefined();
    expect(body.evaluation.ladderLevel).toBe(level);
    expect(body.evaluation.firstTeamToScoreCorrect).toBeNull();
    expect(body.qualification.qualificationKind).toBe(level === 1 ? "RAFFLE_ENTRY" : "PRIZE");
    const delivery = await redeem(new Request("http://local.test/redeem", { method: "POST" }), { params: { qualificationId: body.qualification.prizeQualificationId } });
    expect(delivery.status).toBe(level === 1 ? 409 : 200);
    const deliveryBody = await delivery.json();
    if (level === 1) expect(deliveryBody.error).toContain("RAFFLE_ENTRY_NOT_REDEEMABLE");
    else expect(deliveryBody.result.alreadyRedeemed).toBe(false);
  });
});
