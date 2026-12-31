import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryPredictionsRepository } from "../lib/gaming/predictions/db/inMemoryPredictionsRepository";
import { computeLadderOffer } from "../lib/gaming/predictions/prizeLadder";
import { KickoffPassedError, ReleaseNotAllowedError, SlotTakenError } from "../lib/gaming/predictions/types";
import { buildSlotView } from "../lib/gaming/predictions/timeSlot";
import { buildLadderWorld, submitAs, type LadderEnv, type LadderWorld } from "./helpers/progressiveLadderScenarios";
vi.mock("@/lib/gaming/predictions/httpAuth", async () => {
  const actual = await vi.importActual<typeof import("../lib/gaming/predictions/httpAuth")>("../lib/gaming/predictions/httpAuth");
  return { ...actual, getSupabaseCredentials: vi.fn(), buildPredictionsRepo: vi.fn(), requireGamingMember: vi.fn() };
});
import * as httpAuth from "../lib/gaming/predictions/httpAuth";
import { DELETE as release, GET as mine } from "../app/api/gaming/predictions/matches/[matchId]/mine/route";

const ONE_PICK = { attemptedLevel: 1, scoreline: { home: 1, away: 0 } };
const HOUR = 3_600_000;

describe("one match per time slot at a venue", () => {
  let repo: InMemoryPredictionsRepository;
  let env: LadderEnv;
  let venueId: string;
  let member: string;
  const start = () => Date.now() + 24 * HOUR;

  /** A match `offset` hours after the first one, with an activation and a level-1 prize at the shared venue. */
  async function matchAt(base: number, offset: number, venue = venueId) {
    const world = await buildLadderWorld(env, { offeredLevels: [1], kickoffAt: new Date(base + offset * HOUR).toISOString() });
    const activation = await repo.createVenueActivation({ matchId: world.matchId, venueId: venue });
    await repo.createLadderPrizeTier({ venueActivationId: activation.venueActivationId, ladderLevel: 1, prizeLabel: "Prize" });
    return { ...world, activationId: activation.venueActivationId };
  }
  const pick = async (world: LadderWorld, who = member) =>
    submitAs(env, world, who, ONE_PICK, { offerDigest: computeLadderOffer(await repo.listPrizeTiersForActivation(world.activationId)).digest });

  beforeEach(async () => {
    repo = new InMemoryPredictionsRepository();
    repo.authorityRepository.seedAuthority("operator", "CONSEQUENTIAL_FINALIZER");
    env = { repo, newMember: async () => randomUUID(), finalizerId: "operator", operatorId: "operator" };
    venueId = (await repo.createVenue({ name: "Bar", latitude: 10, longitude: 10, radiusMeters: 100 })).venueId;
    repo.setVenueSlotMinutes(venueId, 120);
    member = randomUUID();
  });

  it("lets one member play 10, 12, 2 and 4 o'clock", async () => {
    const base = start();
    for (const offset of [0, 2, 4, 6]) await pick(await matchAt(base, offset));
    expect(await repo.listPredictionsForMember(member)).toHaveLength(4);
  });

  it("refuses a second match less than two hours apart, earlier or later, but not for another member or an edit", async () => {
    const base = start();
    const chosen = await matchAt(base, 0);
    const later = await matchAt(base, 0.25);
    const earlier = await matchAt(base, -1.75);
    await pick(chosen);
    await expect(pick(later)).rejects.toThrow(SlotTakenError);
    await expect(pick(earlier)).rejects.toThrow(SlotTakenError);
    await pick(chosen);
    await pick(later, randomUUID());
  });

  it("changes nothing at a venue without the rule", async () => {
    const other = (await repo.createVenue({ name: "Other", latitude: 10, longitude: 10, radiusMeters: 100 })).venueId;
    const base = start();
    const first = await matchAt(base, 0, other);
    await pick(first);
    await pick(await matchAt(base, 0, other));
    await expect(repo.releaseSlotPrediction(first.matchId, member)).rejects.toThrow(ReleaseNotAllowedError);
    expect(await buildSlotView(repo, first.matchId, member)).toBeNull();
  });

  it("a cancelled match frees the slot", async () => {
    const base = start();
    const chosen = await matchAt(base, 0);
    await pick(chosen);
    await repo.cancelMatch(chosen.matchId);
    await pick(await matchAt(base, 0));
  });

  it("changes the chosen match only while it has not started, through the routes", async () => {
    const base = start();
    const chosen = await matchAt(base, 0);
    const wanted = await matchAt(base, 0.25);
    await pick(chosen);
    vi.mocked(httpAuth.getSupabaseCredentials).mockReturnValue({ url: "http://127.0.0.1:1", serviceKey: "test-only" });
    vi.mocked(httpAuth.buildPredictionsRepo).mockReturnValue(repo as never);
    vi.mocked(httpAuth.requireGamingMember).mockResolvedValue({ gamingMemberId: member } as never);
    const request = (method: string) => new Request("http://local.test/mine", { method });

    const before = await (await mine(request("GET"), { params: { matchId: wanted.matchId } })).json();
    expect(before.slot.minutes).toBe(120);
    expect(before.slot.taken).toMatchObject([{ venueActivationId: wanted.activationId, matchId: chosen.matchId, changeable: true }]);

    expect((await release(request("DELETE"), { params: { matchId: chosen.matchId } })).status).toBe(200);
    await pick(wanted);
    expect((await release(request("DELETE"), { params: { matchId: chosen.matchId } })).status).toBe(409);

    const stored = await repo.getMatchById(wanted.matchId);
    await repo.editMatch(wanted.matchId, { homeTeamId: stored!.homeTeamId, awayTeamId: stored!.awayTeamId, competition: stored!.competition, kickoffAt: new Date(Date.now() - 1000).toISOString() });
    await expect(repo.releaseSlotPrediction(wanted.matchId, member)).rejects.toThrow(KickoffPassedError);
  });
});
