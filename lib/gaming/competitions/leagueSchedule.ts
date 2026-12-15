export type LeagueMatch = Readonly<{
  round: number;
  home: number;
  away: number;
}>;

/**
 * Single round-robin over seeded team positions. An odd team count gives
 * one team a rest each round. Rounds describe match order, without dates.
 */
export function buildLeagueSchedule(teamCount: number): readonly LeagueMatch[] {
  if (!Number.isInteger(teamCount) || teamCount < 5 || teamCount > 10) {
    throw new RangeError("A league requires between 5 and 10 teams.");
  }

  const positions = Array.from({ length: teamCount }, (_, index) => index + 1);
  const rest = 0;
  if (teamCount % 2 !== 0) positions.push(rest);

  const matches: LeagueMatch[] = [];
  for (let round = 1; round < positions.length; round++) {
    const midpoint = positions.length / 2;
    for (let pair = 0; pair < midpoint; pair++) {
      const left = positions[pair];
      const right = positions[positions.length - pair - 1];
      if (left === rest || right === rest) continue;
      // Orient pairs on a circle so that each team is home for half its
      // games, except for one extra home or away game when the count is even.
      const distance = (right - left + teamCount) % teamCount;
      const swap = distance > teamCount / 2 || (distance === teamCount / 2 && left > right);
      matches.push({ round, home: swap ? right : left, away: swap ? left : right });
    }
    positions.splice(1, 0, positions.pop()!);
  }
  return matches;
}
