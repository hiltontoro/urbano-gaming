import type { CompetitionsRepository } from "./db/competitionsRepository";
import type { FixtureState } from "./types";

/** A match in one of these states is still to be played. */
const AHEAD: FixtureState[] = ["SCHEDULED", "ROSTER_DECLARED", "CHECKIN_OPEN"];

export interface SoccerAgendaItem {
  competitionId: string;
  code: string;
  name: string;
  team: string;
  /** null while the other team is not decided. */
  opponent: string | null;
  /** null when the teams arrange the match themselves. */
  scheduledAt: string | null;
  /** The competition has no matches yet: `scheduledAt` is when it starts. */
  starts?: boolean;
}

/** The soccer matches still ahead of the teams this member plays in. Nothing here that the competition's own page does not show them. */
export async function soccerAgenda(repo: CompetitionsRepository, gamingMemberId: string): Promise<SoccerAgendaItem[]> {
  const ids = await repo.listCompetitionIdsInvolvingMember(gamingMemberId);
  const perCompetition = await Promise.all(
    ids.map(async (competitionId) => {
      const competition = await repo.getCompetitionById(competitionId);
      if (!competition || competition.state === "CANCELLED_WITHOUT_CHAMPION") return [];
      const membership = await repo.getMyTeamMembership(competitionId, gamingMemberId);
      if (!membership) return [];
      const mine = membership.competitionTeamId;
      const [teams, fixtures] = await Promise.all([repo.getCompetitionTeams(competitionId), repo.getCompetitionFixtures(competitionId)]);
      const nameOf = (id: string | null) => teams.find((t) => t.competitionTeamId === id)?.name ?? null;
      if (!fixtures.length && competition.startsAt && Date.parse(competition.startsAt) > Date.now()) {
        return [{ competitionId, code: competition.publicCode, name: competition.name, team: nameOf(mine) ?? "", opponent: null, scheduledAt: competition.startsAt, starts: true }];
      }
      return fixtures
        .filter((f) => AHEAD.includes(f.state) && (f.teamACompetitionTeamId === mine || f.teamBCompetitionTeamId === mine))
        .map((f) => ({
          competitionId,
          code: competition.publicCode,
          name: competition.name,
          team: nameOf(mine) ?? "",
          opponent: nameOf(f.teamACompetitionTeamId === mine ? f.teamBCompetitionTeamId : f.teamACompetitionTeamId),
          scheduledAt: f.scheduledAt,
        }));
    })
  );
  return perCompetition.flat();
}
