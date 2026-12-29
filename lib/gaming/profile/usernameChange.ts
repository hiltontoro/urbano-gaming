import { cleanDisplayName } from "../displayName";
import { usernameProblem } from "../nameRules";

/**
 * How long a username stays after a change that counts. The rule itself lives in the database (migration
 * 20261231213000_member_username_change_limit); this only reads it, so that the profile page can say it beforehand.
 */
export const USERNAME_CHANGE_DAYS = 30;

export type UsernameChange = {
  /** Until when it cannot be changed again; null when it can be changed now. */
  availableAt: string | null;
  /** Does the next change start the 30 days? Not when the present name is one today's rules would not accept. */
  counts: boolean;
};

export function usernameChange(
  row: { display_name: string; display_name_key: string | null; display_name_changed_at: string | null },
  now = Date.now()
): UsernameChange {
  // As GET /api/gaming/member decides which names have to change: no key (repeated from before), or refused today.
  const counts = row.display_name_key !== null && usernameProblem(cleanDisplayName(row.display_name)) === null;
  const until = counts && row.display_name_changed_at
    ? Date.parse(row.display_name_changed_at) + USERNAME_CHANGE_DAYS * 24 * 60 * 60 * 1000
    : NaN;
  return { availableAt: until > now ? new Date(until).toISOString() : null, counts };
}
