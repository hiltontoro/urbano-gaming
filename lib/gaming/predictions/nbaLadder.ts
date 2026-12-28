/**
 * URBANO Score — the NBA prediction rules (Founder decisions, 2026-12-27).
 *
 * Three consecutive levels and a single prize, the highest level won:
 *   1 Winner
 *   2 Winning margin, by band
 *   3 Total points of both teams, by band
 * The final score counts, overtime included. NBA only.
 *
 * Pure rules: no database, no prizes, no football types.
 */

export const NBA_PREDICTION_CONTRACT = "SCORE_NBA_WINNER_MARGIN_TOTAL_V1" as const;

export type NbaSide = "HOME" | "AWAY";
export type NbaLevel = 1 | 2 | 3;
export type NbaWonLevel = 0 | NbaLevel;

/** A band holds both ends; `max: null` has no upper end. The bands of one list cover every value once. */
export interface NbaBand {
  key: string;
  min: number;
  max: number | null;
}

export const NBA_MARGIN_BANDS: readonly NbaBand[] = [
  { key: "M1_3", min: 1, max: 3 },
  { key: "M4_6", min: 4, max: 6 },
  { key: "M7_9", min: 7, max: 9 },
  { key: "M10_12", min: 10, max: 12 },
  { key: "M13_15", min: 13, max: 15 },
  { key: "M16_UP", min: 16, max: null },
];

export const NBA_TOTAL_BANDS: readonly NbaBand[] = [
  { key: "T_UP_TO_209", min: 0, max: 209 },
  { key: "T210_219", min: 210, max: 219 },
  { key: "T220_229", min: 220, max: 229 },
  { key: "T230_239", min: 230, max: 239 },
  { key: "T240_UP", min: 240, max: null },
];

/** A category above the attempted level is absent, never null. */
export interface NbaAnswers {
  attemptedLevel: NbaLevel;
  winner: NbaSide;
  marginBand?: string;
  totalBand?: string;
}

export interface NbaOutcome {
  winnerCorrect: boolean;
  /** null: the category was not attempted. */
  marginCorrect: boolean | null;
  totalCorrect: boolean | null;
  attemptedLevel: NbaLevel;
  wonLevel: NbaWonLevel;
}

export class NbaAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NbaAnswerError";
  }
}

function bandKey(label: string, value: unknown, bands: readonly NbaBand[]): string {
  if (typeof value !== "string" || !bands.some((band) => band.key === value)) {
    throw new NbaAnswerError(`${label} must be one of the offered ranges.`);
  }
  return value;
}

export function parseNbaAnswers(input: unknown): NbaAnswers {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new NbaAnswerError("The prediction must be an object.");
  }
  const value = input as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (!["attemptedLevel", "winner", "marginBand", "totalBand"].includes(key)) {
      throw new NbaAnswerError(`The prediction carries an unexpected field "${key}".`);
    }
  }
  const attemptedLevel = value.attemptedLevel;
  if (attemptedLevel !== 1 && attemptedLevel !== 2 && attemptedLevel !== 3) {
    throw new NbaAnswerError("attemptedLevel must be 1, 2 or 3.");
  }
  if (value.winner !== "HOME" && value.winner !== "AWAY") {
    throw new NbaAnswerError("winner must be HOME or AWAY.");
  }
  if (attemptedLevel < 2 && "marginBand" in value) {
    throw new NbaAnswerError("marginBand belongs to level 2, which was not attempted.");
  }
  if (attemptedLevel < 3 && "totalBand" in value) {
    throw new NbaAnswerError("totalBand belongs to level 3, which was not attempted.");
  }
  const answers: NbaAnswers = { attemptedLevel, winner: value.winner };
  if (attemptedLevel >= 2) answers.marginBand = bandKey("marginBand", value.marginBand, NBA_MARGIN_BANDS);
  if (attemptedLevel >= 3) answers.totalBand = bandKey("totalBand", value.totalBand, NBA_TOTAL_BANDS);
  return answers;
}

/** The answers of a stored NBA participation. */
export function nbaAnswersOf(stored: {
  attemptedLevel: number | null;
  nbaWinner?: NbaSide | null;
  nbaMarginBand?: string | null;
  nbaTotalBand?: string | null;
}): NbaAnswers {
  return parseNbaAnswers({
    attemptedLevel: stored.attemptedLevel,
    winner: stored.nbaWinner,
    ...(stored.nbaMarginBand ? { marginBand: stored.nbaMarginBand } : {}),
    ...(stored.nbaTotalBand ? { totalBand: stored.nbaTotalBand } : {}),
  });
}

export function sameNbaAnswers(a: NbaAnswers, b: NbaAnswers): boolean {
  return a.attemptedLevel === b.attemptedLevel && a.winner === b.winner && a.marginBand === b.marginBand && a.totalBand === b.totalBand;
}

/** What a member reads back of their own NBA participation: no location evidence, no empty categories. */
export function nbaPredictionView(stored: {
  predictionId: string;
  matchId: string;
  venueActivationId: string;
  attemptedLevel: number | null;
  nbaWinner?: NbaSide | null;
  nbaMarginBand?: string | null;
  nbaTotalBand?: string | null;
  createdAt: string;
  updatedAt: string;
}) {
  return {
    predictionId: stored.predictionId,
    matchId: stored.matchId,
    venueActivationId: stored.venueActivationId,
    predictionContract: NBA_PREDICTION_CONTRACT,
    ...nbaAnswersOf(stored),
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };
}

export function nbaBandOf(value: number, bands: readonly NbaBand[]): string {
  const band = bands.find((candidate) => value >= candidate.min && (candidate.max === null || value <= candidate.max));
  if (!band) throw new NbaAnswerError(`No range holds ${value}.`);
  return band.key;
}

/** `final` is the official final score, overtime included. An NBA game cannot end tied. */
export function evaluateNbaPrediction(answers: NbaAnswers, final: { home: number; away: number }): NbaOutcome {
  for (const points of [final.home, final.away]) {
    if (!Number.isInteger(points) || points < 0) throw new NbaAnswerError("Points must be whole numbers, zero or more.");
  }
  if (final.home === final.away) throw new NbaAnswerError("An NBA game cannot end tied.");

  const winnerCorrect = answers.winner === (final.home > final.away ? "HOME" : "AWAY");
  const marginCorrect = answers.attemptedLevel >= 2
    ? answers.marginBand === nbaBandOf(Math.abs(final.home - final.away), NBA_MARGIN_BANDS)
    : null;
  const totalCorrect = answers.attemptedLevel >= 3
    ? answers.totalBand === nbaBandOf(final.home + final.away, NBA_TOTAL_BANDS)
    : null;

  let wonLevel: NbaWonLevel = 0;
  if (winnerCorrect) wonLevel = 1;
  if (wonLevel === 1 && marginCorrect === true) wonLevel = 2;
  if (wonLevel === 2 && totalCorrect === true) wonLevel = 3;

  return { winnerCorrect, marginCorrect, totalCorrect, attemptedLevel: answers.attemptedLevel, wonLevel };
}
