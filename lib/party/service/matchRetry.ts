import type { Match } from "../../papelitos/types";
import { MatchVersionConflictError, type PartyRepository, type StoredMatch } from "../db/partyRepository";

/**
 * Read the match, apply a rule, save. A match is one document with a version, so
 * when two phones act at once one save wins and the other reads again and
 * decides again from what is really there.
 *
 * A whole table acts at once ("everybody write your slips now"): with N writers
 * the last one can need N attempts, so the limit is above the largest game (20),
 * and each retry waits a short random moment so they stop colliding.
 */
export const MAX_MATCH_SAVE_ATTEMPTS = 30;

export type RetryPause = (attempt: number) => Promise<void>;

export const jitteredPause: RetryPause = (attempt) =>
  new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(attempt, 10) * 15));

/**
 * `load` returns the match to act on, or null when there is nothing to do.
 * `apply` returns the next state; returning the same state (a repeated tap, a
 * retried request) saves nothing.
 */
export function saveWithRetry(
  repo: PartyRepository,
  load: () => Promise<StoredMatch | null>,
  apply: (match: Match) => Match,
  pause: RetryPause = jitteredPause
): Promise<StoredMatch | null> {
  return retrySave(load, apply, (stored, next) => repo.saveMatch(stored.match.id, stored.version, next), pause);
}

/** The same loop for any game's match document. */
export async function retrySave<M, S extends { match: M; version: number }>(
  load: () => Promise<S | null>,
  apply: (match: M) => M,
  save: (stored: S, next: M) => Promise<S>,
  pause: RetryPause = jitteredPause
): Promise<S | null> {
  for (let attempt = 1; attempt <= MAX_MATCH_SAVE_ATTEMPTS; attempt++) {
    const stored = await load();
    if (!stored) return null;
    const next = apply(stored.match);
    if (JSON.stringify(next) === JSON.stringify(stored.match)) return stored;
    try {
      return await save(stored, next);
    } catch (err) {
      if (!(err instanceof MatchVersionConflictError)) throw err;
      await pause(attempt);
    }
  }
  throw new MatchVersionConflictError();
}
