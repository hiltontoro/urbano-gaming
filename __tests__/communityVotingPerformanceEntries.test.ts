import { describe, expect, it, vi } from "vitest";

import { CATEGORIES, CATEGORY_KEYS } from "../lib/gaming/communityVoting/contest/categories";
import { getOperatorConfig } from "../lib/gaming/communityVoting/contest/configuredOperations";
import { findCategory } from "../lib/gaming/communityVoting/contest/definitions";
import type { ContestDefinition } from "../lib/gaming/communityVoting/contest/definitions";
import {
  findStationCandidacy,
  getContestPublicInfo,
  getDeliveryMaterial,
  recordMemberConsent,
  registerAsContestant,
  registerCommunityVotingCategoryRound,
} from "../lib/gaming/communityVoting/contest/operations";
import { SupabaseContestRepository } from "../lib/gaming/communityVoting/contest/supabaseContestRepository";
import type { SupabaseContestRepository as ContestRepo } from "../lib/gaming/communityVoting/contest/supabaseContestRepository";
import { ALL_TEXT_SETS, CONFIGURED_TEXTS, LEGACY_TEXTS, PERFORMANCE_TEXTS, textsFor } from "../lib/gaming/communityVoting/contest/texts";
import { sha256Hex } from "../lib/gaming/communityVoting/rounds/constants";
import { resolveContestFacts } from "../lib/gaming/communityVoting/rounds/http";
import { openRound, recordGalleryConsent, recordPromoConsent } from "../lib/gaming/communityVoting/rounds/operations";
import type { ContestFacts, OperatorContext } from "../lib/gaming/communityVoting/rounds/types";
import { getRoundPublicInfo, PUBLIC_TEXTS } from "../lib/gaming/communityVoting/rounds/voterOperations";
import type { CommunityVotingErrorCode } from "../lib/gaming/communityVoting/types";

/**
 * A contest whose entries are PERFORMANCES (a karaoke night, a talent show): the server layer. What the contest is made of is fixed when it is created and
 * read from its definition; from there each operation that speaks to a person — the statements they accept, the question they are asked, the message the
 * operator sends — uses the contest's OWN words, and a request that presents the other contest's words is refused before anything is written. The
 * photograph contest (configured or historical) must come out exactly as it did: every test here that is about performances has a twin for photographs.
 */

const CONTEST = "11111111-2222-4333-8444-555555555555";
const INSTANCE = "aaaaaaaa-bbbb-4ccc-8ddd-000000000001";
const ENTRY = "eeeeeeee-bbbb-4ccc-8ddd-000000000009";
const PHOTO_ID = "ffffffff-bbbb-4ccc-8ddd-000000000003";
const AUTH_USER = "99999999-bbbb-4ccc-8ddd-000000000007";
const OPERATOR = "77777777-bbbb-4ccc-8ddd-000000000005";
const KEY_A = "CAT_AAAAAAAAAA";
const KEY_B = "CAT_BBBBBBBBBB";
const CTX: OperatorContext = { instanceId: INSTANCE, hostToken: "host-token", operatorMemberId: OPERATOR };
type Media = "PHOTO" | "PERFORMANCE";

const definition = (entryMedia: Media): ContestDefinition => ({
  contestId: CONTEST,
  format: "CONFIGURED",
  name: "Noche de karaoke",
  timeZone: "America/Tegucigalpa",
  entryMedia,
  categories: [
    { key: KEY_A as never, position: 1, kind: "INDIVIDUAL", name: { es: "Mejor voz", en: "Mejor voz" }, prompt: null },
    { key: KEY_B as never, position: 2, kind: "GROUP", name: { es: "Mejor dúo", en: "Mejor dúo" }, prompt: { es: "¿Qué dúo te hizo cantar?", en: "¿Qué dúo te hizo cantar?" } },
  ],
});

const voterDeps = () => ({
  repo: {} as never,
  emailVerifier: { verifyAccessToken: vi.fn(async () => ({ authUserId: AUTH_USER, emailVerified: true })) },
  gamingRepo: { resolveGamingMemberByAuthUserId: vi.fn(async () => ({ gamingMemberId: "m1", authUserId: AUTH_USER, displayName: "X", createdAt: "" })), createGamingMember: vi.fn() } as never,
});
const registrationBody = (t: { requirements: { version: string }; whatsappDelivery: { version: string } }) => ({
  publicName: " Ana canta ", adultConfirmed: true, requirementsAccepted: true, requirementsVersion: t.requirements.version,
  whatsapp: "+504 9988-7766", whatsappConfirmed: true, deliveryAuthorized: true, deliveryVersion: t.whatsappDelivery.version,
});
const rejectsWith = async (p: Promise<unknown>, code: CommunityVotingErrorCode) => { await expect(p).rejects.toMatchObject({ name: "CommunityVotingError", code }); };

/** A fake contest repository: only what the operations under test call, and a record of every call that WRITES. */
function repoFor(media: Media | "LEGACY", over: Record<string, unknown> = {}) {
  const writes: string[] = [];
  const write = (name: string, value: unknown) => vi.fn(async (input: unknown) => { writes.push(name); return typeof value === "function" ? (value as (i: unknown) => unknown)(input) : value; });
  const legacy = media === "LEGACY";
  const raw = {
    bindVoter: write("bindVoter", { bindingId: "b1", instanceId: INSTANCE, created: true }),
    registerCandidacy: write("registerCandidacy", { entryId: ENTRY, categoryKey: legacy ? "SEXIEST" : KEY_A, publicCode: legacy ? "HAL-K7M2Q" : "VOT-K7M2Q", publicName: "Ana canta", kind: "INDIVIDUAL" }),
    readCategoryOf: vi.fn(async () => ({ contestId: CONTEST, categoryKey: legacy ? "SEXIEST" : KEY_A })),
    readContestDefinition: vi.fn(async () => definition(legacy ? "PHOTO" : media)),
    recordMemberConsent: write("recordMemberConsent", { ok: true }),
    readRegistrationContact: vi.fn(async () => ({ whatsapp: "+50499887766", deliveryStatus: "PENDING" })),
    readCategoryStructure: vi.fn(async () => [{ entryId: ENTRY, kind: "INDIVIDUAL", publicCode: "VOT-K7M2Q", publicName: "Ana canta" }]),
    ...over,
  };
  return { repo: raw as unknown as ContestRepo, raw: raw as Record<string, ReturnType<typeof vi.fn>>, writes };
}
const factsCtx = (facts: ContestFacts): OperatorContext => {
  const ctx = { ...CTX };
  Object.defineProperty(ctx, "resolveContest", { enumerable: false, value: async () => facts });
  return ctx;
};

// ================================================================ the words

describe("the texts of a contest of performances", () => {
  const FOUR = (t: typeof PERFORMANCE_TEXTS) => [t.requirements, t.whatsappDelivery, t.galleryConsent, t.promoConsent];

  it("picks the set by what the contest is made of: photographs unless the contest says performances — and the historical contest is always photographs", () => {
    expect(textsFor("CONFIGURED")).toBe(CONFIGURED_TEXTS);
    expect(textsFor("CONFIGURED", "PHOTO")).toBe(CONFIGURED_TEXTS);
    expect(textsFor("CONFIGURED", "PERFORMANCE")).toBe(PERFORMANCE_TEXTS);
    expect(textsFor("LEGACY")).toBe(LEGACY_TEXTS);
    expect(textsFor("LEGACY", "PERFORMANCE")).toBe(LEGACY_TEXTS);
    expect([LEGACY_TEXTS.entryMedia, CONFIGURED_TEXTS.entryMedia, PERFORMANCE_TEXTS.entryMedia]).toEqual(["PHOTO", "PHOTO", "PERFORMANCE"]);
    expect(PERFORMANCE_TEXTS.format).toBe("CONFIGURED");
    expect(ALL_TEXT_SETS).toEqual([LEGACY_TEXTS, CONFIGURED_TEXTS, PERFORMANCE_TEXTS]);
  });

  it("gives every statement its own version in the `configured-` namespace the database requires, marked as a draft, and a digest of exactly its text", () => {
    const versions = ALL_TEXT_SETS.flatMap((set) => [set.requirements, set.whatsappDelivery, set.galleryConsent, set.promoConsent].map((t) => t.version));
    expect(new Set(versions).size).toBe(versions.length); // twelve statements, twelve versions: none shared between the three sets
    for (const t of FOUR(PERFORMANCE_TEXTS)) {
      expect(t.version, t.version).toMatch(/^configured-v1-performance-[a-z-]+-draft$/);
      expect(t.version, t.version).toMatch(/^[A-Za-z0-9._-]{1,64}$/); // the shape the consent tables and the registration function accept
      expect(t.sha256, t.version).toBe(sha256Hex(t.text));
    }
    // the photograph set is untouched (its versions, and so its recorded consents, mean what they meant)
    expect(FOUR(CONFIGURED_TEXTS).map((t) => t.version)).toEqual(["configured-v1-requirements-draft", "configured-v1-whatsapp-delivery-draft", "configured-v1-gallery-draft", "configured-v1-promo-draft"]);
  });

  it("speaks of a CARD and never of a photograph, a costume, a venue or an event — and says nothing the database would not do", () => {
    const everything = [...FOUR(PERFORMANCE_TEXTS).map((t) => t.text), PERFORMANCE_TEXTS.defaultPrompt, PERFORMANCE_TEXTS.deliveryMessage({ publicName: "Ana", publicCode: "VOT-K7M2Q", ficheUrl: "https://example.test/x", contestName: "Noche de karaoke" })].join("\n");
    expect(everything).not.toMatch(/foto|halloween|disfraz|the pub|beer box|medianoche|premio|level ?33/i);
    expect(PERFORMANCE_TEXTS.galleryConsent.text).toMatch(/tarjeta/);
    expect(PERFORMANCE_TEXTS.promoConsent.text).toMatch(/tarjeta/);
    expect(PERFORMANCE_TEXTS.whatsappDelivery.text).toMatch(/mi tarjeta/);
    expect(PERFORMANCE_TEXTS.requirements.text).toMatch(/cree la tarjeta/);
    // the erasure after seven periods removes the IMAGE of the card (and the WhatsApp numbers); the public name stays with the result, so no sentence promises that a name or a title is erased
    expect(everything).not.toMatch(/borr|elimin|destru|suprim|desaparec/i);
    expect(PERFORMANCE_TEXTS.galleryConsent.text).toMatch(/la imagen de mi tarjeta se conserva siete períodos de 24 horas desde el cierre programado de la votación/);
    expect(PERFORMANCE_TEXTS.requirements.text).toMatch(/siete períodos de 24 horas desde el cierre programado de la votación del concurso, también para las tarjetas de ganadores/);
    expect(PERFORMANCE_TEXTS.prizePromise).toBeNull();
    // the photograph texts DO say photograph: the twin that shows the scan above can fail
    expect([...FOUR(CONFIGURED_TEXTS).map((t) => t.text)].join("\n")).toMatch(/foto/i);
  });

  it("composes the message the operator sends with the code of the PARTICIPATION, the contest's name and the ficha", () => {
    const message = PERFORMANCE_TEXTS.deliveryMessage({ publicName: "Ana", publicCode: "VOT-K7M2Q", ficheUrl: "https://example.test/ficha", contestName: "Noche de karaoke" });
    expect(message).toBe("Hola Ana, te escribimos del concurso Noche de karaoke. Tu código de participación es VOT-K7M2Q. Aquí está tu ficha: https://example.test/ficha");
    expect(PERFORMANCE_TEXTS.deliveryMessage({ publicName: null, publicCode: "VOT-K7M2Q", ficheUrl: "https://x", contestName: null })).toMatch(/^Hola, te escribimos del concurso\. Tu código/);
    expect(message).not.toMatch(/foto|imagen|adjunt/i);
  });
});

// ================================================================ registering

describe("registering as a contestant: the words presented must be the contest's own", () => {
  it("a contest of performances takes the performance versions and records THEIR digests", async () => {
    const { repo, raw, writes } = repoFor("PERFORMANCE");
    const out = await registerAsContestant(repo, voterDeps(), "Bearer good", INSTANCE, registrationBody(PERFORMANCE_TEXTS));
    expect(writes).toEqual(["bindVoter", "registerCandidacy"]);
    expect(raw.registerCandidacy).toHaveBeenCalledWith(expect.objectContaining({
      requirementsVersion: PERFORMANCE_TEXTS.requirements.version, requirementsSha256: PERFORMANCE_TEXTS.requirements.sha256,
      deliveryVersion: PERFORMANCE_TEXTS.whatsappDelivery.version, deliverySha256: PERFORMANCE_TEXTS.whatsappDelivery.sha256,
    }));
    expect(out.candidacy).toMatchObject({ publicCode: "VOT-K7M2Q", state: "REGISTERED" });
  });

  it("twin: a contest of photographs takes the photograph versions, exactly as before", async () => {
    const { repo, raw } = repoFor("PHOTO");
    await registerAsContestant(repo, voterDeps(), "Bearer good", INSTANCE, registrationBody(CONFIGURED_TEXTS));
    expect(raw.registerCandidacy).toHaveBeenCalledWith(expect.objectContaining({ requirementsVersion: CONFIGURED_TEXTS.requirements.version, deliverySha256: CONFIGURED_TEXTS.whatsappDelivery.sha256 }));
  });

  it("refuses the OTHER contest's words — a stale or mixed page — before the person is bound or anything is written", async () => {
    const attempts: Array<[string, Media | "LEGACY", ReturnType<typeof registrationBody>]> = [
      ["photograph words in a contest of performances", "PERFORMANCE", registrationBody(CONFIGURED_TEXTS)],
      ["performance words in a contest of photographs", "PHOTO", registrationBody(PERFORMANCE_TEXTS)],
      ["performance words in the historical contest", "LEGACY", registrationBody(PERFORMANCE_TEXTS)],
      ["performance requirements with photograph delivery words", "PERFORMANCE", { ...registrationBody(PERFORMANCE_TEXTS), deliveryVersion: CONFIGURED_TEXTS.whatsappDelivery.version }],
      ["photograph requirements with performance delivery words", "PERFORMANCE", { ...registrationBody(CONFIGURED_TEXTS), deliveryVersion: PERFORMANCE_TEXTS.whatsappDelivery.version }],
    ];
    for (const [label, media, body] of attempts) {
      const { repo, writes } = repoFor(media);
      await rejectsWith(registerAsContestant(repo, voterDeps(), "Bearer good", INSTANCE, body), "INVALID_REQUEST");
      expect(writes, label).toEqual([]);
    }
  });

  it("the historical contest never reads a definition: it registers with its own words exactly as before", async () => {
    const { repo, raw, writes } = repoFor("LEGACY");
    await registerAsContestant(repo, voterDeps(), "Bearer good", INSTANCE, registrationBody(LEGACY_TEXTS));
    expect(writes).toEqual(["bindVoter", "registerCandidacy"]);
    expect(raw.readContestDefinition).not.toHaveBeenCalled();
  });
});

// ================================================================ consents, the question, the member's consent, the message

describe("the statements and the question follow the contest's media", () => {
  const entry = "eeeeeeee-bbbb-4ccc-8ddd-0000000000aa";
  const consentRepo = () => {
    const recordEntryConsent = vi.fn(async () => ({ ok: true }));
    const recordPromoConsentFn = vi.fn(async () => ({ ok: true }));
    const startRound = vi.fn(async () => ({ ok: true }));
    return { repo: { recordEntryConsent, recordPromoConsent: recordPromoConsentFn, startRound } as never, recordEntryConsent, recordPromoConsent: recordPromoConsentFn, startRound };
  };
  const facts = (entryMedia: Media): ContestFacts => ({ format: "CONFIGURED", contestName: "Noche de karaoke", categoryPrompt: null, entryMedia });
  const gallery = (version: string) => ({ photoId: PHOTO_ID, consentVersion: version, accepted: true, ageConfirmed: true });

  it("records the gallery consent of a performance contest with the performance statement; the photograph statement is a stale page there, and the other way round", async () => {
    for (const [media, set, other] of [["PERFORMANCE", PERFORMANCE_TEXTS, CONFIGURED_TEXTS], ["PHOTO", CONFIGURED_TEXTS, PERFORMANCE_TEXTS]] as const) {
      const ok = consentRepo();
      await recordGalleryConsent(ok.repo, factsCtx(facts(media)), entry, gallery(set.galleryConsent.version));
      expect(ok.recordEntryConsent, media).toHaveBeenCalledWith(expect.objectContaining({ consentVersion: set.galleryConsent.version, statementSha256: set.galleryConsent.sha256 }));
      const stale = consentRepo();
      await rejectsWith(Promise.resolve().then(() => recordGalleryConsent(stale.repo, factsCtx(facts(media)), entry, gallery(other.galleryConsent.version))), "INVALID_REQUEST");
      expect(stale.recordEntryConsent, media).not.toHaveBeenCalled();
    }
  });

  it("records the promotional decision the same way", async () => {
    for (const [media, set, other] of [["PERFORMANCE", PERFORMANCE_TEXTS, CONFIGURED_TEXTS], ["PHOTO", CONFIGURED_TEXTS, PERFORMANCE_TEXTS]] as const) {
      const ok = consentRepo();
      await recordPromoConsent(ok.repo, factsCtx(facts(media)), entry, { consentVersion: set.promoConsent.version, decision: "ACCEPTED" });
      expect(ok.recordPromoConsent, media).toHaveBeenCalledWith(expect.objectContaining({ consentVersion: set.promoConsent.version, statementSha256: set.promoConsent.sha256, decision: "ACCEPTED" }));
      const stale = consentRepo();
      await rejectsWith(Promise.resolve().then(() => recordPromoConsent(stale.repo, factsCtx(facts(media)), entry, { consentVersion: other.promoConsent.version, decision: "ACCEPTED" })), "INVALID_REQUEST");
      expect(stale.recordPromoConsent, media).not.toHaveBeenCalled();
    }
  });

  it("a round of the historical contest (no resolver) still records the historical statements", async () => {
    const ok = consentRepo();
    await recordGalleryConsent(ok.repo, { ...CTX }, entry, gallery(LEGACY_TEXTS.galleryConsent.version));
    expect(ok.recordEntryConsent).toHaveBeenCalledWith(expect.objectContaining({ statementSha256: LEGACY_TEXTS.galleryConsent.sha256 }));
    const stale = consentRepo();
    await rejectsWith(Promise.resolve().then(() => recordGalleryConsent(stale.repo, { ...CTX }, entry, gallery(PERFORMANCE_TEXTS.galleryConsent.version))), "INVALID_REQUEST");
  });

  it("records a group member's consent with the contest's own gallery statement", async () => {
    for (const [media, set, other] of [["PERFORMANCE", PERFORMANCE_TEXTS, CONFIGURED_TEXTS], ["PHOTO", CONFIGURED_TEXTS, PERFORMANCE_TEXTS]] as const) {
      const { repo, raw } = repoFor(media);
      const ctx = factsCtx(facts(media));
      await recordMemberConsent(repo, ctx, entry, gallery(set.galleryConsent.version));
      expect(raw.recordMemberConsent, media).toHaveBeenCalledWith(expect.objectContaining({ consentVersion: set.galleryConsent.version, statementSha256: set.galleryConsent.sha256 }));
      const stale = repoFor(media);
      await rejectsWith(recordMemberConsent(stale.repo, ctx, entry, gallery(other.galleryConsent.version)), "INVALID_REQUEST");
      expect(stale.raw.recordMemberConsent, media).not.toHaveBeenCalled();
    }
  });

  it("opens a round asking the category's own question, or the contest's default one — the performance default for a contest of performances", async () => {
    const cases: Array<[string, ContestFacts, string]> = [
      ["performances, no category question", facts("PERFORMANCE"), PERFORMANCE_TEXTS.defaultPrompt],
      ["photographs, no category question", facts("PHOTO"), CONFIGURED_TEXTS.defaultPrompt],
      ["performances, the category's own question", { ...facts("PERFORMANCE"), categoryPrompt: "¿Qué dúo te hizo cantar?" }, "¿Qué dúo te hizo cantar?"],
      ["a configured answer that predates the field", { format: "CONFIGURED", contestName: "X", categoryPrompt: null }, CONFIGURED_TEXTS.defaultPrompt],
    ];
    for (const [label, f, expected] of cases) {
      const { repo, startRound } = consentRepo();
      await openRound(repo, factsCtx(f), {});
      expect(startRound, label).toHaveBeenCalledWith(expect.objectContaining({ promptText: expected }));
    }
    expect(PERFORMANCE_TEXTS.defaultPrompt).not.toBe(CONFIGURED_TEXTS.defaultPrompt);
  });

  it("composes the delivery message with the contest's own wording", async () => {
    for (const [media, set] of [["PERFORMANCE", PERFORMANCE_TEXTS], ["PHOTO", CONFIGURED_TEXTS]] as const) {
      const { repo } = repoFor(media);
      const out = await getDeliveryMaterial(repo, CTX, ENTRY, "https://gaming.example.test");
      expect(out.message, media).toBe(set.deliveryMessage({ publicName: "Ana canta", publicCode: "VOT-K7M2Q", ficheUrl: out.ficheUrl, contestName: "Noche de karaoke" }));
    }
  });
});

// ================================================================ what each page is told

describe("what the pages are told about the contest", () => {
  const info = (phase: "NOT_OPEN" | "OPEN") => ({
    roundRole: "PRELIMINARY", sessionState: phase === "OPEN" ? "LOBBY_LOCKED" : "LOBBY_OPEN", interactionState: phase === "OPEN" ? "PROMPT_ACTIVE" : null, openedAt: null, windowSeconds: null,
    deadlineAt: "2026-11-01T06:00:00.000Z", serverNow: "2026-11-01T03:00:00.000Z", locationRequired: false, registrationOpensAt: "2026-11-01T02:00:00.000Z", contestantCutoffAt: "2026-11-01T05:00:00.000Z",
    votingOpensAt: "2026-11-01T05:00:00.000Z", votingClosesAt: "2026-11-01T06:00:00.000Z", scheduleStatus: "TENTATIVE", approvedContestants: 2, closed: false, published: false, isTest: false,
  });
  const refs = (keys: string[]) => keys.map((k, i) => ({ categoryKey: k, instanceId: `00000000-0000-4000-8000-00000000000${i + 1}`, listed: true, purpose: "LIVE" as const, registrationOpened: true }));

  it("the contest's public answer says what its entries are made of (a configured contest only) and carries that contest's statements and default question", async () => {
    for (const [media, set] of [["PERFORMANCE", PERFORMANCE_TEXTS], ["PHOTO", CONFIGURED_TEXTS]] as const) {
      const { repo } = repoFor(media, { readContestCategories: vi.fn(async () => refs([KEY_A, KEY_B])), readRoundPublicInfo: vi.fn(async () => info("NOT_OPEN")) });
      const out = await getContestPublicInfo(repo, CONTEST);
      expect(out, media).toMatchObject({ format: "CONFIGURED", name: "Noche de karaoke", entryMedia: media });
      expect(out.texts.requirements, media).toEqual({ version: set.requirements.version, text: set.requirements.text });
      expect(out.texts.whatsappDelivery, media).toEqual({ version: set.whatsappDelivery.version, text: set.whatsappDelivery.text });
      expect(out.texts.galleryConsent, media).toEqual({ version: set.galleryConsent.version, text: set.galleryConsent.text });
      // category A has no question of its own (the contest's default is used); category B has
      expect(out.categories[0].prompt, media).toEqual({ es: set.defaultPrompt, en: set.defaultPrompt });
      expect(out.categories[1].prompt, media).toEqual({ es: "¿Qué dúo te hizo cantar?", en: "¿Qué dúo te hizo cantar?" });
    }
  });

  it("the historical contest's public answer has no `entryMedia` and no `format`, exactly as before", async () => {
    const { repo } = repoFor("LEGACY", { readContestCategories: vi.fn(async () => refs(["MOST_ELABORATE", "SEXIEST", "BEST_GROUP", "FUNNIEST"])), readRoundPublicInfo: vi.fn(async () => info("NOT_OPEN")) });
    const out = await getContestPublicInfo(repo, CONTEST);
    expect(Object.keys(out)).not.toContain("entryMedia");
    expect(Object.keys(out)).not.toContain("format");
    expect(out.texts.galleryConsent.version).toBe(LEGACY_TEXTS.galleryConsent.version);
    expect(raw(repo).readContestDefinition).not.toHaveBeenCalled();
  });

  it("a round's public information serves the contest's statements and question; a repository that knows no configured contest serves the historical texts", async () => {
    const roundRepo = (media: Media, categoryPrompt: string | null) => ({
      readRoundPublicInfo: vi.fn(async () => info("NOT_OPEN")),
      readContestFormatOf: vi.fn(async () => ({ contestId: CONTEST, format: "CONFIGURED" as const })),
      readCategoryOf: vi.fn(async () => ({ contestId: CONTEST, categoryKey: KEY_A })),
      readContestDefinition: vi.fn(async () => ({ ...definition(media), categories: [{ ...definition(media).categories[0], prompt: categoryPrompt ? { es: categoryPrompt, en: categoryPrompt } : null }] })),
    });
    // (the format of a round is remembered per round id, so each case has its own id)
    const ids = ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2", "00000000-0000-4000-8000-0000000000a3", "00000000-0000-4000-8000-0000000000a4"];
    const performance = await getRoundPublicInfo(roundRepo("PERFORMANCE", null) as never, ids[0]);
    expect(performance.texts.galleryConsent).toEqual({ version: PERFORMANCE_TEXTS.galleryConsent.version, text: PERFORMANCE_TEXTS.galleryConsent.text });
    expect(performance.texts.promoConsent).toEqual({ version: PERFORMANCE_TEXTS.promoConsent.version, text: PERFORMANCE_TEXTS.promoConsent.text });
    expect(performance.texts.prompts).toEqual({ PRELIMINARY: PERFORMANCE_TEXTS.defaultPrompt, FINAL: PERFORMANCE_TEXTS.defaultPrompt });
    const photo = await getRoundPublicInfo(roundRepo("PHOTO", null) as never, ids[1]);
    expect(photo.texts.galleryConsent).toEqual({ version: CONFIGURED_TEXTS.galleryConsent.version, text: CONFIGURED_TEXTS.galleryConsent.text });
    expect(photo.texts.prompts).toEqual({ PRELIMINARY: CONFIGURED_TEXTS.defaultPrompt, FINAL: CONFIGURED_TEXTS.defaultPrompt });
    const own = await getRoundPublicInfo(roundRepo("PERFORMANCE", "¿Quién cantó mejor?") as never, ids[2]);
    expect(own.texts.prompts).toEqual({ PRELIMINARY: "¿Quién cantó mejor?", FINAL: "¿Quién cantó mejor?" });
    const plain = await getRoundPublicInfo({ readRoundPublicInfo: vi.fn(async () => info("NOT_OPEN")) } as never, ids[3]);
    expect(plain.texts).toBe(PUBLIC_TEXTS);
  });

  it("the operator's contest answer says what the entries are made of for a configured contest, and nothing for the historical one", async () => {
    for (const media of ["PERFORMANCE", "PHOTO"] as const) {
      const { repo } = repoFor(media, {
        readOperatorContest: vi.fn(async () => ({ legacy: false, definition: definition(media), operator: { purpose: "LIVE", complete: false, missing: [], frozen: false, registrationOpened: false, retentionDueAt: null, schedule: null, instanceIds: { [KEY_A]: INSTANCE, [KEY_B]: null } } })),
      });
      const { contest } = await getOperatorConfig(repo, CTX);
      expect(contest.entryMedia, media).toBe(media);
    }
    const legacy = repoFor("LEGACY", { readOperatorContest: vi.fn(async () => ({ legacy: true, contestId: CONTEST })), readContestCategories: vi.fn(async () => []) });
    const { contest } = await getOperatorConfig(legacy.repo, CTX);
    expect(Object.keys(contest)).not.toContain("entryMedia");
    expect(contest.legacy).toBe(true);
  });

  it("the route layer resolves the facts of a round with the media of its contest (photographs when the contest is the historical one)", async () => {
    const resolver = (format: "LEGACY" | "CONFIGURED", media: Media) => ({
      readContestFormatOf: vi.fn(async () => ({ contestId: CONTEST, format })),
      readContestDefinition: vi.fn(async () => definition(media)),
      readCategoryOf: vi.fn(async () => ({ contestId: CONTEST, categoryKey: KEY_B })),
    }) as unknown as ContestRepo;
    expect(await resolveContestFacts(resolver("CONFIGURED", "PERFORMANCE"), INSTANCE)).toEqual({ format: "CONFIGURED", contestName: "Noche de karaoke", categoryPrompt: "¿Qué dúo te hizo cantar?", entryMedia: "PERFORMANCE" });
    expect(await resolveContestFacts(resolver("CONFIGURED", "PHOTO"), INSTANCE)).toMatchObject({ format: "CONFIGURED", entryMedia: "PHOTO" });
    const legacy = await resolveContestFacts(resolver("LEGACY", "PHOTO"), INSTANCE);
    expect(legacy).toEqual({ format: "LEGACY", contestName: null, categoryPrompt: null });
    expect(Object.keys(legacy)).not.toContain("entryMedia");
  });
});

// ================================================================ creating the contest

describe("creating a contest of performances", () => {
  const SESSION = "11111111-2222-4333-8444-5555555555aa";
  const body = (extra: Record<string, unknown> = {}) => ({
    sessionId: SESSION,
    categoryPosition: 1,
    contestConfig: { name: "Noche de karaoke", timeZone: "America/Tegucigalpa", categories: [{ displayName: "Mejor voz", kind: "INDIVIDUAL" }, { displayName: "Mejor dúo", kind: "GROUP" }], ...extra },
  });
  const created = (media: Media) => ({ instanceId: INSTANCE, sessionId: "sess", contestId: CONTEST, categoryKey: KEY_A, ruleVersion: 1, createdAt: "2026-11-01T00:00:00.000Z", definition: definition(media) });
  const call = (repo: unknown, requestBody: unknown) => registerCommunityVotingCategoryRound(repo as never, { body: requestBody, hostToken: "host-token", operatorMemberId: OPERATOR, allowlistRaw: OPERATOR });
  const input = { sessionId: SESSION, hostToken: "host-token", operatorMemberId: OPERATOR };

  it("sends the media to the repository and answers with the contest as the database defined it", async () => {
    for (const [extra, media] of [[{ entryMedia: "PERFORMANCE" }, "PERFORMANCE"], [{}, "PHOTO"], [{ entryMedia: "PHOTO" }, "PHOTO"]] as const) {
      const registerConfiguredCategoryRound = vi.fn(async () => created(media));
      const answer = await call({ registerConfiguredCategoryRound }, body(extra)) as unknown as { contest: { entryMedia: string } };
      expect(registerConfiguredCategoryRound, JSON.stringify(extra)).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ entryMedia: media }) }));
      expect(answer.contest.entryMedia, JSON.stringify(extra)).toBe(media);
    }
  });

  it("refuses a media that is neither, before the repository is called", async () => {
    for (const bad of ["VIDEO", "photo", null, 7]) {
      const registerConfiguredCategoryRound = vi.fn();
      await rejectsWith(call({ registerConfiguredCategoryRound }, body({ entryMedia: bad })), "CONFIG_INVALID");
      expect(registerConfiguredCategoryRound, String(bad)).not.toHaveBeenCalled();
    }
  });

  it("refuses the flag when it is NOT inside the configuration: it would be ignored and the contest made for photographs for good", async () => {
    const registerConfiguredCategoryRound = vi.fn();
    // the first call, with the flag beside contestConfig instead of inside it
    await expect(call({ registerConfiguredCategoryRound }, { ...body(), entryMedia: "PERFORMANCE" })).rejects.toMatchObject({ name: "CommunityVotingError", code: "INVALID_REQUEST", message: expect.stringContaining("inside contestConfig") });
    // a later call (the contest and a category key) cannot carry it either: the media never changes after the first call
    await rejectsWith(call({ registerConfiguredCategoryRound }, { sessionId: SESSION, contestId: CONTEST, categoryKey: KEY_A, entryMedia: "PERFORMANCE" }), "INVALID_REQUEST");
    expect(registerConfiguredCategoryRound).not.toHaveBeenCalled();
    // CONTROL: the very same body with the flag where it belongs is accepted
    const ok = vi.fn(async () => created("PERFORMANCE"));
    await call({ registerConfiguredCategoryRound: ok }, body({ entryMedia: "PERFORMANCE" }));
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("the repository sends the database `entryMedia` ONLY for performances: a photograph contest's call is byte for byte what it always was", async () => {
    const send = async (entryMedia: Media | undefined) => {
      const repo = new SupabaseContestRepository("http://localhost:54321", "service-key");
      const rows = vi.fn(async () => [{ instance_id: INSTANCE, session_id: "sess", contest_id: CONTEST, category_key: KEY_A, rule_version: 1, created_at: "2026-11-01T00:00:00.000Z", definition: { contestId: CONTEST, name: "Noche de karaoke", timeZone: "UTC", categories: [{ categoryKey: KEY_A, position: 1, displayName: "Mejor voz", kind: "INDIVIDUAL", prompt: null }] } }]);
      (repo as unknown as { rows: unknown }).rows = rows;
      await repo.registerConfiguredCategoryRound({
        ...input, ruleVersion: 1, contestId: null, categoryKey: null, purpose: "LIVE", categoryPosition: 1,
        config: { name: "Noche de karaoke", timeZone: "UTC", categories: [{ displayName: "Mejor voz", kind: "INDIVIDUAL", prompt: null }, { displayName: "Mejor dúo", kind: "GROUP", prompt: null }], ...(entryMedia ? { entryMedia } : {}) },
      } as never);
      return (rows.mock.calls[0] as unknown[])[1] as { p_config: Record<string, unknown> };
    };
    const photo = await send("PHOTO");
    const absent = await send(undefined);
    const performance = await send("PERFORMANCE");
    expect(Object.keys(photo.p_config)).toEqual(["name", "timeZone", "categories"]);
    expect(Object.keys(absent.p_config)).toEqual(["name", "timeZone", "categories"]);
    expect(performance.p_config).toMatchObject({ entryMedia: "PERFORMANCE" });
    expect(findCategory(definition("PERFORMANCE"), KEY_A as never)?.name.es).toBe("Mejor voz");
  });
});

// ================================================================ the station's search by code

/**
 * The operator's search names the category of the candidacy it found. The historical contest must do that exactly as it did before configured contests
 * existed — from its constants, asking the database NOTHING more than the search itself — because its station is the one the real-runtime identity test
 * (`npm run test:identity-runtime`, outside `npm test`) drives with a database that knows no category for the round. Only a configured contest, whose
 * categories are named by its own definition, has to read the round's category and the definition.
 */
describe("the station's search by code asks the database no more than it always did", () => {
  const found = (categoryKey: string, publicCode: string) => ({
    entryId: ENTRY, instanceId: INSTANCE, categoryKey, kind: "INDIVIDUAL", publicCode, publicName: "Ana canta", selfRegistered: true,
    hasWhatsapp: true, deliveryStatus: "PENDING", withdrawn: false, createdAt: "2026-11-01T00:00:00.000Z",
  });

  it("the historical contest names each of its four categories from its constants and reads nothing about the category or the definition", async () => {
    for (const key of CATEGORY_KEYS) {
      const { repo, raw: r } = repoFor("LEGACY", {
        findCandidacyByCode: vi.fn(async () => found(key, "HAL-K7M2Q")),
        readCategoryOf: vi.fn(async () => null), // a database that knows no category for this round: the answer must not depend on it
      });
      const out = await findStationCandidacy(repo, CTX, "HAL-K7M2Q");
      expect(out).toMatchObject({ valid: true, candidacy: { publicCode: "HAL-K7M2Q", categoryKey: key, categoryName: CATEGORIES[key].name } });
      expect(r.findCandidacyByCode).toHaveBeenCalledTimes(1);
      expect(r.readCategoryOf).not.toHaveBeenCalled();
      expect(r.readContestDefinition).not.toHaveBeenCalled();
    }
  });

  it("a code that matches nothing, and text that is not a code, read nothing about the category in any contest", async () => {
    for (const media of ["LEGACY", "PHOTO", "PERFORMANCE"] as const) {
      const { repo, raw: r } = repoFor(media, { findCandidacyByCode: vi.fn(async () => null) });
      expect(await findStationCandidacy(repo, CTX, media === "LEGACY" ? "HAL-22222" : "VOT-22222")).toEqual({ valid: true, candidacy: null });
      expect(await findStationCandidacy(repo, CTX, "no es un código")).toEqual({ valid: false, candidacy: null });
      expect(r.findCandidacyByCode).toHaveBeenCalledTimes(1);
      expect(r.readCategoryOf).not.toHaveBeenCalled();
      expect(r.readContestDefinition).not.toHaveBeenCalled();
    }
  });

  it("a configured contest, of photographs or of performances, is the one that asks: the round's category and the contest's definition once each, and the definition names the category", async () => {
    for (const media of ["PHOTO", "PERFORMANCE"] as const) {
      const { repo, raw: r } = repoFor(media, { findCandidacyByCode: vi.fn(async () => found(KEY_B, "VOT-K7M2Q")) });
      const out = await findStationCandidacy(repo, CTX, "vot-k7m2q");
      expect(out).toMatchObject({ valid: true, candidacy: { publicCode: "VOT-K7M2Q", categoryKey: KEY_B, categoryName: { es: "Mejor dúo" } } });
      expect(r.readCategoryOf).toHaveBeenCalledTimes(1);
      expect(r.readCategoryOf).toHaveBeenCalledWith(INSTANCE);
      expect(r.readContestDefinition).toHaveBeenCalledTimes(1);
      expect(r.readContestDefinition).toHaveBeenCalledWith(CONTEST);
    }
  });

  it("a configured contest whose round the database does not know as a category of it is refused plainly, never answered with a guessed name", async () => {
    const { repo } = repoFor("PHOTO", { findCandidacyByCode: vi.fn(async () => found(KEY_A, "VOT-K7M2Q")), readCategoryOf: vi.fn(async () => null) });
    await rejectsWith(findStationCandidacy(repo, CTX, "VOT-K7M2Q"), "NOT_A_CATEGORY_ROUND");
  });
});

// ================================================================ the format of a round

/**
 * The operator's consents, the opening of a round, the station's photo upload and the public reads of a round first ask what format its contest has, to
 * choose the words. For the finished historical contest and for the two-round pilot that lookup must not need anything the new migrations add: the key of
 * the round's category already says the format (the database admits only the four historical keys in a contest with no configuration, and only generated
 * `CAT_` keys in one that has it), so those rounds are answered from the lookup that existed before. Otherwise, if the code reached production before the
 * migrations did, every public read and every operator action of the finished contest would answer 500 until they were applied.
 */
describe("the format of a round is read without anything the new migrations add, for the historical contest and the pilot", () => {
  const MISSING_FUNCTION = () => new Error("Community Voting database error (PGRST202).");
  /** A repository over a database that has only the functions named in `answers`: any other function does not exist, as before the migrations. */
  const databaseWith = (answers: Record<string, unknown[]>) => {
    const repo = new SupabaseContestRepository("http://localhost:54321", "service-key");
    const rows = vi.fn(async (fn: string, _args: Record<string, unknown>) => {
      if (!(fn in answers)) throw MISSING_FUNCTION();
      return answers[fn];
    });
    (repo as unknown as { rows: unknown }).rows = rows;
    return { repo, rows };
  };
  const roundOf = (categoryKey: string) => ({ read_community_voting_category_of: [{ contest_id: CONTEST, category_key: categoryKey }] });

  it("each of the four historical categories is LEGACY from the round's own category alone: one lookup, none of the new functions", async () => {
    for (const key of CATEGORY_KEYS) {
      const { repo, rows } = databaseWith(roundOf(key));
      expect(await repo.readContestFormatOf(INSTANCE), key).toEqual({ contestId: CONTEST, format: "LEGACY" });
      expect(rows.mock.calls.map(([fn]) => fn), key).toEqual(["read_community_voting_category_of"]);
      expect(rows).toHaveBeenCalledWith("read_community_voting_category_of", { p_instance_id: INSTANCE });
    }
  });

  it("an Instance that is not a category round (the pilot) is null after the one lookup", async () => {
    const { repo, rows } = databaseWith({ read_community_voting_category_of: [] });
    expect(await repo.readContestFormatOf(INSTANCE)).toBeNull();
    expect(rows).toHaveBeenCalledTimes(1);
  });

  it("the facts of an operator request for the historical contest come out LEGACY on a database that lacks every new function", async () => {
    for (const key of CATEGORY_KEYS) {
      const { repo, rows } = databaseWith(roundOf(key));
      expect(await resolveContestFacts(repo, INSTANCE), key).toEqual({ format: "LEGACY", contestName: null, categoryPrompt: null });
      expect(rows.mock.calls.map(([fn]) => fn), key).toEqual(["read_community_voting_category_of"]);
    }
    const pilot = databaseWith({ read_community_voting_category_of: [] });
    expect(await resolveContestFacts(pilot.repo, INSTANCE)).toEqual({ format: "LEGACY", contestName: null, categoryPrompt: null });
  });

  it("a configured contest's key still asks whether its contest is configured, and a failure of that lookup is not hidden", async () => {
    const configured = databaseWith({ ...roundOf(KEY_A), community_voting_contest_is_configured: [{ ok: true }] });
    expect(await configured.repo.readContestFormatOf(INSTANCE)).toEqual({ contestId: CONTEST, format: "CONFIGURED" });
    expect(configured.rows.mock.calls.map(([fn]) => fn)).toEqual(["read_community_voting_category_of", "community_voting_contest_is_configured"]);
    expect(configured.rows).toHaveBeenLastCalledWith("community_voting_contest_is_configured", { p_contest_id: CONTEST });
    const notConfigured = databaseWith({ ...roundOf(KEY_A), community_voting_contest_is_configured: [] });
    expect(await notConfigured.repo.readContestFormatOf(INSTANCE)).toEqual({ contestId: CONTEST, format: "LEGACY" });
    const unavailable = databaseWith(roundOf(KEY_A));
    await expect(unavailable.repo.readContestFormatOf(INSTANCE)).rejects.toThrow(/PGRST202/);
  });
});

/** The raw mock object behind a fake repository (to ask whether a read happened). */
function raw(repo: ContestRepo) {
  return repo as unknown as Record<string, ReturnType<typeof vi.fn>>;
}
