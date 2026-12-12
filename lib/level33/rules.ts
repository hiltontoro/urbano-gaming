/**
 * URBANO Level 33 — fixed rule constants (Product/Level_33_Experience.md).
 *
 * Every number here is a STARTING value for the first rehearsal (spec,
 * "Numbers"). Changing one is a tuning decision recorded in the spec's
 * section 17, never a silent edit.
 */

/** RM-3 */
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 12;

/** CF: the rounds a host may choose. */
export const ROUND_OPTIONS = [5, 10, 15] as const;
export const DEFAULT_ROUNDS = 10;

/** TN-2: a single six-sided die. */
export const DIE_SIDES = 6;

/** TN-4: time to tap Roll. TN-5: time to choose a route. */
export const ROLL_SECONDS = 20;
export const ROUTE_SECONDS = 15;

/** TN-8: missed actions in a row before a player becomes automatic. */
export const MISSED_ACTIONS_TO_AUTOMATIC = 2;

/** SP-7 / OP-1: a score never goes below this. */
export const SCORE_FLOOR = 0;

/**
 * RC-3: points of a round challenge. Podium: 1st, 2nd, 3rd. Match: each
 * player who chose what most players chose. Round challenges are the main
 * source of points (founder, 2026-12-11).
 */
export const CHALLENGE_PODIUM_POINTS = [10, 6, 3] as const;
export const CHALLENGE_MATCH_POINTS = 5;
