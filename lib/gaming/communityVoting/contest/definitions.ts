import { CommunityVotingError } from "../types";
import type { ContestEntryMedia, ContestFormat } from "../rounds/types";
import { CATEGORIES, CATEGORY_KEYS, EVENT_TIME_ZONE, isCategoryKey } from "./categories";
import type { CandidacyKind, ContestCategoryKey } from "./categories";

/**
 * The definition of a contest as the server uses it: its categories (key, position, kind, name, prompt), its zone and, for a configured contest, its
 * name. A CONFIGURED contest's definition comes from the database (`read_community_voting_contest_definition`); a LEGACY contest's comes from the
 * constants of the historical contest, unchanged — which is exactly the fallback that keeps every existing response what it was.
 */

export type { ContestEntryMedia, ContestFormat };

export interface ResolvedCategory {
  key: ContestCategoryKey;
  position: number;
  kind: CandidacyKind;
  name: { es: string; en: string };
  /** What the voter is asked for this category, or null when the definition carries none (the contest's default prompt is used). */
  prompt: { es: string; en: string } | null;
}

export interface ContestDefinition {
  contestId: string;
  format: ContestFormat;
  /** The contest's public name; null for the historical contest, which has none. */
  name: string | null;
  timeZone: string;
  categories: ResolvedCategory[];
  /** What the entries are made of. The historical contest's are photographs; a configured contest's come from its definition (absent = PHOTO). */
  entryMedia: ContestEntryMedia;
}

/** The historical contest: four fixed categories in the fixed order. */
export function legacyDefinition(contestId: string): ContestDefinition {
  return {
    contestId,
    format: "LEGACY",
    name: null,
    timeZone: EVENT_TIME_ZONE,
    entryMedia: "PHOTO",
    categories: CATEGORY_KEYS.map((key, i) => ({ key, position: i + 1, kind: CATEGORIES[key].kind, name: CATEGORIES[key].name, prompt: CATEGORIES[key].prompt })),
  };
}

const bad = () => new CommunityVotingError("STATE_INCONSISTENT");

/** The definition of a configured contest from what the database returned. Anything that is not exactly the documented shape fails closed. */
export function definitionFromJson(value: unknown): ContestDefinition {
  if (typeof value !== "object" || value === null) throw bad();
  const d = value as Record<string, unknown>;
  if (typeof d.contestId !== "string" || typeof d.name !== "string" || typeof d.timeZone !== "string" || !Array.isArray(d.categories) || d.legacy === true) throw bad();
  const categories = d.categories.map((raw): ResolvedCategory => {
    const c = raw as Record<string, unknown>;
    if (typeof c.categoryKey !== "string" || typeof c.displayName !== "string" || (c.kind !== "INDIVIDUAL" && c.kind !== "GROUP") || typeof c.position !== "number") throw bad();
    const prompt = typeof c.prompt === "string" ? { es: c.prompt, en: c.prompt } : null;
    return { key: c.categoryKey, position: c.position, kind: c.kind, name: { es: c.displayName, en: c.displayName }, prompt };
  });
  categories.sort((a, b) => a.position - b.position);
  // absent (every definition the database produced before this existed) is PHOTO; anything else that is not one of the two words fails closed
  const entryMedia = d.entryMedia === undefined || d.entryMedia === null ? "PHOTO" : d.entryMedia;
  if (entryMedia !== "PHOTO" && entryMedia !== "PERFORMANCE") throw bad();
  return { contestId: d.contestId, format: "CONFIGURED", name: d.name, timeZone: d.timeZone, categories, entryMedia };
}

/** One category of a definition, by key. Null when the contest has no such category (the caller decides what that means). */
export function findCategory(def: ContestDefinition, key: ContestCategoryKey): ResolvedCategory | null {
  return def.categories.find((c) => c.key === key) ?? null;
}

/** The category of a definition, or STATE_INCONSISTENT: a round whose category the definition does not know is a broken invariant, never a guess. */
export function requireCategory(def: ContestDefinition, key: ContestCategoryKey): ResolvedCategory {
  const found = findCategory(def, key);
  if (!found) throw bad();
  return found;
}

/** Is this key one a LEGACY contest may have? (Re-exported guard so callers need not import the constants module.) */
export const isLegacyKey = isCategoryKey;
