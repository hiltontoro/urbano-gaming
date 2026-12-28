import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { InMemoryPredictionsRepository } from "../lib/gaming/predictions/db/inMemoryPredictionsRepository";
import { submitNbaPrediction } from "../lib/gaming/predictions/submitPrediction";
import { computeLadderOffer, hasLadderPrizes, isProgressiveContract } from "../lib/gaming/predictions/prizeLadder";
import { NBA_PREDICTION_CONTRACT } from "../lib/gaming/predictions/nbaLadder";
import { statusForPredictionsError } from "../lib/gaming/predictions/httpAuth";
import {
  LevelNotOfferedError,
  NbaCorrectionNotAvailableError,
  NbaResultTiedError,
  OfferChangedError,
  TeamSportMismatchError,
} from "../lib/gaming/predictions/types";

const FINALIZER = "nba-finalizer";
const PLACE = { latitude: 10, longitude: 10, accuracyMeters: 5 };

async function world(levels = [1, 2, 3]) {
  const repo = new InMemoryPredictionsRepository();
  repo.authorityRepository.seedAuthority(FINALIZER, "CONSEQUENTIAL_FINALIZER");
  const home = await repo.createTeam({ name: "Lakers", sport: "BASKETBALL" });
  const away = await repo.createTeam({ name: "Celtics", sport: "BASKETBALL" });
  const match = await repo.createMatch({
    homeTeamId: home.teamId, awayTeamId: away.teamId, competition: "NBA",
    kickoffAt: new Date(Date.now() + 3600_000).toISOString(), predictionContract: NBA_PREDICTION_CONTRACT,
  });
  await repo.setMatchActivityClassification(match.matchId, "TRAINING", FINALIZER, null);
  const venue = await repo.createVenue({ name: "Venue", latitude: 10, longitude: 10, radiusMeters: 100 });
  const activation = await repo.createVenueActivation({ matchId: match.matchId, venueId: venue.venueId });
  for (const level of levels) {
    await repo.createLadderPrizeTier({ venueActivationId: activation.venueActivationId, ladderLevel: level, prizeLabel: `Prize ${level}` });
  }
  const digest = computeLadderOffer(await repo.listPrizeTiersForActivation(activation.venueActivationId), NBA_PREDICTION_CONTRACT).digest;
  const send = (memberId: string, answers: unknown, offerDigest: string | null = digest) =>
    submitNbaPrediction(repo, {
      matchId: match.matchId, gamingMemberId: memberId, venueActivationId: activation.venueActivationId, answers, offerDigest, geo: PLACE,
    });
  const save = (homeScore: number, awayScore: number, saveBase = "NONE") =>
    repo.saveDraftMatchResult({ matchId: match.matchId, homeScore, awayScore, officialGoalEvents: [], enteredByGamingMemberId: FINALIZER, saveBase });
  return { repo, match, activation, home, send, save };
}

const full = { attemptedLevel: 3, winner: "HOME", marginBand: "M4_6", totalBand: "T220_229" };

describe("URBANO Score NBA: the server", () => {
  it("is keyed by ladder prizes without being a football contract", () => {
    expect(hasLadderPrizes(NBA_PREDICTION_CONTRACT)).toBe(true);
    expect(isProgressiveContract(NBA_PREDICTION_CONTRACT)).toBe(false);
  });

  it("closes a result and gives one prize of the level won", async () => {
    const w = await world();
    const members = [randomUUID(), randomUUID(), randomUUID()];
    await w.send(members[0], full);
    await w.send(members[1], { ...full, totalBand: "T240_UP" });
    await w.send(members[2], { ...full, winner: "AWAY" });
    const draft = await w.save(115, 110);
    await w.repo.finalizeMatchResult(draft.matchResultId, FINALIZER, null, draft.contentDigest);

    const prizes = await Promise.all(members.map((id) => w.repo.listQualificationsForMember(id)));
    expect(prizes.map((list) => list.length)).toEqual([1, 1, 0]);
    const tiers = await w.repo.listPrizeTiersForActivation(w.activation.venueActivationId);
    const levelOf = (id: string) => tiers.find((t) => t.prizeTierId === id)!.ladderLevel;
    expect([levelOf(prizes[0][0].prizeTierId), levelOf(prizes[1][0].prizeTierId)]).toEqual([3, 2]);
  });

  it("refuses a level not offered, a changed offer and a tied result", async () => {
    const w = await world([1, 2]);
    await expect(w.send("a", full)).rejects.toBeInstanceOf(LevelNotOfferedError);
    await expect(w.send("a", { attemptedLevel: 1, winner: "HOME" }, "stale")).rejects.toBeInstanceOf(OfferChangedError);
    const draft = await w.save(100, 100);
    await expect(w.repo.finalizeMatchResult(draft.matchResultId, FINALIZER, null, draft.contentDigest)).rejects.toBeInstanceOf(NbaResultTiedError);
  });

  it("keeps the sports apart and cannot correct a closed result", async () => {
    const w = await world();
    const soccer = await w.repo.createTeam({ name: "Olimpia" });
    await expect(w.repo.createMatch({
      homeTeamId: soccer.teamId, awayTeamId: w.home.teamId, competition: "Mixed",
      kickoffAt: new Date().toISOString(), predictionContract: NBA_PREDICTION_CONTRACT,
    })).rejects.toBeInstanceOf(TeamSportMismatchError);

    const draft = await w.save(101, 99);
    await w.repo.finalizeMatchResult(draft.matchResultId, FINALIZER, null, draft.contentDigest);
    await expect(w.save(102, 99, `FINAL:${draft.contentDigest}`)).rejects.toBeInstanceOf(NbaCorrectionNotAvailableError);
  });

  it("answers the portal and the player with the right status", () => {
    expect(statusForPredictionsError(new NbaResultTiedError())).toBe(400);
    expect(statusForPredictionsError(new TeamSportMismatchError())).toBe(400);
    expect(statusForPredictionsError(new NbaCorrectionNotAvailableError())).toBe(409);
  });
});
