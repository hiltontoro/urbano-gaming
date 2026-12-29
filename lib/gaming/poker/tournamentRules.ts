import type { PokerBlindLevel, PokerTableRecord, PokerTournamentConfig, PokerTournamentView } from "./types";

/**
 * The pure rules of a tournament table (see tournament.ts for what a tournament table is): checking the settings a host sends,
 * the blind ladder and its clock, and what the table tells everybody about it. No database, no clock of its own: the time is
 * always passed in.
 */
/** The three speeds the plan offers: minutes per level. */
export const TOURNAMENT_PRESET_MINUTES = { quick: 10, standard: 15, slow: 20 } as const;
export type TournamentPreset = keyof typeof TOURNAMENT_PRESET_MINUTES;

/** The standard ladder, sized for 1,000 chips (100 big blinds at the first level). Editable per tournament. */
export const DEFAULT_TOURNAMENT_LEVELS: ReadonlyArray<PokerBlindLevel> = [
  { smallBlind: 5, bigBlind: 10 },
  { smallBlind: 10, bigBlind: 20 },
  { smallBlind: 15, bigBlind: 30 },
  { smallBlind: 25, bigBlind: 50 },
  { smallBlind: 50, bigBlind: 100 },
  { smallBlind: 75, bigBlind: 150 },
  { smallBlind: 100, bigBlind: 200 },
  { smallBlind: 150, bigBlind: 300 },
  { smallBlind: 200, bigBlind: 400 },
  { smallBlind: 300, bigBlind: 600 },
];

const MAX_LEVELS = 40;
const MAX_LEVEL_MINUTES = 120;
const MAX_TIME_LIMIT_MINUTES = 720;
/** Largest blind a host may type. */
const MAX_BLIND = 100_000_000;
/** Past the ladder the blinds stop growing here (the database holds an integer), long after any table has finished. */
const MAX_RISEN_BLIND = 1_000_000_000;

function fail(message: string): never {
  // The create route answers any message that starts with "Poker table" as a 400 the host can read.
  throw new Error(`Poker table tournament ${message}`);
}

function isWhole(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

/**
 * The tournament settings a host sent, checked and completed. Every part is optional: with nothing given the table is a
 * standard-speed (15 minutes a level) last-player-standing tournament on the standard ladder, with no time limit.
 */
export function parseTournamentInput(input: unknown, maxSeats: number): PokerTournamentConfig {
  if (input === null || typeof input !== "object" || Array.isArray(input)) fail("settings must be an object.");
  const raw = input as Record<string, unknown>;

  let levelMinutes: number = TOURNAMENT_PRESET_MINUTES.standard;
  if (raw.preset !== undefined) {
    if (typeof raw.preset !== "string" || !Object.prototype.hasOwnProperty.call(TOURNAMENT_PRESET_MINUTES, raw.preset)) {
      fail("speed must be quick, standard or slow.");
    }
    levelMinutes = TOURNAMENT_PRESET_MINUTES[raw.preset as TournamentPreset];
  }
  if (raw.levelMinutes !== undefined) {
    if (!isWhole(raw.levelMinutes) || raw.levelMinutes < 1 || raw.levelMinutes > MAX_LEVEL_MINUTES) {
      fail(`level length must be a whole number of minutes between 1 and ${MAX_LEVEL_MINUTES}.`);
    }
    levelMinutes = raw.levelMinutes;
  }

  let levels: PokerBlindLevel[] = DEFAULT_TOURNAMENT_LEVELS.map((level) => ({ ...level }));
  if (raw.levels !== undefined) {
    if (!Array.isArray(raw.levels) || raw.levels.length < 1 || raw.levels.length > MAX_LEVELS) {
      fail(`blind levels must be a list of 1 to ${MAX_LEVELS} levels.`);
    }
    levels = raw.levels.map((entry: unknown) => {
      const level = entry as { smallBlind?: unknown; bigBlind?: unknown } | null;
      if (
        level === null ||
        typeof level !== "object" ||
        !isWhole(level.smallBlind) ||
        !isWhole(level.bigBlind) ||
        level.smallBlind <= 0 ||
        level.bigBlind <= level.smallBlind ||
        level.bigBlind > MAX_BLIND
      ) {
        fail("each blind level needs a whole small blind above zero and a bigger whole big blind.");
      }
      return { smallBlind: level.smallBlind, bigBlind: level.bigBlind };
    });
    for (let i = 1; i < levels.length; i++) {
      if (levels[i].smallBlind <= levels[i - 1].smallBlind || levels[i].bigBlind <= levels[i - 1].bigBlind) {
        fail("blind levels must rise: each level needs bigger blinds than the one before.");
      }
    }
  }

  const mostAdvancing = Math.max(1, maxSeats - 1);
  let advanceCount = 1;
  if (raw.advanceCount !== undefined) {
    if (!isWhole(raw.advanceCount) || raw.advanceCount < 1 || raw.advanceCount > mostAdvancing) {
      fail(`players who advance must be a whole number between 1 and ${mostAdvancing}.`);
    }
    advanceCount = raw.advanceCount;
  }

  let timeLimitMinutes: number | null = null;
  if (raw.timeLimitMinutes !== undefined && raw.timeLimitMinutes !== null) {
    if (!isWhole(raw.timeLimitMinutes) || raw.timeLimitMinutes < 1 || raw.timeLimitMinutes > MAX_TIME_LIMIT_MINUTES) {
      fail(`time limit must be a whole number of minutes between 1 and ${MAX_TIME_LIMIT_MINUTES}.`);
    }
    timeLimitMinutes = raw.timeLimitMinutes;
  }

  let firstLevelMinutes: number | undefined;
  if (raw.firstLevelMinutes !== undefined && raw.firstLevelMinutes !== null) {
    if (!isWhole(raw.firstLevelMinutes) || raw.firstLevelMinutes < 1 || raw.firstLevelMinutes > MAX_LEVEL_MINUTES) {
      fail(`first level length must be a whole number of minutes between 1 and ${MAX_LEVEL_MINUTES}.`);
    }
    firstLevelMinutes = raw.firstLevelMinutes;
  }

  return { levels, levelMinutes, advanceCount, timeLimitMinutes, ...(firstLevelMinutes ? { firstLevelMinutes } : {}) };
}

/**
 * The stored setting, read back. Anything that is not a well-formed tournament (an old row, a value written by hand) reads as no
 * tournament at all rather than as a table that cannot be dealt.
 */
export function readTournamentConfig(value: unknown): PokerTournamentConfig | null {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.levels) || raw.levels.length < 1) return null;
  const levels: PokerBlindLevel[] = [];
  for (const entry of raw.levels as Array<{ smallBlind?: unknown; bigBlind?: unknown } | null>) {
    if (!entry || !isWhole(entry.smallBlind) || !isWhole(entry.bigBlind) || entry.smallBlind <= 0 || entry.bigBlind <= entry.smallBlind) {
      return null;
    }
    levels.push({ smallBlind: entry.smallBlind, bigBlind: entry.bigBlind });
  }
  if (!isWhole(raw.levelMinutes) || raw.levelMinutes < 1) return null;
  if (!isWhole(raw.advanceCount) || raw.advanceCount < 1) return null;
  const timeLimitMinutes = raw.timeLimitMinutes === null || raw.timeLimitMinutes === undefined ? null : raw.timeLimitMinutes;
  if (timeLimitMinutes !== null && (!isWhole(timeLimitMinutes) || timeLimitMinutes < 1)) return null;
  const { firstLevelMinutes, allowedMemberIds } = raw;
  return {
    levels,
    levelMinutes: raw.levelMinutes,
    advanceCount: raw.advanceCount,
    timeLimitMinutes,
    ...(isWhole(firstLevelMinutes) && firstLevelMinutes >= 1 ? { firstLevelMinutes } : {}),
    // Kept even when it holds something odd: a table meant for some players must never open up to everybody.
    ...(allowedMemberIds === undefined
      ? {}
      : { allowedMemberIds: Array.isArray(allowedMemberIds) ? allowedMemberIds.filter((id): id is string => typeof id === "string") : [] }),
  };
}

/** How long after the first hand the step `index` (0 = lowest) ends. */
function levelEndsAfterMs(config: PokerTournamentConfig, index: number): number {
  const first = config.firstLevelMinutes ?? config.levelMinutes;
  return (first + index * config.levelMinutes) * 60_000;
}

/** Which step of the ladder (0 = lowest) the clock is at, `now`. Before the first hand, and for a clock that cannot be read, the lowest. */
export function blindLevelIndexAt(config: PokerTournamentConfig, startedAt: string | null, now: number): number {
  if (startedAt === null) return 0;
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return 0;
  const elapsed = now - started;
  if (elapsed <= 0) return 0;
  const firstEnds = levelEndsAfterMs(config, 0);
  if (elapsed < firstEnds) return 0;
  return 1 + Math.floor((elapsed - firstEnds) / (config.levelMinutes * 60_000));
}

/**
 * The blinds of a step. Past the last step they keep rising, by the same pattern as the last two steps (at least 25% and at most
 * double, to the next 5), so that a long table is always pushed towards its end.
 */
export function blindsAtLevelIndex(config: PokerTournamentConfig, index: number): PokerBlindLevel {
  const { levels } = config;
  const last = levels.length - 1;
  if (index <= last) return levels[Math.max(0, index)];

  const ratio = levels.length >= 2 ? Math.min(2, Math.max(1.25, levels[last].bigBlind / levels[last - 1].bigBlind)) : 1.5;
  let current = levels[last];
  for (let step = last + 1; step <= index; step++) {
    const smallBlind = Math.max(current.smallBlind + 5, Math.ceil((current.smallBlind * ratio) / 5) * 5);
    const bigBlind = Math.max(smallBlind + 1, Math.round((smallBlind * current.bigBlind) / current.smallBlind));
    if (bigBlind > MAX_RISEN_BLIND) break;
    current = { smallBlind, bigBlind };
  }
  return current;
}

/** What the table shows everybody about its clock. null at a table that is not a tournament. */
export function tournamentView(table: PokerTableRecord, now: number): PokerTournamentView | null {
  const config = table.tournament;
  if (!config) return null;

  const startedAt = table.tournamentStartedAt;
  const started = startedAt !== null && Number.isFinite(Date.parse(startedAt));
  const open = table.closedAt === null;
  const index = blindLevelIndexAt(config, startedAt, now);
  const clockBlinds = blindsAtLevelIndex(config, index);
  const startedMs = started ? Date.parse(startedAt as string) : 0;

  return {
    levelMinutes: config.levelMinutes,
    advanceCount: config.advanceCount,
    timeLimitMinutes: config.timeLimitMinutes,
    started,
    level: index + 1,
    pendingBlinds: open && started && clockBlinds.bigBlind > table.bigBlind ? { ...clockBlinds } : null,
    nextLevelBlinds: { ...blindsAtLevelIndex(config, index + 1) },
    nextLevelInMs: open && started ? Math.max(0, startedMs + levelEndsAfterMs(config, index) - now) : null,
    timeLeftMs:
      open && started && config.timeLimitMinutes !== null
        ? Math.max(0, startedMs + config.timeLimitMinutes * 60_000 - now)
        : null,
  };
}

