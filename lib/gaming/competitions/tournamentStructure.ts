import { buildKnockoutBracket, type KnockoutMatch } from "./knockoutBracket";
import { buildLeagueSchedule, type LeagueMatch } from "./leagueSchedule";

export type TournamentStructure =
  | Readonly<{ kind: "KNOCKOUT"; teamCount: 4 | 8 | 16 }>
  | Readonly<{ kind: "LEAGUE"; teamCount: 5 | 6 | 7 | 8 | 9 | 10 }>;

export type TournamentPlan =
  | Readonly<{ kind: "KNOCKOUT"; teamCount: number; matches: readonly KnockoutMatch[] }>
  | Readonly<{ kind: "LEAGUE"; teamCount: number; matches: readonly LeagueMatch[] }>;

export function buildTournamentPlan(structure: TournamentStructure): TournamentPlan {
  switch (structure.kind) {
    case "KNOCKOUT":
      return { ...structure, matches: buildKnockoutBracket(structure.teamCount) };
    case "LEAGUE":
      return { ...structure, matches: buildLeagueSchedule(structure.teamCount) };
  }
}

export function isTournamentStructure(value: unknown): value is TournamentStructure {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 2) return false;
  const { kind, teamCount } = value as Record<string, unknown>;
  if (typeof teamCount !== "number" || !Number.isInteger(teamCount)) return false;
  return kind === "KNOCKOUT" ? [4, 8, 16].includes(teamCount)
    : kind === "LEAGUE" && teamCount >= 5 && teamCount <= 10;
}
