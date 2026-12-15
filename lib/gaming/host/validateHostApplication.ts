import type { HostApplicationInput } from "./types";
import { InvalidHostApplicationError } from "./types";

/**
 * The bounds below are the same bounds the database enforces (both in
 * submit_host_application_atomically and as CHECK constraints on
 * competition_host_applications). They are repeated here so a bad submission is
 * rejected with a precise field name before any database round trip; the
 * database remains the authority.
 */
export const HOST_APPLICATION_LIMITS = {
  venueName: { min: 2, max: 80 },
  cityArea: { min: 2, max: 80 },
  playingFields: { min: 1, max: 50 },
  venueDescription: { min: 20, max: 800 },
  expectedWindow: { min: 3, max: 100 },
  expectedTeamCount: { min: 4, max: 16 },
  contactName: { min: 2, max: 80 },
  contactPhone: { min: 8, max: 30 },
  contactEmail: { min: 6, max: 254 },
  venueAddress: { min: 5, max: 160 },
} as const;

// The same shapes the database checks. A phone is digits with the usual separators and an optional leading +, with 8 to 15 digits (E.164 allows 15);
// an email is only checked for the parts it must have — whether it can be reached is what the review is for.
const PHONE_SHAPE = /^\+?[0-9 ().-]+$/;
const PHONE_DIGITS = { min: 8, max: 15 } as const;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// A NUL byte cannot be stored in a Postgres text column (it would surface as a
// 500 instead of a precise field error), and a control character has no place in
// a single-line field. The multi-line description may keep tab, line feed and
// carriage return. Everything else, including markup and quotes, is ordinary
// text: it is stored literally and rendered only through textContent.
const CONTROL_CHARACTERS_SINGLE_LINE = /[\u0000-\u001F\u007F]/;
const CONTROL_CHARACTERS_MULTI_LINE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function text(value: unknown, field: keyof typeof HOST_APPLICATION_LIMITS, multiLine = false): string {
  if (typeof value !== "string") throw new InvalidHostApplicationError(field);
  const trimmed = value.trim();
  const { min, max } = HOST_APPLICATION_LIMITS[field];
  if (trimmed.length < min || trimmed.length > max) throw new InvalidHostApplicationError(field);
  if ((multiLine ? CONTROL_CHARACTERS_MULTI_LINE : CONTROL_CHARACTERS_SINGLE_LINE).test(trimmed)) {
    throw new InvalidHostApplicationError(field);
  }
  return trimmed;
}

function phone(value: unknown): string {
  const trimmed = text(value, "contactPhone");
  const digits = trimmed.replace(/[^0-9]/g, "").length;
  if (!PHONE_SHAPE.test(trimmed) || digits < PHONE_DIGITS.min || digits > PHONE_DIGITS.max) throw new InvalidHostApplicationError("contactPhone");
  return trimmed;
}

function email(value: unknown): string {
  const trimmed = text(value, "contactEmail");
  if (!EMAIL_SHAPE.test(trimmed)) throw new InvalidHostApplicationError("contactEmail");
  return trimmed;
}

function wholeNumber(value: unknown, field: keyof typeof HOST_APPLICATION_LIMITS): number {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new InvalidHostApplicationError(field);
  const { min, max } = HOST_APPLICATION_LIMITS[field];
  if (value < min || value > max) throw new InvalidHostApplicationError(field);
  return value;
}

/**
 * Validates an untrusted submission and returns the normalized input. Anything
 * not on this list is ignored: the only fields collected are the ones needed to
 * evaluate a pilot and to reach the applicant (no identity documents, finances or rosters).
 * All three confirmations must be exactly true.
 */
export function validateHostApplication(raw: unknown): HostApplicationInput {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new InvalidHostApplicationError("application");
  }
  const r = raw as Record<string, unknown>;
  const input: HostApplicationInput = {
    venueName: text(r.venueName, "venueName"),
    cityArea: text(r.cityArea, "cityArea"),
    playingFields: wholeNumber(r.playingFields, "playingFields"),
    venueDescription: text(r.venueDescription, "venueDescription", true),
    expectedWindow: text(r.expectedWindow, "expectedWindow"),
    expectedTeamCount: wholeNumber(r.expectedTeamCount, "expectedTeamCount"),
    confirmAllAdults: r.confirmAllAdults === true,
    confirmIndependentScorekeepers: r.confirmIndependentScorekeepers === true,
    confirmPilotExclusions: r.confirmPilotExclusions === true,
    contactName: text(r.contactName, "contactName"),
    contactPhone: phone(r.contactPhone),
    contactEmail: email(r.contactEmail),
    venueAddress: text(r.venueAddress, "venueAddress"),
  };
  if (!input.confirmAllAdults || !input.confirmIndependentScorekeepers || !input.confirmPilotExclusions) {
    throw new InvalidHostApplicationError("confirmations");
  }
  return input;
}
