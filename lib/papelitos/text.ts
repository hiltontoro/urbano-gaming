import { hasBlockedWord } from "../gaming/nameRules";
import { hasUnsafeCharacters, visibleText } from "../party/safeText";
import { MAX_SLIP_LENGTH, MAX_TEAM_NAME_LENGTH, MAX_TOPIC_LENGTH, PapelitosError } from "./types";

/**
 * Collapses whitespace runs to one space, trims and drops what nobody can see.
 * Used for every piece of user text the game stores (SL-1).
 */
export function cleanText(raw: string): string {
  return visibleText(raw);
}

/**
 * Validates and cleans one slip (SL-1). Returns the text to store.
 * Slips are plain text only; they are always rendered with textContent.
 */
export function cleanSlipText(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new PapelitosError("INVALID_SLIP", "not text");
  }
  const text = cleanText(raw);
  if (text.length === 0) {
    throw new PapelitosError("INVALID_SLIP", "empty");
  }
  if (Array.from(text).length > MAX_SLIP_LENGTH) {
    throw new PapelitosError("INVALID_SLIP", "too long");
  }
  if (hasUnsafeCharacters(text)) {
    throw new PapelitosError("INVALID_SLIP", "control characters");
  }
  return text;
}

/**
 * The "exactly the same" key (SL-3): equal ignoring capitalization,
 * accents and extra spaces. Deliberately nothing else is ignored, so
 * "CR7" and "Cristiano Ronaldo" or a missing "!" stay different slips.
 * The "ñ" is a letter of its own, not an accented "n": "año" is not "ano".
 */
export function slipKey(text: string): string {
  return cleanText(text)
    .normalize("NFKC")
    .toLowerCase()
    .split("ñ")
    .map((part) => part.normalize("NFKD").replace(/\p{M}/gu, ""))
    .join("ñ");
}

export const MAX_DISPLAY_NAME_LENGTH = 40;

/** Display names: 1 to 40 characters after cleaning (PR-2). */
export function cleanDisplayName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new PapelitosError("INVALID_NAME", "not text");
  }
  const text = cleanText(raw);
  if (text.length === 0) {
    throw new PapelitosError("INVALID_NAME", "empty");
  }
  if (Array.from(text).length > MAX_DISPLAY_NAME_LENGTH) {
    throw new PapelitosError("INVALID_NAME", "too long");
  }
  if (hasUnsafeCharacters(text)) {
    throw new PapelitosError("INVALID_NAME", "control characters");
  }
  return text;
}

export function cleanTopic(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") {
    throw new PapelitosError("INVALID_CONFIG", "topic must be text");
  }
  const text = cleanText(raw);
  if (text.length === 0) return null;
  if (Array.from(text).length > MAX_TOPIC_LENGTH) {
    throw new PapelitosError("INVALID_CONFIG", "topic too long");
  }
  if (hasUnsafeCharacters(text)) {
    throw new PapelitosError("INVALID_CONFIG", "topic has control characters");
  }
  return text;
}

export function cleanTeamName(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") {
    throw new PapelitosError("INVALID_TEAMS", "team name must be text");
  }
  const text = cleanText(raw);
  if (text.length === 0) return null;
  if (Array.from(text).length > MAX_TEAM_NAME_LENGTH) {
    throw new PapelitosError("INVALID_TEAMS", "team name too long");
  }
  if (hasUnsafeCharacters(text)) {
    throw new PapelitosError("INVALID_TEAMS", "team name has control characters");
  }
  if (hasBlockedWord(text)) {
    throw new PapelitosError("NAME_NOT_ALLOWED", "team name");
  }
  return text;
}
