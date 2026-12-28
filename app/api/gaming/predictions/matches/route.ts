import { NextResponse } from "next/server";
import { getSupabaseCredentials, buildPredictionsRepo } from "@/lib/gaming/predictions/httpAuth";
import { selectPublicMatches } from "@/lib/gaming/predictions/publicMatchList";
import { excludeFixtures } from "@/lib/gaming/predictions/fixtureExclusion";
import { PROGRESSIVE_PREDICTION_CONTRACT, hasLadderPrizes, computeLadderOffer } from "@/lib/gaming/predictions/prizeLadder";
import { hasProvisionalPrizes, provisionalPrizeMatchIds } from "@/lib/gaming/predictions/provisionalPrizes";
import { participationOpensAt } from "@/lib/gaming/predictions/participationWindow";

// This route has no dynamic path segment and never reads the request
// object, so Next.js would otherwise treat it as statically
// prerenderable at build time — hitting live Supabase during `next
// build` itself. It must always run per-request.
export const dynamic = "force-dynamic";

/**
 * GET /api/gaming/predictions/matches — public: every non-cancelled Match, its two
 * Teams (each with its currently-active selectable roster, for the
 * member-facing Goalscorer picker — grouped by Team, no free text),
 * its Venue Activations (with Venue coordinates/radius for client-side
 * distance display), configured Prize Tiers, and the current finalized
 * result if one exists. Under the progressive contract each activation also
 * carries its prize offer: the levels that can be attempted (a consecutive
 * prefix starting at Easy), their labels, the highest level, and the
 * fingerprint a member's submission must echo back. An activation whose
 * offer is not available (no prizes, or a gap) takes no new predictions. No Guest/member distinction — browsing is
 * open; submitting a Prediction (matches/[matchId]/predict) requires
 * authentication.
 */
export async function GET() {
  const credentials = getSupabaseCredentials();
  if (!credentials) {
    return NextResponse.json(
      { error: "Server misconfiguration: Supabase credentials not set." },
      { status: 500 }
    );
  }

  const repo = buildPredictionsRepo(credentials);
  // TEMPORARY, exact-id exclusion of the verified contract-test fixtures (see fixtureExclusionManifest.ts). It runs on the rows just read and
  // before the per-match fan-out below, so an excluded match costs no team, roster, activation, venue, tier or result query. Nothing is
  // deleted, and no match is ever excluded by name, date or age. Per-match routes (mine, predict, result) are not affected.
  const matches = excludeFixtures(
    selectPublicMatches(await repo.listMatches()),
    "matches",
    (match) => match.matchId
  );

  // A public roster entry is the id, the name and the squad number: nothing else about a player (not the position, not where the roster
  // was read) is exposed here.
  // The matches whose prizes are only PROPOSED (named exactly in GAMING_PROVISIONAL_PRIZE_MATCH_IDS, unset by default): the page then says so wherever
  // it lists the prizes and before anything is sent. It is a notice only; nothing about the offer or its evaluation changes.
  const provisional = provisionalPrizeMatchIds();
  // Everything is read for all the matches at once: a fixed number of requests in three rounds, however many matches and venues there are.
  const matchIds = matches.map((match) => match.matchId);
  const teamIds = matches.flatMap((match) => [match.homeTeamId, match.awayTeamId]);
  const [teams, players, activations, results] = await Promise.all([
    repo.getTeamsByIds(teamIds),
    repo.listPlayersForTeams(teamIds),
    repo.listVenueActivationsForMatches(matchIds),
    repo.getCurrentFinalizedMatchResults(matchIds),
  ]);
  const [venues, tiers] = await Promise.all([
    repo.getVenuesByIds(activations.map((activation) => activation.venueId)),
    repo.listPrizeTiersForActivations(activations.map((activation) => activation.venueActivationId)),
  ]);
  const teamById = new Map(teams.map((team) => [team.teamId, team]));
  const venueById = new Map(venues.map((venue) => [venue.venueId, venue]));
  const rosterOf = (teamId: string) =>
    players
      .filter((p) => p.teamId === teamId && p.active)
      .map((p) => ({ playerId: p.playerId, name: p.name, jerseyNumber: p.jerseyNumber ?? null }));

  const result = matches.map((match) => {
      const homeTeam = teamById.get(match.homeTeamId);
      const awayTeam = teamById.get(match.awayTeamId);
      const venueActivations = activations
        .filter((activation) => activation.matchId === match.matchId)
        .map((activation) => {
          const venue = venueById.get(activation.venueId);
          // the order listPrizeTiersForActivation gives
          const prizeTiers = tiers
            .filter((tier) => tier.venueActivationId === activation.venueActivationId)
            .sort((a, b) => (a.correctDimensionCount ?? 0) - (b.correctDimensionCount ?? 0) || (a.ladderLevel ?? 0) - (b.ladderLevel ?? 0));
          return {
            venueActivationId: activation.venueActivationId,
            enabled: activation.enabled,
            venue: venue
              ? {
                  venueId: venue.venueId,
                  name: venue.name,
                  latitude: venue.latitude,
                  longitude: venue.longitude,
                  radiusMeters: venue.radiusMeters,
                  active: venue.active,
                }
              : null,
            prizeTiers: prizeTiers.map((tier) => ({
              prizeTierId: tier.prizeTierId,
              correctDimensionCount: tier.correctDimensionCount,
              ladderLevel: tier.ladderLevel,
              prizeLabel: tier.prizeLabel,
            })),
            offer:
              hasLadderPrizes(match.predictionContract)
                ? computeLadderOffer(prizeTiers, match.predictionContract)
                : null,
          };
        });

      const currentResult = results.find((r) => r.matchId === match.matchId) ?? null;

      return {
        matchId: match.matchId,
        homeTeam: homeTeam
          ? {
              teamId: homeTeam.teamId,
              name: homeTeam.name,
              players: rosterOf(homeTeam.teamId),
            }
          : null,
        awayTeam: awayTeam
          ? {
              teamId: awayTeam.teamId,
              name: awayTeam.name,
              players: rosterOf(awayTeam.teamId),
            }
          : null,
        competition: match.competition,
        kickoffAt: match.kickoffAt,
        cancelledAt: match.cancelledAt,
        predictionContract: match.predictionContract,
        provisionalPrizes: hasProvisionalPrizes(match.matchId, provisional),
        // When the approved participation window of this match opens (ISO), or null: information for the page; the server refuses before it.
        participationOpensAt: participationOpensAt(match.kickoffAt)?.toISOString() ?? null,
        finalized: currentResult !== null,
        finalResult: currentResult
          ? { homeScore: currentResult.homeScore, awayScore: currentResult.awayScore }
          : null,
        venueActivations,
      };
  });

  return NextResponse.json({ matches: result });
}
