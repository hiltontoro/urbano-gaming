/**
 * Who may open a TOURNAMENT table: only a competition organizer. A tournament table is a game run for other people (blinds that
 * rise on a clock, a table that ends by itself, places recorded), so it is not for every host; the same people who run a competition
 * run one. "Organizer" is exactly what Competitions already answers (hasOrganizerAccess, the same question the Home asks): a signed-in
 * member who organizes a competition they may still open. Competitions owns that answer; Poker only asks it.
 *
 * Fail closed: Competitions not ready on this server, no member with a profile, or any trouble asking all REFUSE. An ordinary table
 * and a table with history never get here — only the request that carries a `tournament`.
 */
export type TournamentOpening =
  | { allowed: true }
  | { allowed: false; status: 401 | 403 | 503; error: string; code: "ORGANIZER_REQUIRED" | "TOURNAMENTS_UNAVAILABLE" };

export interface TournamentOrganizerChecks {
  /** Whether the Competitions side is switched on for this server (COMPETITIONS_SCHEMA_READY). */
  competitionsReady: boolean;
  /** The signed-in member's id (an account with a profile), or null. */
  resolveMemberId: () => Promise<string | null>;
  /** Competitions' own answer for that member. */
  isOrganizer: (gamingMemberId: string) => Promise<boolean>;
}

export const TOURNAMENT_ORGANIZER_MESSAGE = "Tournament tables are for competition organizers.";

export async function mayOpenTournamentTable(checks: TournamentOrganizerChecks): Promise<TournamentOpening> {
  const unavailable: TournamentOpening = {
    allowed: false,
    status: 503,
    error: "Tournament tables are not available right now.",
    code: "TOURNAMENTS_UNAVAILABLE",
  };
  if (!checks.competitionsReady) return unavailable;
  try {
    const memberId = await checks.resolveMemberId();
    if (!memberId) return { allowed: false, status: 403, error: TOURNAMENT_ORGANIZER_MESSAGE, code: "ORGANIZER_REQUIRED" };
    if ((await checks.isOrganizer(memberId)) !== true) {
      return { allowed: false, status: 403, error: TOURNAMENT_ORGANIZER_MESSAGE, code: "ORGANIZER_REQUIRED" };
    }
    return { allowed: true };
  } catch {
    return unavailable;
  }
}
