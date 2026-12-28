import levels from "../../public/niveles/sumazo.json";
import { replaySolo } from "./solo";
import type { Move } from "./types";

/** One level of Sumazo for one player, as public/niveles/sumazo.json has it (scripts/buildSumazoLevels.cjs builds the list). */
export interface SumazoLevel {
  scenarioId: string;
  scenarioVersion: number;
  seed: number;
  /** The number to reach on one square. */
  goal: number;
  /** The most moves it may take. */
  limit: number;
  /** The fewest moves a computer search found for this deal: a solve in as few or fewer earns the star. */
  knownMinimumMoves: number;
}

export const SUMAZO_LEVELS: SumazoLevel[] = levels;

export const findSumazoLevel = (levelId: string): SumazoLevel | undefined =>
  SUMAZO_LEVELS.find((level) => level.scenarioId === levelId);

/** The moves the level was solved in, or null when `path` does not solve it. */
export function solvedIn(level: SumazoLevel, path: readonly Move[]): number | null {
  try {
    const play = replaySolo(level.seed, path, { maxMoves: level.limit, goal: level.goal });
    return play.top >= level.goal ? path.length : null;
  } catch {
    return null;
  }
}
