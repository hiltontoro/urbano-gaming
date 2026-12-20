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

/** A round played by sides: what each member of the winning side gets. */
export const CHALLENGE_SIDE_POINTS = 10;

/** TD-1 to TD-4: Truth or Dare. */
export const TRUTH_OR_DARE_CHOOSE_SECONDS = 15;
export const TRUTH_OR_DARE_PERFORM_SECONDS = 120;
export const TRUTH_OR_DARE_VOTE_SECONDS = 20;
export const TRUTH_OR_DARE_FULFILLED_POINTS = 3;
export const TRUTH_OR_DARE_FAILED_POINTS = -3;

/** DU-2 to DU-4: the Duel. */
export const DUEL_READY_SECONDS = 5;
export const DUEL_QUESTIONS = 3;
export const DUEL_QUESTION_SECONDS = 15;
/** The pause after a duel question closes, to see who took it. */
export const DUEL_BETWEEN_SECONDS = 2;
export const DUEL_WIN_POINTS = 3;
export const DUEL_LOSS_POINTS = -1;
/** Founder, 2026-12-14: the player in turn picks the kind of duel; these are the waits of the ones without questions. */
export const DUEL_PICK_SECONDS = 20;
export const DUEL_CLOCK_SECONDS = 60;
export const DUEL_CHUG_SECONDS = 120;

/** CF-5: a stealing duel. */
export const DUEL_CHOOSE_SECONDS = 15;
export const DUEL_STEAL_POINTS = 5;

/** CF-3 */
export const DEFAULT_SPICE = 2;

/** RL-2, RL-3: the Roulette. Speeds are degrees per second. */
export const ROULETTE_SECONDS = 10;
export const ROULETTE_LATENCY_WINDOW_MS = 250;
export const ROULETTE_MIN_SPEED = 150;
export const ROULETTE_MAX_SPEED = 210;

/** SP-5: a Choice space. */
export const CHOICE_SECONDS = 15;


/** Adult mode: points for taking the shot yourself. */
export const SHOT_TAKE_POINTS = 3;

/** From this many participants, a side of two plays as impostors. */
export const IMPOSTOR_MIN_PLAYERS = 8;

/** RC-1, catalog: the waits of a round challenge. */
export const CHALLENGE_READY_SECONDS = 3;
/**
 * Founder, 2026-12-19: the games where everybody makes something (selfie, drawing, words, vote) show no countdown: nobody is
 * hurried. The host closes a step with whoever took part; this long wait only keeps a room from staying stuck for ever.
 */
export const CHALLENGE_CREATE_SECONDS = 600;
export const CHALLENGE_WRITE_SECONDS = CHALLENGE_CREATE_SECONDS;
export const CHALLENGE_DRAW_SECONDS = CHALLENGE_CREATE_SECONDS;
export const CHALLENGE_SELFIE_SECONDS = CHALLENGE_CREATE_SECONDS;
export const CHALLENGE_PAINT_SECONDS = CHALLENGE_CREATE_SECONDS;
export const CHALLENGE_CAPTION_SECONDS = CHALLENGE_CREATE_SECONDS;
/** A selfie game needs at least this many selfies to be worth playing. */
export const SELFIE_MINIMUM = 2;
/**
 * Founder, 2026-12-19: a game of the round is played and scored when at least two people took part, whatever its minimum to
 * start (RC-2). Whoever did not take part scores nothing, so one person who does not post can no longer cancel it for the rest.
 */
export const CHALLENGE_MIN_TOOK_PART = 2;
/** Founder, 2026-12-14: at most one selfie game in this many round games. */
export const SELFIE_GAME_SPACING = 5;
/** The countdown once both duelists are ready. */
export const DUEL_COUNTDOWN_SECONDS = 3;
export const CHALLENGE_VOTE_SECONDS = CHALLENGE_CREATE_SECONDS;
export const CHALLENGE_PICK_SECONDS = 20;
export const CHALLENGE_TAP_SECONDS = 60;
export const CHALLENGE_TAP_TARGET_MS = 10000;
export const CHALLENGE_QUIZ_QUESTION_SECONDS = 15;
export const CHALLENGE_MATH_QUESTIONS = 5;
export const CHALLENGE_TRUE_FALSE_QUESTIONS = 6;

/** AI-5: a decree after the challenge of every third round. */
export const DECREE_EVERY_ROUNDS = 3;

/** SC-3: each final award (founder, 2026-12-11). */
export const AWARD_POINTS = 5;

/** RC-5: user-written text. */
export const CHALLENGE_ENTRY_MAX_LENGTH = 140;

/** Catalog P-09 and P-10: the challenges with a rule of their own. */
export const LONELY_NUMBER_MAX = 10;
export const LONELY_NUMBER_POINTS = 10;
export const SAFE_POINTS = 3;
export const RISKY_WIN_POINTS = 10;
export const RISKY_LOSS_POINTS = -5;
