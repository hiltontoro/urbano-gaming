import { CommunityVotingError } from "../types";
import type { ContestEntryMedia } from "../rounds/types";
import type { CandidacyKind } from "./categories";
import { requireTimeZone } from "./localTime";

/**
 * Validation and normalization of the configuration of a CONFIGURED contest (pure). The database re-validates every limit; this module is the
 * first line, so a refusal reads clearly and a request with a field that does not exist is refused instead of ignored.
 *
 *   name         the contest's public name, 3 to 80 characters (trimmed, no control characters). Repeated names ARE allowed: a contest is told apart
 *                by its id, its date and its purpose, not by its name.
 *   timeZone     an IANA zone this server can convert (localTime.ts).
 *   categories   2 to 8, each { displayName (1–60), kind INDIVIDUAL | GROUP, prompt? (1–200) }; two categories of one contest never share a name
 *                (any case). The kind is the ONLY thing that says whether a category takes groups: never the name.
 *   entryMedia   what the entries are made of: PHOTO (default, when absent) or PERFORMANCE (a karaoke turn or a talent-show act, shown as a card).
 *                Fixed when the contest is created, like the kind of a category: an edit that names it is refused.
 *
 * RETENTION IS NOT CONFIGURABLE. Photographs, thumbnails and WhatsApp numbers are kept for seven periods of 24 hours after the contest's last
 * scheduled voting close, for every configured contest; a request that names a retention is refused.
 */

export const CONTEST_NAME_MIN = 3;
export const CONTEST_NAME_MAX = 80;
export const CATEGORY_NAME_MAX = 60;
export const CATEGORY_PROMPT_MAX = 200;
export const MIN_CATEGORIES = 2;
export const MAX_CATEGORIES = 8;

export interface CategoryConfigInput {
  displayName: string;
  kind: CandidacyKind;
  prompt: string | null;
}
export interface ContestConfigInput {
  name: string;
  timeZone: string;
  categories: CategoryConfigInput[];
  entryMedia: ContestEntryMedia;
}

const invalid = (message: string) => new CommunityVotingError("CONFIG_INVALID", message);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

function asObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(`${what} must be an object.`);
  return value as Record<string, unknown>;
}

/** Refuses any field that is not in `allowed` — and says so for the ones that used to exist or must never be sent. */
function onlyKnownFields(obj: Record<string, unknown>, allowed: readonly string[], what: string) {
  for (const key of Object.keys(obj)) {
    if (key === "retentionDays" || key === "retention" || key === "retentionHours") throw invalid("Retention is fixed for every contest: seven periods of 24 hours after the last scheduled voting close.");
    if (!allowed.includes(key)) throw invalid(`${key} is not part of ${what}.`);
  }
}

export function normalizeText(value: unknown, min: number, max: number, what: string): string {
  if (typeof value !== "string") throw invalid(`${what} must be text.`);
  const text = value.trim();
  const length = [...text].length;
  if (length < min || length > max) throw invalid(`${what} must have ${min === max ? min : `${min} to ${max}`} characters.`);
  if (CONTROL.test(text)) throw invalid(`${what} cannot contain control characters.`);
  return text;
}

function normalizePrompt(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return normalizeText(value, 1, CATEGORY_PROMPT_MAX, "A category prompt");
}

export function normalizeCategory(value: unknown): CategoryConfigInput {
  const c = asObject(value, "A category");
  onlyKnownFields(c, ["displayName", "kind", "prompt"], "a category");
  const displayName = normalizeText(c.displayName, 1, CATEGORY_NAME_MAX, "A category name");
  if (c.kind !== "INDIVIDUAL" && c.kind !== "GROUP") throw invalid("A category's kind is INDIVIDUAL or GROUP.");
  return { displayName, kind: c.kind, prompt: normalizePrompt(c.prompt) };
}

/** The `contestConfig` of the first registration call. Everything is required: the contest exists complete in its definition from its first moment. */
export function parseContestConfig(value: unknown): ContestConfigInput {
  const c = asObject(value, "contestConfig");
  onlyKnownFields(c, ["name", "timeZone", "categories", "entryMedia"], "the contest configuration");
  const entryMedia = c.entryMedia === undefined ? "PHOTO" : c.entryMedia;
  if (entryMedia !== "PHOTO" && entryMedia !== "PERFORMANCE") throw invalid("entryMedia is PHOTO or PERFORMANCE.");
  const name = normalizeText(c.name, CONTEST_NAME_MIN, CONTEST_NAME_MAX, "The contest name");
  const timeZone = requireTimeZone(c.timeZone);
  if (!Array.isArray(c.categories)) throw invalid("categories must be a list.");
  if (c.categories.length < MIN_CATEGORIES || c.categories.length > MAX_CATEGORIES) throw invalid(`A contest has from ${MIN_CATEGORIES} to ${MAX_CATEGORIES} categories.`);
  const categories = c.categories.map(normalizeCategory);
  const seen = new Set<string>();
  for (const cat of categories) {
    const key = cat.displayName.toLowerCase();
    if (seen.has(key)) throw invalid("Two categories of a contest cannot share a name.");
    seen.add(key);
  }
  return { name, timeZone, categories, entryMedia };
}

/** The position (1…N) of the category this round is for, in the first call. */
export function parseCategoryPosition(value: unknown, count: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > count) throw invalid("categoryPosition must be the position of one of the categories.");
  return value;
}

export interface ConfigPatch {
  name: string | null;
  timeZone: string | null;
  categories: Array<{ categoryKey: string; displayName?: string; prompt?: string | null }> | null;
}

/**
 * The edit of a DRAFT: the contest's name and zone, and the shown name or prompt of existing categories (by key). The set of categories, their kinds
 * and their positions are fixed when the contest is created, so a request that names a kind or a position is refused. Nothing else exists.
 */
export function parseConfigPatch(value: unknown): ConfigPatch {
  const p = asObject(value, "The configuration edit");
  if (p.entryMedia !== undefined) throw invalid("What the entries are made of is fixed when the contest is created and cannot change.");
  onlyKnownFields(p, ["name", "timeZone", "categories"], "the configuration edit");
  if (p.name === undefined && p.timeZone === undefined && p.categories === undefined) throw invalid("Nothing to change.");
  const name = p.name === undefined ? null : normalizeText(p.name, CONTEST_NAME_MIN, CONTEST_NAME_MAX, "The contest name");
  const timeZone = p.timeZone === undefined ? null : requireTimeZone(p.timeZone);
  let categories: ConfigPatch["categories"] = null;
  if (p.categories !== undefined) {
    if (!Array.isArray(p.categories) || p.categories.length === 0 || p.categories.length > MAX_CATEGORIES) throw invalid("categories must be a list of the categories to rename.");
    categories = p.categories.map((raw) => {
      const c = asObject(raw, "A category edit");
      for (const forbidden of ["kind", "position"]) if (c[forbidden] !== undefined) throw invalid("The kind and the position of a category cannot change.");
      onlyKnownFields(c, ["categoryKey", "displayName", "prompt"], "a category edit");
      if (typeof c.categoryKey !== "string" || !/^CAT_[0-9A-F]{10}$/.test(c.categoryKey)) throw invalid("A category edit names the category by its key.");
      const edit: { categoryKey: string; displayName?: string; prompt?: string | null } = { categoryKey: c.categoryKey };
      if (c.displayName !== undefined) edit.displayName = normalizeText(c.displayName, 1, CATEGORY_NAME_MAX, "A category name");
      if (c.prompt !== undefined) edit.prompt = normalizePrompt(c.prompt);
      return edit;
    });
  }
  return { name, timeZone, categories };
}
