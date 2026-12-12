/** A bracket slot is assigned from the draw or filled by a previous match winner. */
export type KnockoutSlot =
  | { readonly kind: "DRAW_POSITION"; readonly position: number }
  | { readonly kind: "WINNER"; readonly round: number; readonly match: number };

export type KnockoutMatch = Readonly<{
  round: number;
  match: number;
  teamA: KnockoutSlot;
  teamB: KnockoutSlot;
}>;

/**
 * Build a single-elimination bracket from draw positions. This is topology
 * only. A format still needs its own creation, draw and fixture support.
 */
export function buildKnockoutBracket(teamCount: number): readonly KnockoutMatch[] {
  if (teamCount !== 4 && teamCount !== 8 && teamCount !== 16) {
    throw new RangeError("A knockout bracket without byes requires 4, 8 or 16 teams.");
  }

  const matches: KnockoutMatch[] = [];
  for (let round = 1, count = teamCount / 2; count >= 1; round++, count /= 2) {
    for (let match = 1; match <= count; match++) {
      const slot = (position: number): KnockoutSlot => round === 1
        ? { kind: "DRAW_POSITION", position }
        : { kind: "WINNER", round: round - 1, match: position };
      matches.push({ round, match, teamA: slot(2 * match - 1), teamB: slot(2 * match) });
    }
  }
  return matches;
}
