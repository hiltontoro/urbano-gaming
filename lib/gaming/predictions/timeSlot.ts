import type { PredictionsRepository } from "./db/predictionsRepository";

/**
 * One match per time slot, per venue. At a venue with `slotMinutes`, two matches whose kickoffs are closer than that cannot both be held by one
 * member. The database refuses it (trigger predictions_slot_guard); this module only says, for one match, which of its venues the member has
 * already used up, so the page can say so before anything is filled in.
 */

export function kickoffsClash(a: string, b: string, slotMinutes: number): boolean {
  return Math.abs(new Date(a).getTime() - new Date(b).getTime()) < slotMinutes * 60_000;
}

export interface SlotTaken {
  venueActivationId: string;
  matchId: string;
  homeTeam: string | null;
  awayTeam: string | null;
  kickoffAt: string;
  /** true while the chosen match has not started, so the member may still remove it and choose this one. */
  changeable: boolean;
}

export interface SlotView {
  minutes: number;
  taken: SlotTaken[];
}

/** null when no venue of this match has the rule. */
export async function buildSlotView(repo: PredictionsRepository, matchId: string, gamingMemberId: string, now: Date = new Date()): Promise<SlotView | null> {
  const activations = await repo.listVenueActivationsForMatch(matchId);
  if (activations.length === 0) return null;
  const venues = await repo.getVenuesByIds(activations.map((activation) => activation.venueId));
  const minutesByVenue = new Map(venues.filter((venue) => venue.slotMinutes).map((venue) => [venue.venueId, venue.slotMinutes as number]));
  if (minutesByVenue.size === 0) return null;
  const view: SlotView = { minutes: Math.max(...minutesByVenue.values()), taken: [] };

  const [match, own] = await Promise.all([repo.getMatchById(matchId), repo.listPredictionsForMember(gamingMemberId, 50)]);
  const others = own.filter((prediction) => prediction.gamingMemberId === gamingMemberId && prediction.matchId !== matchId);
  if (!match || others.length === 0) return view;

  const [otherMatches, otherActivations] = await Promise.all([
    repo.getMatchesByIds(others.map((prediction) => prediction.matchId)),
    repo.getVenueActivationsByIds(others.map((prediction) => prediction.venueActivationId)),
  ]);
  const teams = await repo.getTeamsByIds(otherMatches.flatMap((other) => [other.homeTeamId, other.awayTeamId]));
  const teamName = new Map(teams.map((team) => [team.teamId, team.name]));
  const matchById = new Map(otherMatches.map((other) => [other.matchId, other]));
  const venueOf = new Map(otherActivations.map((activation) => [activation.venueActivationId, activation.venueId]));

  for (const activation of activations) {
    const minutes = minutesByVenue.get(activation.venueId);
    if (!minutes) continue;
    for (const prediction of others) {
      const other = matchById.get(prediction.matchId);
      if (!other || other.cancelledAt || venueOf.get(prediction.venueActivationId) !== activation.venueId) continue;
      if (!kickoffsClash(match.kickoffAt, other.kickoffAt, minutes)) continue;
      view.taken.push({
        venueActivationId: activation.venueActivationId,
        matchId: other.matchId,
        homeTeam: teamName.get(other.homeTeamId) ?? null,
        awayTeam: teamName.get(other.awayTeamId) ?? null,
        kickoffAt: other.kickoffAt,
        changeable: now.getTime() < new Date(other.kickoffAt).getTime(),
      });
      break;
    }
  }
  return view;
}
