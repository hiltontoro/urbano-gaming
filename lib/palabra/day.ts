/** The game's day is the calendar day in Honduras, whatever the clock of the phone says. */
export const TIME_ZONE = "America/Tegucigalpa"; // UTC−6 all year, no summer time
const UTC_OFFSET_HOURS = 6;

/** Word number 1. Days before it (a rehearsal) count backwards from it. */
export const FIRST_DAY = "2026-12-27";

const DAY_MS = 24 * 60 * 60 * 1000;
const format = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

export function dayAt(instant: Date): string {
  return format.format(instant);
}

const atNoon = (day: string) => Date.parse(`${day}T12:00:00Z`);

export function dayNumber(day: string): number {
  return Math.round((atNoon(day) - atNoon(FIRST_DAY)) / DAY_MS) + 1;
}

export function previousDay(day: string): string {
  return new Date(atNoon(day) - DAY_MS).toISOString().slice(0, 10);
}

/** The instant the word after `day`'s starts: midnight in Honduras. */
export function endOfDay(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS + UTC_OFFSET_HOURS * 60 * 60 * 1000);
}
