import { CommunityVotingError } from "../types";

/**
 * Time zones and local times of a CONFIGURED contest (pure; no clock, no I/O).
 *
 * The contest keeps INSTANTS (the database stores `timestamptz`); the zone only says how a person's wall-clock time was understood. A schedule is
 * entered as a local date and time in the contest's zone — `YYYY-MM-DDTHH:mm`, optionally followed by the UTC offset (`+HH:MM` / `-HH:MM`) — and is
 * converted here, on the server, with these rules:
 *
 *   * a local time that DOES NOT EXIST (the hour skipped by a spring-forward) is refused: LOCAL_TIME_NONEXISTENT;
 *   * a local time that occurs TWICE (the hour repeated by a fall-back) is refused unless the input carries the offset that picks one:
 *     LOCAL_TIME_AMBIGUOUS;
 *   * an offset is accepted only if it is the one the zone has at that instant (or one of the two, in a repeated hour); otherwise SCHEDULE_INVALID;
 *   * seconds and the `Z` suffix do not exist here; and NOTHING is ever corrected silently.
 *
 * It deliberately shares nothing with the legacy event's date parsing (`Date.parse` reads a string without an offset in the SERVER's zone).
 * A midnight is written with the date of the day it belongs to: a closing at 00:00 of the next day is `…T00:00` on that next date.
 */

const invalid = (message: string) => new CommunityVotingError("SCHEDULE_INVALID", message);

// ---------------------------------------------------------------- zones

let supported: ReadonlySet<string> | null = null;

/**
 * The canonical zone names this runtime lists (for offering a choice). It is NOT the test of whether a zone can be used: the runtime lists each zone under
 * one canonical name and also converts its aliases (`Asia/Kolkata` for `Asia/Calcutta`), and a contest in India must be able to say `Asia/Kolkata`.
 */
export function supportedTimeZones(): ReadonlySet<string> {
  if (supported) return supported;
  const names = new Set<string>(["UTC"]);
  const list = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  if (typeof list === "function") for (const name of list.call(Intl, "timeZone")) names.add(name);
  supported = names;
  return names;
}

const ZONE_SHAPE = /^[A-Za-z]+\/[A-Za-z0-9_+./-]+$/;

/**
 * The zone's own name when this server can convert it: `UTC` or an `Area/Location` IANA name the runtime can build a formatter for (aliases included).
 * Throws ZONE_UNSUPPORTED otherwise — for a bare abbreviation (EST, MST), an unknown place or anything that is not a plain IANA-looking name. The
 * database additionally refuses a name it cannot display (the same code).
 */
export function requireTimeZone(value: unknown): string {
  const unsupported = () => new CommunityVotingError("ZONE_UNSUPPORTED", "This time zone is not supported.");
  if (typeof value !== "string" || value.length > 64 || !(value === "UTC" || ZONE_SHAPE.test(value))) throw unsupported();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
  } catch {
    throw unsupported();
  }
  return value;
}

// ---------------------------------------------------------------- wall clock <-> instant

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formatters.set(zone, f);
  }
  return f;
}

/** The wall-clock reading of an instant in a zone. */
function wallAt(instantMs: number, zone: string): Wall {
  const parts: Record<string, number> = {};
  for (const p of formatterFor(zone).formatToParts(new Date(instantMs))) if (p.type !== "literal") parts[p.type] = Number(p.value);
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour === 24 ? 0 : parts.hour, minute: parts.minute, second: parts.second };
}

/** The zone's offset from UTC at an instant, in milliseconds (positive east). */
function offsetAtMs(instantMs: number, zone: string): number {
  const w = wallAt(instantMs, zone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(instantMs / 1000) * 1000;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

export function formatOffset(offsetMs: number): string {
  const sign = offsetMs < 0 ? "-" : "+";
  const total = Math.round(Math.abs(offsetMs) / 60000);
  return `${sign}${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/** Every instant whose wall-clock reading in `zone` is exactly `wall` (seconds 0): none (a skipped hour), one, or two (a repeated hour). */
function instantsFor(wall: Omit<Wall, "second">, zone: string): number[] {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0);
  const DAY = 86_400_000;
  const offsets = new Set<number>([offsetAtMs(asUtc - DAY, zone), offsetAtMs(asUtc, zone), offsetAtMs(asUtc + DAY, zone)]);
  const found = new Set<number>();
  for (const offset of offsets) {
    const candidate = asUtc - offset;
    const back = wallAt(candidate, zone);
    if (back.year === wall.year && back.month === wall.month && back.day === wall.day && back.hour === wall.hour && back.minute === wall.minute && back.second === 0) found.add(candidate);
  }
  return [...found].sort((a, b) => a - b);
}

// ---------------------------------------------------------------- parsing and resolving one instant

const LOCAL_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?:([+-])(\d{2}):(\d{2}))?$/;

export interface ResolvedInstant {
  /** The local date and time in the contest's zone, as entered (`YYYY-MM-DDTHH:mm`). */
  local: string;
  /** The local calendar date (`YYYY-MM-DD`) and wall-clock time (`HH:mm`). */
  date: string;
  time: string;
  zone: string;
  /** The zone's offset at that instant, `+HH:MM` / `-HH:MM`. */
  offset: string;
  /** The instant, ISO-8601 in UTC with milliseconds. */
  utc: string;
}

/** Local date-time (+ optional offset) in a zone → the instant. Throws LOCAL_TIME_NONEXISTENT, LOCAL_TIME_AMBIGUOUS or SCHEDULE_INVALID; never adjusts. */
export function resolveLocalInstant(input: unknown, zone: string): ResolvedInstant {
  const tz = requireTimeZone(zone);
  if (typeof input !== "string") throw invalid("A time is a local date and time, YYYY-MM-DDTHH:mm.");
  const m = LOCAL_INSTANT.exec(input.trim() === input ? input : "");
  if (!m) throw invalid("A time is a local date and time, YYYY-MM-DDTHH:mm, with no seconds and no Z; add the offset (+HH:MM) only to choose between a repeated hour's two instants.");
  const [year, month, day, hour, minute] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59) throw invalid("That date or time does not exist on the calendar.");

  const candidates = instantsFor({ year, month, day, hour, minute }, tz);
  if (candidates.length === 0) {
    throw new CommunityVotingError("LOCAL_TIME_NONEXISTENT", "That local time does not exist in the contest's time zone.");
  }

  let chosen: number;
  if (m[6] !== undefined) {
    const given = (m[6] === "-" ? -1 : 1) * (Number(m[7]) * 60 + Number(m[8])) * 60_000;
    const matching = candidates.filter((c) => offsetAtMs(c, tz) === given);
    if (matching.length !== 1) throw invalid("That offset is not the one the contest's time zone has at that time.");
    chosen = matching[0];
  } else if (candidates.length === 2) {
    throw new CommunityVotingError("LOCAL_TIME_AMBIGUOUS", "That local time occurs twice; give the UTC offset.");
  } else {
    chosen = candidates[0];
  }

  const wall = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  return {
    local: `${wall}T${pad(hour)}:${pad(minute)}`,
    date: wall,
    time: `${pad(hour)}:${pad(minute)}`,
    zone: tz,
    offset: formatOffset(offsetAtMs(chosen, tz)),
    utc: new Date(chosen).toISOString(),
  };
}

/** An instant (ISO string or Date) shown in a zone: the same shape as a resolved local instant. */
export function describeInstant(instant: string | Date, zone: string): ResolvedInstant {
  const tz = requireTimeZone(zone);
  const ms = instant instanceof Date ? instant.getTime() : Date.parse(instant);
  if (Number.isNaN(ms)) throw invalid("That is not an instant.");
  const w = wallAt(ms, tz);
  const date = `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
  const time = `${pad(w.hour)}:${pad(w.minute)}`;
  return { local: `${date}T${time}`, date, time, zone: tz, offset: formatOffset(offsetAtMs(ms, tz)), utc: new Date(ms).toISOString() };
}

// ---------------------------------------------------------------- a whole schedule

export const SCHEDULE_FIELDS = ["registrationOpensAt", "contestantCutoffAt", "votingOpensAt", "votingClosesAt"] as const;
export type ScheduleField = (typeof SCHEDULE_FIELDS)[number];
export type LocalScheduleInput = Record<ScheduleField, unknown>;

export interface ResolvedSchedule {
  zone: string;
  instants: Record<ScheduleField, ResolvedInstant>;
  /** The voting window runs past local midnight: its closing falls on a later local DATE than its opening. */
  votingCrossesMidnight: boolean;
  /** The local date on which each instant falls — the answer to "which day does that closing belong to?". */
  localDates: Record<ScheduleField, string>;
}

/**
 * The four instants of the contest's one schedule, resolved in its zone and checked as a SET (registration ≤ cutoff ≤ voting opening < closing and
 * cutoff < closing). All four are required: a missing instant would leave the retention date unknowable.
 */
export function resolveSchedule(input: LocalScheduleInput, zone: string): ResolvedSchedule {
  const tz = requireTimeZone(zone);
  const instants = {} as Record<ScheduleField, ResolvedInstant>;
  for (const field of SCHEDULE_FIELDS) {
    if (input[field] === undefined || input[field] === null) throw invalid(`${field} is required: the schedule has four times.`);
    instants[field] = resolveLocalInstant(input[field], tz);
  }
  const t = (f: ScheduleField) => Date.parse(instants[f].utc);
  if (t("registrationOpensAt") > t("contestantCutoffAt") || t("contestantCutoffAt") > t("votingOpensAt") || t("votingOpensAt") >= t("votingClosesAt") || t("contestantCutoffAt") >= t("votingClosesAt")) {
    throw invalid("Registration, cutoff, voting opening and closing must be in that order, and the opening must precede the closing.");
  }
  const localDates = Object.fromEntries(SCHEDULE_FIELDS.map((f) => [f, instants[f].date])) as Record<ScheduleField, string>;
  return { zone: tz, instants, votingCrossesMidnight: localDates.votingClosesAt > localDates.votingOpensAt, localDates };
}
