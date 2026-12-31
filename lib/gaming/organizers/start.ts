/** When a tournament may start: at least a day after it is created, so URBANO sees it, and at most two weeks, to announce it. */
export const MIN_LEAD_MS = 24 * 60 * 60 * 1000;
export const MAX_LEAD_MS = 14 * MIN_LEAD_MS;

export class StartTimeError extends Error {
  constructor(message = "Choose a start between now and two weeks from now.") {
    super(message);
    this.name = "StartTimeError";
  }
}
export class EarlyStartNotApprovedError extends Error {
  constructor() {
    super("A tournament starts at least 24 hours after it is created. Ask for immediate access to start sooner.");
    this.name = "EarlyStartNotApprovedError";
  }
}

/** `early` means it is under a day away and needs URBANO's approval. */
export function readStart(value: unknown, now: number = Date.now()): { startsAt: string; early: boolean } {
  const time = typeof value === "string" && /^20\d\d-\d\d-\d\dT\d\d:\d\d/.test(value) && /(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time) || time <= now || time > now + MAX_LEAD_MS) throw new StartTimeError();
  return { startsAt: new Date(time).toISOString(), early: time < now + MIN_LEAD_MS };
}
