import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { CommunityVotingError } from "../lib/gaming/communityVoting/types";
import type { CommunityVotingErrorCode } from "../lib/gaming/communityVoting/types";
import { CONFIGURED_CATEGORY_KEY_PATTERN, isCategoryKey, isConfiguredCategoryKey, isContestCategoryKey } from "../lib/gaming/communityVoting/contest/categories";
import { parseCategoryPosition, parseConfigPatch, parseContestConfig } from "../lib/gaming/communityVoting/contest/contestConfig";
import { definitionFromJson, findCategory, legacyDefinition } from "../lib/gaming/communityVoting/contest/definitions";
import { CONFIGURED_TEXTS, LEGACY_TEXTS, textsFor } from "../lib/gaming/communityVoting/contest/texts";
import { communityVotingErrorBody, statusForCommunityVotingError } from "../lib/gaming/communityVoting/httpSupport";
import { GALLERY_CONSENT_TEXT, PRELIMINARY_PROMPT } from "../lib/gaming/communityVoting/rounds/constants";
import { DELIVERY_TEXT, REQUIREMENTS_TEXT, normalizePublicCode } from "../lib/gaming/communityVoting/contest/registration";

/** UG-IV-VOTING-NEW-EVENT-002 — the configuration of a contest (pure), the eight new error codes, the definition and the neutral texts. */

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CommunityVotingError);
    return (e as CommunityVotingError).code;
  }
  return null;
};
const cats = (n: number) => Array.from({ length: n }, (_, i) => ({ displayName: `Categoría ${i + 1}`, kind: i === n - 1 ? "GROUP" : "INDIVIDUAL" }));
const ok = { name: "Concurso de prueba", timeZone: "America/Tegucigalpa", categories: cats(3) };

describe("the configuration of a contest", () => {
  it("accepts 2 to 8 categories, trims names and prompts, and normalizes an absent prompt to null", () => {
    for (const n of [2, 3, 8]) expect(parseContestConfig({ ...ok, categories: cats(n) }).categories).toHaveLength(n);
    const parsed = parseContestConfig({ name: "  Concurso  ", timeZone: "UTC", categories: [{ displayName: " Uno ", kind: "INDIVIDUAL", prompt: "  ¿Cuál?  " }, { displayName: "Dos", kind: "GROUP" }] });
    expect(parsed).toEqual({ name: "Concurso", timeZone: "UTC", categories: [{ displayName: "Uno", kind: "INDIVIDUAL", prompt: "¿Cuál?" }, { displayName: "Dos", kind: "GROUP", prompt: null }], entryMedia: "PHOTO" });
  });

  it("says what the entries are made of: PHOTO when nothing is said, PERFORMANCE when asked, and nothing else", () => {
    expect(parseContestConfig(ok).entryMedia).toBe("PHOTO");
    expect(parseContestConfig({ ...ok, entryMedia: "PHOTO" }).entryMedia).toBe("PHOTO");
    expect(parseContestConfig({ ...ok, entryMedia: "PERFORMANCE" }).entryMedia).toBe("PERFORMANCE");
    // the rest of the configuration is read exactly the same either way
    expect(parseContestConfig({ ...ok, entryMedia: "PERFORMANCE" })).toEqual({ ...parseContestConfig(ok), entryMedia: "PERFORMANCE" });
    for (const bad of ["photo", "performance", "VIDEO", "AUDIO", "", " PHOTO", null, 0, 7, true, {}, ["PHOTO"]]) {
      expect(code(() => parseContestConfig({ ...ok, entryMedia: bad })), JSON.stringify(bad)).toBe("CONFIG_INVALID");
    }
  });

  it("refuses 1 and 9 categories, a bad name, a repeated category name in any case, a bad kind, a bad prompt and control characters — CONFIG_INVALID", () => {
    expect(code(() => parseContestConfig({ ...ok, categories: cats(1) }))).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig({ ...ok, categories: cats(9) }))).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig({ ...ok, categories: "x" }))).toBe("CONFIG_INVALID");
    for (const name of ["ab", "", "  ", "x".repeat(81), "Con\u0007control", 7, null]) expect(code(() => parseContestConfig({ ...ok, name })), String(name)).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig({ ...ok, categories: [{ displayName: "Igual", kind: "INDIVIDUAL" }, { displayName: "IGUAL", kind: "GROUP" }] }))).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig({ ...ok, categories: [{ displayName: "Uno", kind: "TEAM" }, { displayName: "Dos", kind: "GROUP" }] }))).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig({ ...ok, categories: [{ displayName: "Uno", kind: "INDIVIDUAL", prompt: "x".repeat(201) }, { displayName: "Dos", kind: "GROUP" }] }))).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig({ ...ok, categories: [{ displayName: "x".repeat(61), kind: "INDIVIDUAL" }, { displayName: "Dos", kind: "GROUP" }] }))).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig(null))).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig([]))).toBe("CONFIG_INVALID");
  });

  it("refuses an unknown zone with ZONE_UNSUPPORTED and any field that does not exist", () => {
    expect(code(() => parseContestConfig({ ...ok, timeZone: "Mars/Olympus" }))).toBe("ZONE_UNSUPPORTED");
    expect(code(() => parseContestConfig({ ...ok, venue: "x" }))).toBe("CONFIG_INVALID");
    expect(code(() => parseContestConfig({ ...ok, categories: [{ displayName: "Uno", kind: "INDIVIDUAL", color: "red" }, { displayName: "Dos", kind: "GROUP" }] }))).toBe("CONFIG_INVALID");
  });

  it("does not let the operator choose the retention: it is fixed, and a request that names it is refused", () => {
    for (const field of ["retentionDays", "retention", "retentionHours"]) {
      expect(code(() => parseContestConfig({ ...ok, [field]: 30 })), field).toBe("CONFIG_INVALID");
      expect(code(() => parseConfigPatch({ name: "Otro nombre", [field]: 30 })), field).toBe("CONFIG_INVALID");
    }
  });

  it("knows the position of the category a round is for, inside the list", () => {
    expect(parseCategoryPosition(1, 3)).toBe(1);
    expect(parseCategoryPosition(3, 3)).toBe(3);
    for (const bad of [0, 4, 1.5, "1", null, undefined]) expect(code(() => parseCategoryPosition(bad, 3)), String(bad)).toBe("CONFIG_INVALID");
  });

  it("edits a DRAFT: name, zone, and the shown name or prompt of existing categories — never a kind, a position or a key", () => {
    const key = "CAT_0123456789";
    expect(parseConfigPatch({ name: "Nuevo", timeZone: "UTC", categories: [{ categoryKey: key, displayName: "Otro", prompt: null }] })).toEqual({
      name: "Nuevo",
      timeZone: "UTC",
      categories: [{ categoryKey: key, displayName: "Otro", prompt: null }],
    });
    expect(parseConfigPatch({ name: "Nuevo" })).toEqual({ name: "Nuevo", timeZone: null, categories: null });
    expect(code(() => parseConfigPatch({}))).toBe("CONFIG_INVALID");
    expect(code(() => parseConfigPatch({ categories: [{ categoryKey: key, kind: "GROUP" }] }))).toBe("CONFIG_INVALID");
    expect(code(() => parseConfigPatch({ categories: [{ categoryKey: key, position: 2 }] }))).toBe("CONFIG_INVALID");
    expect(code(() => parseConfigPatch({ categories: [{ categoryKey: "BEST_GROUP", displayName: "x" }] }))).toBe("CONFIG_INVALID");
    expect(code(() => parseConfigPatch({ categories: [] }))).toBe("CONFIG_INVALID");
    expect(code(() => parseConfigPatch({ timeZone: "Mars/Olympus" }))).toBe("ZONE_UNSUPPORTED");
  });

  it("never lets an edit change what the entries are made of: it is fixed when the contest is created, like a category's kind", () => {
    for (const value of ["PHOTO", "PERFORMANCE", null, 7]) {
      expect(code(() => parseConfigPatch({ entryMedia: value })), `alone ${value}`).toBe("CONFIG_INVALID");
      expect(code(() => parseConfigPatch({ name: "Nuevo", entryMedia: value })), `with a name ${value}`).toBe("CONFIG_INVALID");
    }
    // negative control: the same edit without the field is fine
    expect(parseConfigPatch({ name: "Nuevo" }).name).toBe("Nuevo");
  });
});

describe("category keys", () => {
  it("tells a configured key from a legacy one by shape alone, and never confuses them", () => {
    expect(isConfiguredCategoryKey("CAT_0123456789")).toBe(true);
    expect(isConfiguredCategoryKey("CAT_0123456789A")).toBe(false);
    expect(isConfiguredCategoryKey("cat_0123456789")).toBe(false);
    expect(isConfiguredCategoryKey("BEST_GROUP")).toBe(false);
    expect(isCategoryKey("CAT_0123456789")).toBe(false);
    expect(isCategoryKey("BEST_GROUP")).toBe(true);
    expect(isContestCategoryKey("CAT_ABCDEF0123")).toBe(true);
    expect(isContestCategoryKey("FUNNIEST")).toBe(true);
    expect(isContestCategoryKey("SOMETHING")).toBe(false);
    expect(CONFIGURED_CATEGORY_KEY_PATTERN.source).toBe("^CAT_[0-9A-F]{10}$");
  });
});

describe("the nine new codes", () => {
  const NEW: Array<[CommunityVotingErrorCode, number]> = [
    ["CONFIG_INVALID", 400],
    ["ZONE_UNSUPPORTED", 400],
    ["LOCAL_TIME_NONEXISTENT", 422],
    ["LOCAL_TIME_AMBIGUOUS", 422],
    ["CONTEST_INCOMPLETE", 409],
    ["CONTEST_FROZEN", 409],
    ["PHOTO_CHANGED", 409],
    ["CAPTURE_KEY_REUSED", 409],
    ["TIME_ZONE_CHANGED", 409],
  ];

  it("each has its HTTP status and answers with its own code and a fixed text (no payload)", () => {
    for (const [c, status] of NEW) {
      const err = new CommunityVotingError(c, `Fixed text of ${c}.`);
      expect(statusForCommunityVotingError(err)).toEqual({ status, code: c });
      expect(communityVotingErrorBody(err)).toEqual({ error: `Fixed text of ${c}.`, code: c });
    }
    expect(NEW).toHaveLength(9);
  });
});

describe("the definition of a contest", () => {
  it("is the historical constants for a legacy contest: four categories, the fixed order, the fixed zone", () => {
    const def = legacyDefinition("c1");
    expect(def.format).toBe("LEGACY");
    expect(def.name).toBeNull();
    expect(def.categories.map((c) => c.key)).toEqual(["MOST_ELABORATE", "SEXIEST", "BEST_GROUP", "FUNNIEST"]);
    expect(def.categories.find((c) => c.key === "BEST_GROUP")?.kind).toBe("GROUP");
    expect(def.timeZone).toBe("America/Tegucigalpa");
    expect(def.entryMedia).toBe("PHOTO"); // the historical contest is, and always was, made of photographs
  });

  it("is built from what the database returned for a configured contest, in position order, and fails closed on anything else", () => {
    const json = {
      contestId: "c2",
      legacy: false,
      name: "Concurso de prueba",
      timeZone: "UTC",
      categories: [
        { categoryKey: "CAT_BBBBBBBBBB", position: 2, displayName: "Segunda", kind: "GROUP", prompt: null },
        { categoryKey: "CAT_AAAAAAAAAA", position: 1, displayName: "Primera", kind: "INDIVIDUAL", prompt: "¿Cuál?" },
      ],
    };
    const def = definitionFromJson(json);
    expect(def.format).toBe("CONFIGURED");
    expect(def.categories.map((c) => c.key)).toEqual(["CAT_AAAAAAAAAA", "CAT_BBBBBBBBBB"]);
    expect(findCategory(def, "CAT_AAAAAAAAAA")).toMatchObject({ kind: "INDIVIDUAL", name: { es: "Primera", en: "Primera" }, prompt: { es: "¿Cuál?", en: "¿Cuál?" } });
    expect(findCategory(def, "CAT_BBBBBBBBBB")?.prompt).toBeNull();
    expect(findCategory(def, "CAT_CCCCCCCCCC")).toBeNull();
    for (const bad of [null, "x", { ...json, legacy: true }, { ...json, name: 5 }, { ...json, categories: [{ categoryKey: "CAT_AAAAAAAAAA" }] }, { ...json, categories: [{ ...json.categories[0], kind: "TEAM" }] }]) {
      expect(code(() => definitionFromJson(bad)), JSON.stringify(bad)).toBe("STATE_INCONSISTENT");
    }
  });

  it("carries what the entries are made of: absent (every definition produced before it existed) is PHOTO, PERFORMANCE is kept, anything else fails closed", () => {
    const json = { contestId: "c3", legacy: false, name: "Noche de karaoke", timeZone: "UTC", categories: [{ categoryKey: "CAT_AAAAAAAAAA", position: 1, displayName: "Mejor voz", kind: "INDIVIDUAL", prompt: null }, { categoryKey: "CAT_BBBBBBBBBB", position: 2, displayName: "Mejor dúo", kind: "GROUP", prompt: null }] };
    expect(definitionFromJson(json).entryMedia).toBe("PHOTO");
    expect(definitionFromJson({ ...json, entryMedia: null }).entryMedia).toBe("PHOTO");
    expect(definitionFromJson({ ...json, entryMedia: "PHOTO" }).entryMedia).toBe("PHOTO");
    expect(definitionFromJson({ ...json, entryMedia: "PERFORMANCE" }).entryMedia).toBe("PERFORMANCE");
    for (const bad of ["performance", "VIDEO", "", 0, 7, true, {}, []]) expect(code(() => definitionFromJson({ ...json, entryMedia: bad })), JSON.stringify(bad)).toBe("STATE_INCONSISTENT");
  });
});

describe("the texts by format", () => {
  it("keeps the legacy texts byte for byte (the constants themselves)", () => {
    expect(textsFor("LEGACY")).toBe(LEGACY_TEXTS);
    expect(LEGACY_TEXTS.requirements.text).toBe(REQUIREMENTS_TEXT);
    expect(LEGACY_TEXTS.whatsappDelivery.text).toBe(DELIVERY_TEXT);
    expect(LEGACY_TEXTS.galleryConsent.text).toBe(GALLERY_CONSENT_TEXT);
    expect(LEGACY_TEXTS.defaultPrompt).toBe(PRELIMINARY_PROMPT);
    expect(LEGACY_TEXTS.prizePromise).not.toBeNull();
  });

  it("gives a configured contest its own versions (a separate namespace, marked as drafts), neutral texts, and no prize promise", () => {
    expect(textsFor("CONFIGURED")).toBe(CONFIGURED_TEXTS);
    for (const t of [CONFIGURED_TEXTS.requirements, CONFIGURED_TEXTS.whatsappDelivery, CONFIGURED_TEXTS.galleryConsent, CONFIGURED_TEXTS.promoConsent]) {
      expect(t.version).toMatch(/^configured-v1-[a-z-]+-draft$/);
      expect(t.version).toMatch(/^[A-Za-z0-9._-]{1,64}$/);
      expect(t.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(t.version).not.toBe(LEGACY_TEXTS.requirements.version);
    }
    expect(CONFIGURED_TEXTS.prizePromise).toBeNull();
    // the same retention, in words, in the text the person accepts
    expect(CONFIGURED_TEXTS.requirements.text).toMatch(/siete períodos de 24 horas/);
    expect(CONFIGURED_TEXTS.galleryConsent.text).toMatch(/siete períodos de 24 horas/);
    // the versions of the two formats never collide, so a page's versions identify its format
    const legacyVersions = new Set([LEGACY_TEXTS.requirements.version, LEGACY_TEXTS.whatsappDelivery.version, LEGACY_TEXTS.galleryConsent.version, LEGACY_TEXTS.promoConsent.version]);
    for (const t of [CONFIGURED_TEXTS.requirements, CONFIGURED_TEXTS.whatsappDelivery, CONFIGURED_TEXTS.galleryConsent, CONFIGURED_TEXTS.promoConsent]) expect(legacyVersions.has(t.version)).toBe(false);
  });

  it("composes a neutral delivery message that names the contest (when it has a name), the code and the ficha — and nothing of any venue", () => {
    const m = CONFIGURED_TEXTS.deliveryMessage({ publicName: "Ana", publicCode: "VOT-K7M2Q", ficheUrl: "https://example.test/f", contestName: "Concurso de prueba" });
    expect(m).toBe("Hola Ana, te escribimos del concurso Concurso de prueba. Tu código de candidatura es VOT-K7M2Q. Aquí está tu ficha: https://example.test/f");
    expect(CONFIGURED_TEXTS.deliveryMessage({ publicName: null, publicCode: "VOT-K7M2Q", ficheUrl: "u", contestName: null })).toMatch(/^Hola, te escribimos del concurso\./);
    expect(LEGACY_TEXTS.deliveryMessage({ publicName: "Ana", publicCode: "HAL-K7M2Q", ficheUrl: "u", contestName: null })).toMatch(/concurso de disfraces de The Pub by Beer Box/);
  });
});

describe("the public code of both formats", () => {
  it("is normalized the way a person types it, for HAL- (historical) and VOT- (configured), and nothing else", () => {
    expect(normalizePublicCode("hal k7m2q")).toBe("HAL-K7M2Q");
    expect(normalizePublicCode("vot-k7m2q")).toBe("VOT-K7M2Q");
    expect(normalizePublicCode(" VOTK7M2Q ")).toBe("VOT-K7M2Q");
    for (const bad of ["VOT-K7M2", "VOT-K7M2QQ", "VOT-K7M2O", "VOT-K7M2U", "XYZ-K7M2Q", "", null, 5]) expect(normalizePublicCode(bad), String(bad)).toBeNull();
  });
});

// ============================================================ the migrations only add and replace

describe("the migrations of this work only add and replace: no existing row is rewritten", () => {
  const dir = path.join(process.cwd(), "supabase/migrations");
  const MINE = ["20261221190100_community_voting_configurable_contests.sql", "20261221190200_community_voting_photo_capture_idempotency.sql"];
  const INCORPORATED = "20261221190000_community_voting_pending_photo_recovery.sql";
  const text = (file: string) => readFileSync(path.join(dir, file), "utf8");
  /** What runs when the migration is applied: the file without comments and without the body of any dollar-quoted function. */
  const topLevel = (sql: string) =>
    sql.replace(/--[^\n]*/g, "").replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, () => "''").split(";").map((statement) => statement.trim()).filter(Boolean);

  for (const file of [INCORPORATED, ...MINE]) {
    it(`${file}: no statement outside a function body reads, writes, removes or renames data or a table`, () => {
      const statements = topLevel(text(file));
      expect(statements.length).toBeGreaterThan(3);
      for (const statement of statements) {
        expect(statement, statement.slice(0, 90)).not.toMatch(/^(insert|update|delete|truncate|merge|copy|do|select|call|with|vacuum|reindex|cluster)\b/i);
        expect(statement, statement.slice(0, 90)).not.toMatch(/\bdrop\s+(table|column|schema|function|trigger|index|type)\b/i);
        expect(statement, statement.slice(0, 90)).not.toMatch(/\brename\b|\balter\s+column\b|\bset\s+(not\s+null|data\s+type)\b/i);
      }
    });
  }

  it("the only existing objects they change are the nine functions re-declared (the ones the differential twins exercise) and three CHECK constraints that are widened, never narrowed", () => {
    const all = MINE.map(text).join("\n");
    const redeclared = [...all.matchAll(/create or replace function\s+([a-z_0-9]+)/gi)].map((m) => m[1]).sort();
    expect(redeclared).toEqual([
      "community_voting_candidacy_create", "community_voting_group_complete", "community_voting_guard_entry_kind", "community_voting_normalize_public_code",
      "community_voting_retention_due", "create_community_voting_group_entry_atomically", "open_community_voting_registration_atomically",
      "register_community_voting_candidacy_atomically", "register_community_voting_category_round_atomically",
    ]);
    const dropped = topLevel(all).filter((statement) => /\bdrop\s+constraint\b/i.test(statement));
    expect(dropped.map((statement) => /drop constraint\s+([a-z_0-9]+)/i.exec(statement)?.[1]).sort()).toEqual([
      "community_voting_candidacies_code_shape", "community_voting_category_rounds_category_values", "community_voting_operator_actions_values",
    ]);
    // each one is re-added under the SAME name, in the next statement of the file
    for (const name of ["community_voting_candidacies_code_shape", "community_voting_category_rounds_category_values", "community_voting_operator_actions_values"]) {
      expect(all.match(new RegExp(`add constraint ${name}\\b`, "g")) ?? []).toHaveLength(1);
    }
    const created = [...all.matchAll(/create table\s+([a-z_0-9]+)/gi)].map((m) => m[1]).sort();
    expect(created).toEqual(["community_voting_contest_categories", "community_voting_contest_configs", "community_voting_photo_captures"]);
  });
});

// ============================================================ what the entries are made of: the SQL, pinned statically

describe("what the entries are made of (PHOTO or PERFORMANCE) lives in ONE column and touches no photo, consent, approval, start or erasure function", () => {
  const dir = path.join(process.cwd(), "supabase/migrations");
  const FILES = ["20261221190000_community_voting_pending_photo_recovery.sql", "20261221190100_community_voting_configurable_contests.sql", "20261221190200_community_voting_photo_capture_idempotency.sql"];
  const sqlOf = (file: string) => readFileSync(path.join(dir, file), "utf8");
  const MIGRATION = sqlOf("20261221190100_community_voting_configurable_contests.sql");
  const noComments = (sql: string) => sql.replace(/--[^\n]*/g, "");
  /** The body of `create [or replace] function <name>(…) … as $$ BODY $$`, without comments. */
  const bodyOf = (sql: string, name: string): string => {
    const head = new RegExp(`create (?:or replace )?function\\s+${name}\\s*\\(`, "i").exec(sql);
    if (!head) return "";
    const opening = /\bas\s+\$\$/.exec(sql.slice(head.index));
    if (!opening) return "";
    const start = head.index + opening.index + opening[0].length;
    const end = sql.indexOf("$$", start);
    return end < 0 ? "" : noComments(sql.slice(start, end));
  };
  /** The five things the design says, as one yes/no per rule, so that the same rules can be shown to fail on a copy that breaks one. */
  const rules = (sql: string) => {
    const table = noComments(sql).match(/create table community_voting_contest_configs \([\s\S]*?\n\);/i)?.[0] ?? "";
    const guard = bodyOf(sql, "community_voting_guard_contest_config");
    const register = bodyOf(sql, "register_community_voting_configured_category_atomically");
    const definition = bodyOf(sql, "community_voting_contest_definition_json");
    const identity = guard.indexOf("never changes");
    const media = guard.indexOf("new.entry_media_kind is distinct from old.entry_media_kind");
    const frozen = guard.indexOf("community_voting_contest_frozen(old.contest_id)");
    return {
      "the column is text, not null, default PHOTO": /entry_media_kind\s+text not null default 'PHOTO'/.test(table),
      "only PHOTO and PERFORMANCE pass the check": /community_voting_contest_configs_entry_media_values check \(entry_media_kind in \('PHOTO', 'PERFORMANCE'\)\)/.test(table),
      "the guard refuses a change, as history-immutable, after the identity check and before the freeze check": identity > -1 && media > identity && frozen > media && /COMMUNITY_VOTING_HISTORY_IMMUTABLE: what the entries of a contest are made of/.test(guard),
      "the registration takes the field only when present and only as the exact text PHOTO or PERFORMANCE": /v_media text := 'PHOTO'/.test(register) && /p_config \? 'entryMedia'/.test(register) && /jsonb_typeof\(p_config -> 'entryMedia'\) <> 'string'/.test(register) && /\(p_config ->> 'entryMedia'\) not in \('PHOTO', 'PERFORMANCE'\)/.test(register) && /CV_CONFIG_INVALID: entryMedia is PHOTO or PERFORMANCE/.test(register),
      "the registration stores it in the same insert that creates the configuration": /insert into community_voting_contest_configs \(contest_id, name, time_zone, entry_media_kind, updated_by_member_id\)\s+values \(v_contest, v_name, v_zone, v_media, p_operator_member_id\)/.test(register),
      "the definition says it, for the public and for the operator": /'entryMedia', v_cfg\.entry_media_kind/.test(definition),
    } as Record<string, boolean>;
  };

  it("the migration obeys each of the six rules", () => {
    for (const [rule, held] of Object.entries(rules(MIGRATION))) expect(held, rule).toBe(true);
  });

  it("negative control: a copy that breaks one rule is caught by exactly that rule", () => {
    const mutations: Array<[string, string, string]> = [
      ["the column is text, not null, default PHOTO", "entry_media_kind     text not null default 'PHOTO'", "entry_media_kind     text null"],
      ["only PHOTO and PERFORMANCE pass the check", "entry_media_kind in ('PHOTO', 'PERFORMANCE')", "entry_media_kind in ('PHOTO', 'PERFORMANCE', 'VIDEO')"],
      ["the guard refuses a change, as history-immutable, after the identity check and before the freeze check", "if new.entry_media_kind is distinct from old.entry_media_kind then", "if false then"],
      ["the registration takes the field only when present and only as the exact text PHOTO or PERFORMANCE", "jsonb_typeof(p_config -> 'entryMedia') <> 'string' or ", ""],
      ["the registration stores it in the same insert that creates the configuration", "values (v_contest, v_name, v_zone, v_media, p_operator_member_id)", "values (v_contest, v_name, v_zone, 'PHOTO', p_operator_member_id)"],
      ["the definition says it, for the public and for the operator", "'entryMedia', v_cfg.entry_media_kind,", ""],
    ];
    for (const [rule, from, to] of mutations) {
      expect(MIGRATION.split(from), `the text to break for «${rule}» exists exactly once`).toHaveLength(2);
      const broken = rules(MIGRATION.replace(from, to));
      expect(Object.entries(broken).filter(([, held]) => !held).map(([name]) => name), rule).toEqual([rule]);
    }
  });

  it("`entry_media_kind` appears in exactly the table and three function bodies — the photo, consent, approval, start and erasure functions never read it", () => {
    const where = (file: string) => {
      const sql = noComments(sqlOf(file));
      const bodies = [...sql.matchAll(/create (?:or replace )?function\s+([a-z_0-9]+)\s*\(/gi)].map((m) => m[1]).filter((name) => bodyOf(sqlOf(file), name).includes("entry_media_kind")).sort();
      const outsideBodies = sql.replace(/\$\$[\s\S]*?\$\$/g, "''");
      return { bodies, table: /create table community_voting_contest_configs[\s\S]*?entry_media_kind/.test(outsideBodies), anywhereElse: (outsideBodies.match(/entry_media_kind/g) ?? []).length };
    };
    expect(where("20261221190100_community_voting_configurable_contests.sql")).toEqual({
      bodies: ["community_voting_contest_definition_json", "community_voting_guard_contest_config", "register_community_voting_configured_category_atomically"],
      table: true,
      anywhereElse: 2, // the column and its check constraint, both inside the table statement
    });
    for (const file of [FILES[0], FILES[2]]) expect(where(file), file).toEqual({ bodies: [], table: false, anywhereElse: 0 });
    // negative control: the scan sees a body that does read it
    const sneaky = MIGRATION.replace("select * into v_cfg from community_voting_contest_configs k where k.contest_id = p_contest_id;", "select * into v_cfg from community_voting_contest_configs k where k.contest_id = p_contest_id and k.entry_media_kind is not null;");
    expect(sneaky).not.toBe(MIGRATION);
    expect(bodyOf(sneaky, "community_voting_contest_definition_json")).toContain("entry_media_kind is not null");
  });

  it("the migration adds the column inside the table's own statement: nothing alters an existing table, so no existing row is rewritten", () => {
    expect(noComments(MIGRATION)).not.toMatch(/alter table community_voting_contest_configs\s+add/i);
    expect(noComments(MIGRATION)).not.toMatch(/alter table\s+community_voting_contest_configs[^;]*entry_media_kind/i);
  });
});
