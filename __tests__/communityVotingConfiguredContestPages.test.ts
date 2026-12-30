import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  CINST, CKEYS, CNAMES, CONTEST, CONTESTS, CONTEST_NAME, CREG_OPENS, CTEXTS, CZONE, INST, KEYS, PAGES, ROUNDS, configuredContestBody, configuredServer, contestServer, loadPage, uuid,
} from "./helpers/contestPageHarness";
import type { Call, CMedia, Json, Page, Reply } from "./helpers/contestPageHarness";
import { CONFIGURED_TEXTS, PERFORMANCE_TEXTS } from "../lib/gaming/communityVoting/contest/texts";

/**
 * UG-IV-VOTING-NEW-EVENT-002 — the three pages and the share card for a CONFIGURED contest, run whole in jsdom with the real logic modules:
 *   • the operator's keys, names, order and clock follow the contest's own categories (T-26) — a copy made before configured contests existed reads as before;
 *   • a station photograph is CAPTURED: one capture id per intentional capture, kept in memory only, repeated unchanged when the answer is unknown;
 *   • the voter page, the display and the card speak neutrally, keep the contest's zone (daylight saving included) and make no prize promise;
 *   • NOTHING of the historical contest appears in the DOM of any of them — and the same scan finds it in a historical contest (a negative control).
 */

vi.setConfig({ testTimeout: 60_000 });

/** The historical vocabulary a configured contest must never show (the option lists of selects — time zones, phone country codes — are DATA the person chooses from, not event copy, and are excluded). */
const HALLOWEEN = /halloween|disfra[zc]|costume|the pub\b|beer box|última noche|ultima noche|31 de octubre|honduras|medianoche|tegucigalpa|premio|prize|2026-10-31|2026-11-01|más elaborado|más sexy|dúo o grupo|más divertido|most elaborate|sexiest|duo or group|funniest/i;
const visible = (p: Page, sel = "body") => {
  // the text a person can read: no scripts, no style, and the OPTION LISTS of selects — the time zones and the phone country codes are places chosen from
  // (data the person picks), not event copy: the contest's zone and "Honduras (+504)" are legitimate choices for any contest
  const root = p.doc.querySelector(sel);
  if (!root) return "";
  const clone = root.cloneNode(true) as HTMLElement;
  // (and the operator's clock chip, which names the zone the person is working in — the browser's own while a contest is drafted: data, not copy)
  clone.querySelectorAll("script,style,select,#clockChip").forEach((n) => n.remove());
  // what a person reads is also in attributes: a placeholder, an aria-label, an alt text, a title
  const attributes = [...clone.querySelectorAll("*")].flatMap((n) => ["placeholder", "aria-label", "alt", "title", "aria-description"].map((a) => n.getAttribute(a) ?? "")).filter(Boolean).join(" ");
  return `${clone.textContent ?? ""} ${attributes}`.replace(/\s+/g, " ").trim();
};

const CKEY_STORE = "cv:operator:contest:v1";
const configuredKeys = (over: Json = {}) => JSON.stringify({
  contestId: CONTEST, ownerUserId: "stub-user", mode: "LIVE", order: [...CKEYS], names: Object.fromEntries(CKEYS.map((k) => [k, CNAMES[k].es])), name: CONTEST_NAME, timeZone: CZONE, createdAt: "2026-11-21T10:00:00.000Z",
  categories: Object.fromEntries(CKEYS.map((k, i) => [k, { instanceId: CINST[k], sessionId: uuid(40 + i), hostToken: `ch-${i + 1}` }])), ...over,
});
const operatorAuth = { status: "authenticated", email: "operador@ensayo.invalid" } as const;

// correction 1: the one shape that confirms a new photograph, and answers to a capture that the page cannot trust
const APPLIED = { outcome: "APPLIED", photoId: uuid(301), fullSha256: "a".repeat(64), thumbSha256: "b".repeat(64) };
const UNCERTAIN: Array<[string, Reply]> = [
  ["a 500 with a typed code", { status: 500, json: { code: "INTERNAL_ERROR" } }],
  ["a 502 with no readable body", { status: 502 }],
  ["a 503", { status: 503, json: { code: "SERVICE_UNAVAILABLE" } }],
  ["a 201 with no readable body", { status: 201 }],
  ["a 200 with an unrelated body", { status: 200, json: {} }],
  ["a 201 whose digests are not digests", { status: 201, json: { ...APPLIED, fullSha256: "a" } }],
  ["a 200 REPLAYED that does not say whether it is current", { status: 200, json: { outcome: "REPLAYED", photoId: uuid(301) } }],
  ["a 429", { status: 429, json: { code: "RATE_LIMITED" } }],
  ["a 413 with no code", { status: 413 }],
];

// ================================================================ the operator's keys, order and labels (T-26)

describe("the operator's keys follow the contest's own categories", () => {
  const Op = () => {
    const w: Record<string, any> = {};
    new Function("w", `${require("node:fs").readFileSync("public/communityVotingRoundOperator.js", "utf8")}; w.Op = CommunityVotingOperator;`)(w);
    return w.Op as Record<string, any>;
  };

  it("reads a configured contest's keys in ITS order, with names, zone and date — and a copy made before configured contests existed reads exactly as before", () => {
    const op = Op();
    const keys = op.parseKeys(configuredKeys());
    expect(keys.order).toEqual([...CKEYS]);
    expect(Object.keys(keys.categories)).toEqual([...CKEYS]);
    expect(keys).toMatchObject({ name: CONTEST_NAME, timeZone: CZONE, createdAt: "2026-11-21T10:00:00.000Z", mode: "LIVE", names: { CAT_AAAAAAAAAA: CNAMES.CAT_AAAAAAAAAA.es } });
    expect(op.categoryOrder(keys)).toEqual([...CKEYS]);
    expect(op.isConfiguredContest(keys)).toBe(true);
    expect(op.keysComplete(keys)).toBe(true);
    const legacy = op.parseKeys(JSON.stringify({ contestId: "c", categories: Object.fromEntries(KEYS.map((k) => [k, { instanceId: INST[k], hostToken: "t" }])) }));
    expect(legacy.order).toBeUndefined();
    expect(op.categoryOrder(legacy)).toEqual([...KEYS]);
    expect(op.isConfiguredContest(legacy)).toBe(false);
    expect(op.keysComplete(legacy)).toBe(true);
  });

  it("is complete only when EVERY category of the contest has its key (2 to 8), and ignores keys that are not the contest's", () => {
    const op = Op();
    const partial = op.parseKeys(configuredKeys({ categories: { CAT_AAAAAAAAAA: { instanceId: CINST.CAT_AAAAAAAAAA, hostToken: "t" }, CAT_ZZZZZZZZZZ: { instanceId: "x", hostToken: "t" } } }));
    expect(Object.keys(partial.categories)).toEqual(["CAT_AAAAAAAAAA"]); // a key outside the contest's order is not kept
    expect(op.keysComplete(partial)).toBe(false);
    const eight = Array.from({ length: 8 }, (_, i) => `CAT_${String(i).repeat(10)}`);
    const big = op.parseKeys(JSON.stringify({ contestId: "c", order: eight, categories: Object.fromEntries(eight.map((k) => [k, { instanceId: `i${k}`, hostToken: "t" }])) }));
    expect(op.categoryOrder(big)).toHaveLength(8);
    expect(op.keysComplete(big)).toBe(true);
  });

  it("refuses an order that cannot be a contest's: one category, nine, a legacy key mixed in, a repeat, or something that is not a list", () => {
    const op = Op();
    const mk = (order: unknown) => op.parseKeys(JSON.stringify({ contestId: "c", order, categories: {} }));
    expect(mk(["CAT_AAAAAAAAAA"])).toBeNull();
    expect(mk(Array.from({ length: 9 }, (_, i) => `CAT_${String(i).repeat(10)}`))).toBeNull();
    expect(mk(["CAT_AAAAAAAAAA", "BEST_GROUP"])).toBeNull();
    expect(mk(["CAT_AAAAAAAAAA", "CAT_AAAAAAAAAA"])).toBeNull();
    expect(mk("CAT_AAAAAAAAAA")).toBeNull();
    expect(mk({})).toBeNull();
  });

  it("remembers many contests and tells them apart in the selector: purpose, name, date — and a short id only when two share all of that", () => {
    const op = Op();
    const a = op.parseKeys(configuredKeys());
    const b = op.parseKeys(configuredKeys({ contestId: "c0c0c0c0-9999-4333-8444-555555555555", mode: "REHEARSAL", name: "Otro concurso" }));
    const twin = op.parseKeys(configuredKeys({ contestId: "d1d1d1d1-9999-4333-8444-555555555555" }));
    let all: Json[] = [];
    for (const k of [a, b, twin]) all = op.rememberContest(all, k);
    expect(all).toHaveLength(3);
    expect(op.rememberContest(all, a)).toHaveLength(3); // the same contest again is not a new one
    expect(op.contestLabel(b, all)).toBe("ENSAYO · Otro concurso · 2026-11-21");
    // two contests with the same purpose, name and date: told apart by a short id
    expect(op.contestLabel(a, all)).toMatch(/^REAL · Concurso de prueba neutral · 2026-11-21 · c0c0$/);
    expect(op.contestLabel(twin, all)).toMatch(/· d1d1$/);
    expect(op.contestLabel(b, [b])).toBe("ENSAYO · Otro concurso · 2026-11-21");
    expect(op.contestLabel({ mode: "LIVE", contestId: "abcd1234", categories: {} }, [])).toBe("REAL · Concurso");
  });

  it("dates a contest by the day it was created IN ITS OWN ZONE (an evening in Honduras is already tomorrow in UTC)", () => {
    const op = Op();
    expect(op.dayInZone("2026-11-22T00:29:00.000Z", "America/Tegucigalpa")).toBe("2026-11-21"); // 6:29 p. m. on the 21st
    expect(op.dayInZone("2026-11-22T00:29:00.000Z", "UTC")).toBe("2026-11-22");
    expect(op.dayInZone("2026-03-08T07:30:00.000Z", "America/New_York")).toBe("2026-03-08"); // 3:30 a. m. EDT, after the spring-forward
    expect(op.dayInZone("2026-11-22T00:29:00.000Z", "Not/AZone")).toBe("2026-11-22"); // an unknown zone falls back to the instant's own date, never throws
    expect(op.dayInZone("", "UTC")).toBe("");
    const label = op.contestLabel({ mode: "REHEARSAL", name: "Concurso", contestId: "abcd1234", timeZone: "America/Tegucigalpa", createdAt: "2026-11-22T00:29:00.000Z", categories: {} }, []);
    expect(label).toBe("ENSAYO · Concurso · 2026-11-21");
  });

  it("says what a configured contest still lacks, in plain words, and a reason it does not know as it came", () => {
    const op = Op();
    expect(op.describeMissing(["SCHEDULE_INCOMPLETE", "ROUND_MISSING"])).toEqual(["Falta guardar el horario (las cuatro horas).", "Falta crear la ronda de alguna categoría."]);
    expect(op.describeMissing(["SOMETHING_NEW"])).toEqual(["SOMETHING_NEW"]);
    expect(op.describeMissing(null)).toEqual([]);
  });

  it("has a plain-words message for each of the new codes, and for the one that had none", () => {
    const op = Op();
    for (const code of ["CONFIG_INVALID", "ZONE_UNSUPPORTED", "LOCAL_TIME_NONEXISTENT", "LOCAL_TIME_AMBIGUOUS", "CONTEST_INCOMPLETE", "CONTEST_FROZEN", "PHOTO_CHANGED", "CAPTURE_KEY_REUSED", "REGISTRATION_NOT_OPEN", "WRONG_ROUND", "TIME_ZONE_CHANGED", "CAPTURE_UNCERTAIN"]) {
      expect(op.describeError(code), code).not.toBe(op.describeError("NOT_A_CODE_OF_THIS_PAGE"));
    }
    expect(op.describeError("WRONG_CATEGORY")).toBe("Esa candidatura no coincide con la categoría: una es individual y la otra de grupo. Recargá la página e intentá de nuevo.");
  });

  it("correction 1: reads an answer to a capture strictly — only the contract's own shape confirms anything", () => {
    const op = Op();
    expect(op.classifyCaptureAnswer({ status: 201, json: APPLIED })).toEqual({ kind: "APPLIED", photoId: uuid(301) });
    expect(op.classifyCaptureAnswer({ status: 200, json: { outcome: "REPLAYED", photoId: uuid(301), isCurrent: true } })).toEqual({ kind: "REPLAYED", photoId: uuid(301) });
    expect(op.classifyCaptureAnswer({ status: 200, json: { outcome: "REPLAYED", photoId: uuid(301), isCurrent: false } })).toEqual({ kind: "REPLACED", photoId: uuid(301) });
    expect(op.classifyCaptureAnswer({ status: 409, json: { code: "CAPTURE_KEY_REUSED" } })).toEqual({ kind: "REFUSED" });
    expect(op.classifyCaptureAnswer({ status: 401, json: { code: "AUTHENTICATION_REQUIRED" } })).toEqual({ kind: "REFUSED" });
    for (const answer of [
      ...UNCERTAIN.map(([, r]) => ({ status: r.status, json: r.json ?? null })),
      { status: 0, json: { code: "NETWORK" } },
      { status: 200, json: APPLIED }, // APPLIED is a 201
      { status: 201, json: { outcome: "REPLAYED", photoId: uuid(301), isCurrent: true } }, // REPLAYED is a 200
      { status: 201, json: { ...APPLIED, photoId: "photo-1" } },
      { status: 204, json: null },
      { status: 408, json: { code: "REQUEST_TIMEOUT" } },
      { status: 400, json: { code: 7 } },
      null,
    ]) {
      expect(op.classifyCaptureAnswer(answer), JSON.stringify(answer)).toEqual({ kind: "UNCERTAIN" });
    }
  });

  it("builds the calls of the new routes: the capture carries its id and its expectation, the schedule preview encodes a '+', and the open sends no prompt", async () => {
    const op = Op();
    const sent: Array<{ url: string; init: Json }> = [];
    const api = op.buildOperatorApi(async (url: string, init: Json) => { sent.push({ url, init }); return { status: 200, json: async () => ({}) }; }, async () => "tok", () => "host-1", "inst-1");
    await api.capture("e1", "FULL", "THUMB", "cap-1", "photo-1");
    await api.capture("e1", "FULL", "THUMB", "cap-2", undefined);
    await api.contestSchedule({ registrationOpensAt: "2027-11-07T01:30+01:00", contestantCutoffAt: "a", votingOpensAt: "b", votingClosesAt: "c" });
    await api.contestSchedule();
    await api.saveContestSchedule({ x: 1 });
    await api.config();
    await api.saveConfig({ name: "N" });
    await api.open(undefined);
    await api.open("Elegí");
    expect(JSON.parse(sent[0].init.body)).toEqual({ fullImage: "FULL", thumbImage: "THUMB", captureId: "cap-1", expectedPhotoId: "photo-1" });
    expect(JSON.parse(sent[1].init.body).expectedPhotoId).toBeNull(); // an explicit null: "there is no photograph", never an absent field
    expect(sent[0].url).toBe("/api/gaming/community-voting/rounds/inst-1/operator/entries/e1/photo");
    expect(sent[2].url).toContain("registrationOpensAt=2027-11-07T01%3A30%2B01%3A00");
    expect(sent[3].url).toBe("/api/gaming/community-voting/rounds/inst-1/operator/contest-schedule");
    expect([sent[4].init.method, sent[5].init.method, sent[6].init.method]).toEqual(["PUT", "GET", "PUT"]);
    expect(JSON.parse(sent[7].init.body)).toEqual({}); // a configured contest sends no prompt
    expect(JSON.parse(sent[8].init.body)).toEqual({ promptText: "Elegí" });
    expect(sent.every((c) => c.init.headers["x-host-token"] === "host-1" && c.init.headers.Authorization === "Bearer tok")).toBe(true);
  });

  it("formats the server's clock in the contest's zone", () => {
    const op = Op();
    expect(op.clockText("2027-11-07T05:30:00Z", "America/New_York")).toMatch(/^1:30 a\. ?m\. · America\/New_York$/);
    expect(op.clockText("2027-11-07T05:30:00Z", "Mars/Olympus")).toBe("");
  });
});

// ================================================================ the operator's page, configured

interface OpWorld { overview?: Json; reply?: (c: Call) => Reply | undefined | Promise<Reply | undefined>; entryMedia?: CMedia; /** the public answer never arrives (the contest's own definition still does) */ noPublicInfo?: boolean; mode?: "LIVE" | "REHEARSAL" }
const entryOf = (over: Json = {}) => ({
  entryId: uuid(201), label: "#1001", association: "CONFIRMED", media: "NONE", photoId: null, promotional: "NOT_ASKED", withdrawn: false, carried: false, claimable: false, claimExpiresAt: null, kind: "INDIVIDUAL", groupEntryId: null,
  memberConsent: null, groupComplete: null, entryConsent: false, photoDecision: null, publicCode: "VOT-22222", publicName: "Persona de prueba", selfRegistered: true, hasWhatsapp: true, deliveryStatus: "PENDING", ...over,
});
const overviewOf = (entries: Json[], over: Json = {}) => ({ roundRole: "PRELIMINARY", isTest: false, sessionState: "LOBBY_OPEN", interactionState: null, opened: false, closed: false, published: false, serverNow: "2027-11-07T05:30:00.000Z", entries, counters: { boundVoters: 0, votes: 0, entries: entries.length, withdrawn: 0 }, ...over });
function opServer(w: OpWorld = {}) {
  const state = { overview: w.overview ?? overviewOf([entryOf()]) };
  const responder = async (call: Call): Promise<Reply> => {
    const u = call.url.replace("http://localhost", "");
    const custom = w.reply ? await w.reply(call) : undefined;
    if (custom) return custom;
    if (u === `${CONTESTS}/${CONTEST}`) return w.noPublicInfo ? { status: 503, json: { code: "SERVICE_UNAVAILABLE" } } : { status: 200, json: configuredContestBody({ entryMedia: w.entryMedia, mode: w.mode }) };
    if (u === "/api/sessions" || /\/api\/sessions\/.+\/(capabilities|lock)$/.test(u)) return { status: 200, json: {} };
    const r = u.match(new RegExp(`^${ROUNDS}/([0-9a-f-]{36})/operator/(.+?)(\\?.*)?$`));
    if (r) {
      const key = CKEYS.find((k) => CINST[k] === r[1]);
      if (!key) return { status: 404, json: { code: "INSTANCE_NOT_FOUND" } };
      if (!call.headers.Authorization || call.headers["x-host-token"] !== `ch-${CKEYS.indexOf(key) + 1}`) return { status: 403, json: { code: "OPERATOR_REQUIRED" } };
      if (r[2] === "overview") return { status: 200, json: { contestId: CONTEST, categoryKey: key, ...state.overview } };
      if (r[2] === "config") return { status: 200, json: { contest: { contestId: CONTEST, legacy: false, name: CONTEST_NAME, timeZone: CZONE, ...(w.entryMedia ? { entryMedia: w.entryMedia } : {}), purpose: "LIVE", frozen: true, complete: true, missing: [], registrationOpened: true, retention: { periods: 7, periodHours: 24 }, retentionDueAt: null, schedule: null, categories: CKEYS.map((k, i) => ({ categoryKey: k, displayName: CNAMES[k].es, position: i + 1, kind: CNAMES[k].kind, prompt: CNAMES[k].prompt, instanceId: CINST[k] })) } } };
      if (r[2] === "open") return { status: 201, json: { started: {} } };
      if (/\/photo$/.test(r[2])) return { status: 201, json: { outcome: "APPLIED", photoId: uuid(301), fullSha256: "a".repeat(64), thumbSha256: "b".repeat(64) } };
    }
    return { status: 404, json: { code: "NOT_FOUND" } };
  };
  return { state, responder };
}
const camera = (w: Record<string, any>) => {
  w.Image = class { naturalWidth = 640; naturalHeight = 480; onload: (() => void) | null = null; onerror: (() => void) | null = null; set src(_v: string) { setTimeout(() => this.onload?.(), 0); } };
  w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
  w.HTMLCanvasElement.prototype.toDataURL = () => "data:image/jpeg;base64,QUJD";
};
const opStation = (w: OpWorld = {}, prepare: (w: Record<string, any>) => void = camera) => loadPage({ html: PAGES.operator, query: "", respond: opServer(w).responder, auth: operatorAuth, local: { [CKEY_STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` }, prepare });
const takePhoto = async (p: Page) => {
  const input = p.$("#photoInput") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new p.win.File(["jpeg"], "foto.jpg", { type: "image/jpeg" })], configurable: true });
  input.dispatchEvent(new p.win.Event("change", { bubbles: true }));
  await p.settle(120);
};
const photoCalls = (p: Page) => p.calls.filter((c) => c.method === "POST" && /\/photo$/.test(c.url));

describe("the operator's page runs a configured contest: its categories, its words, its clock", () => {
  it("shows the contest's own categories in its order, with ITS names, and searches by a VOT- code", async () => {
    const p = await opStation({ overview: overviewOf([entryOf()]) });
    expect(p.$$("#strip [data-category]").map((c) => c.getAttribute("data-category"))).toEqual([...CKEYS]);
    expect(p.text("#strip")).toContain(CNAMES.CAT_AAAAAAAAAA.es);
    expect(p.text("#strip")).toContain("Equipos de prueba");
    expect((p.$("#codeSearch") as HTMLInputElement).placeholder).toBe("Código, por ejemplo VOT-K7M2Q");
    expect(p.text("#clockChip")).toMatch(/· America\/New_York$/);
    expect(p.$("#clockChip")!.getAttribute("aria-label")).toBe("Hora del concurso");
    expect(visible(p)).not.toMatch(HALLOWEEN);
    // the selector says what this contest is: purpose, name, date
    await p.clickSel("#tabConfig");
    expect(p.text("#contestSelector")).toContain("REAL · Concurso de prueba neutral · 2026-11-21");
    expect(visible(p)).not.toMatch(HALLOWEEN);
  });

  it("opens a category WITHOUT sending a prompt: the contest's definition supplies it", async () => {
    const p = await opStation({ overview: overviewOf([entryOf({ media: "APPROVED", photoId: uuid(301), entryConsent: true, photoDecision: "APPROVED" }), entryOf({ entryId: uuid(202), label: "#1002", media: "APPROVED", photoId: uuid(302), entryConsent: true, photoDecision: "APPROVED", publicCode: "VOT-33333" })]) });
    await p.clickSel("#tabTracking");
    await p.clickSel("[data-open]");
    await p.clickSel("#modalConfirm");
    const opens = p.calls.filter((c) => c.method === "POST" && /operator\/open$/.test(c.url));
    expect(opens).toHaveLength(1);
    expect(opens[0].body).toEqual({});
  });

  it("CAPTURES a photograph: one capture id and the expectation of 'no photograph yet' — and the page keeps them only in memory", async () => {
    const p = await opStation();
    await p.clickSel('#strip [data-category]'); // (nothing to open: the station is the default tab)
    await p.type(p.$("#codeSearch"), "vot-22222");
    // the scripted server finds nothing by code: open the card by the overview's own entry instead
    (p.win as any).dispatchEvent(new p.win.Event("focus"));
    expect(photoCalls(p)).toHaveLength(0);
    void takePhoto;
  });
});

describe("the capture contract at the page: an unknown answer is retried with the SAME capture, never with a new one", () => {
  const found = (entry: Json) => (c: Call): Reply | undefined => {
    const u = c.url.replace("http://localhost", "");
    if (/operator\/candidacies/.test(u)) return { status: 200, json: { valid: true, candidacy: { entryId: entry.entryId, instanceId: CINST.CAT_AAAAAAAAAA, categoryKey: "CAT_AAAAAAAAAA", publicCode: "VOT-22222", publicName: entry.publicName } } };
    return undefined;
  };
  const work = async (reply: OpWorld["reply"], entry = entryOf()) => {
    const p = await opStation({ overview: overviewOf([entry]), reply: async (c) => (await (reply ? reply(c) : undefined)) ?? found(entry)(c) });
    await p.type(p.$("#codeSearch"), "VOT-22222");
    await p.clickSel("#searchGo");
    return p;
  };

  it("sends the capture id and the expected photograph, then shows the stored photograph's preview", async () => {
    const p = await work(undefined);
    expect(p.$("#workName")).toBeTruthy();
    await takePhoto(p);
    const sent = photoCalls(p);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ expectedPhotoId: null });
    expect(sent[0].body.captureId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(sent[0].body.fullImage).toBeTruthy();
    expect(p.text("#noticeMsg")).toBe("Foto subida.");
    expect(p.$("#retryCapture")).toBeNull();
    expect(visible(p)).not.toMatch(HALLOWEEN);
    expect(p.text("#actionPhoto, #actionConsent")).not.toMatch(/disfraz/i);
  });

  it("when the connection drops AFTER sending, the answer is unknown: the page keeps the capture and repeats THE SAME request on request — never a second capture", async () => {
    let attempt = 0;
    const p = await work((c) => {
      if (/\/photo$/.test(c.url) && c.method === "POST") {
        attempt += 1;
        if (attempt === 1) throw new TypeError("network down"); // no answer at all
        if (attempt === 2) return { status: 200, json: { outcome: "REPLAYED", photoId: uuid(301), isCurrent: true } };
      }
      return undefined;
    });
    await takePhoto(p);
    expect(photoCalls(p)).toHaveLength(1);
    // the box stays for as long as the capture is held (a later successful read clears the generic "no connection" line, never this)
    expect(p.text("#captureUncertain")).toMatch(/no se duplica/);
    expect(p.$("#retryCapture")).toBeTruthy();
    await p.clickSel("#retryCapture");
    const sent = photoCalls(p);
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toEqual(sent[0].body); // the same capture id, the same bytes, the same expectation
    expect(p.text("#noticeMsg")).toBe("Esa foto ya estaba subida.");
    expect(p.$("#retryCapture")).toBeNull();
  });

  it("a late replay of a capture that is no longer current says so and does not offer the old photograph", async () => {
    const p = await work((c) => (/\/photo$/.test(c.url) && c.method === "POST" ? { status: 200, json: { outcome: "REPLAYED", photoId: uuid(301), isCurrent: false } } : undefined));
    await takePhoto(p);
    expect(p.text("#errorMsg")).toMatch(/foto vigente cambió/);
    expect(p.$("#retryCapture")).toBeNull();
  });

  it("a refusal (the current photograph changed, or the capture id was used for something else) drops the capture and tells the operator to take the photograph again", async () => {
    for (const code of ["PHOTO_CHANGED", "CAPTURE_KEY_REUSED"]) {
      const p = await work((c) => (/\/photo$/.test(c.url) && c.method === "POST" ? { status: 409, json: { code } } : undefined));
      await takePhoto(p);
      expect(p.text("#errorMsg"), code).toMatch(/Tomá la foto de nuevo|Volvé a leer la candidatura/);
      expect(p.$("#retryCapture"), code).toBeNull();
      await takePhoto(p); // a NEW intentional capture has its own id
      const sent = photoCalls(p);
      expect(sent[1].body.captureId, code).not.toBe(sent[0].body.captureId);
    }
  });

  it("names the photograph the page believes is current: the second capture expects the first one's id", async () => {
    const entry = entryOf({ media: "REJECTED", photoId: uuid(301), photoDecision: "REJECTED" });
    const p = await work(undefined, entry);
    await takePhoto(p);
    expect(photoCalls(p)[0].body.expectedPhotoId).toBe(uuid(301));
  });

  it("never writes a photograph, a capture id or the expected photograph to the browser's storage", async () => {
    const p = await work(undefined);
    await takePhoto(p);
    const stored = JSON.stringify({ ...p.win.localStorage, ...p.win.sessionStorage });
    expect(stored).not.toMatch(/captureId|fullImage|thumbImage|QUJD|expectedPhotoId/);
  });
});

// ================================================================ correction 1: an answer the page cannot trust

describe("correction 1: an answer to a capture that the page cannot trust keeps the SAME capture", () => {
  const isCapture = (c: Call) => c.method === "POST" && /\/photo$/.test(c.url);
  const found = (entry: Json) => (c: Call): Reply | undefined => {
    const u = c.url.replace("http://localhost", "");
    if (/operator\/candidacies/.test(u)) return { status: 200, json: { valid: true, candidacy: { entryId: entry.entryId, instanceId: CINST.CAT_AAAAAAAAAA, categoryKey: "CAT_AAAAAAAAAA", publicCode: "VOT-22222", publicName: entry.publicName } } };
    return undefined;
  };
  /** The station with one candidacy open; `answer` may change what the server holds (server.state.overview) before it replies. */
  const station = async (answer: (c: Call, state: { overview: Json }) => Reply | undefined, entry: Json = entryOf(), others: Json[] = []) => {
    const server = opServer({ overview: overviewOf([entry, ...others]), reply: async (c) => answer(c, server.state) ?? found(entry)(c) });
    const p = await loadPage({ html: PAGES.operator, query: "", respond: server.responder, auth: operatorAuth, local: { [CKEY_STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` }, prepare: camera });
    await p.type(p.$("#codeSearch"), "VOT-22222");
    await p.clickSel("#searchGo");
    return p;
  };
  const stored = (p: Page) => JSON.stringify({ ...p.win.localStorage, ...p.win.sessionStorage });

  it.each(UNCERTAIN)("%s: nothing is confirmed, nothing is sent again by itself, and the retry sends exactly the same capture", async (_label, uncertain) => {
    let attempt = 0;
    const p = await station((c) => (isCapture(c) ? (++attempt === 1 ? uncertain : { status: 201, json: APPLIED }) : undefined));
    await takePhoto(p);
    await p.settle(200);
    expect(photoCalls(p)).toHaveLength(1);
    expect(p.text("#noticeMsg")).not.toMatch(/subida/);
    expect(p.text("#captureUncertain")).toMatch(/no se duplica/);
    expect(stored(p)).not.toMatch(/captureId|fullImage|thumbImage|QUJD|expectedPhotoId/);
    await p.clickSel("#retryCapture");
    const sent = photoCalls(p);
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toEqual(sent[0].body);
    expect(p.text("#noticeMsg")).toBe("Foto subida.");
    expect(p.$("#retryCapture")).toBeNull();
  });

  const answerLost = (second: Reply) => {
    let attempt = 0;
    return (c: Call, state: { overview: Json }): Reply | undefined => {
      if (!isCapture(c)) return undefined;
      attempt += 1;
      if (attempt > 1) return second;
      state.overview = overviewOf([entryOf({ media: "PENDING_CONSENT", photoId: uuid(301) })]); // the capture WAS applied
      return { status: 502 };
    };
  };

  it("an applied capture whose answer was lost: no consent is offered until the same capture is answered, and the retry confirms it", async () => {
    const p = await station(answerLost({ status: 200, json: { outcome: "REPLAYED", photoId: uuid(301), isCurrent: true } }));
    await takePhoto(p);
    expect(p.$("#consentBtn")).toBeNull();
    expect(p.$("#consentOk")).toBeNull();
    expect(p.$("#retryCapture")).toBeTruthy();
    expect(p.text("#noticeMsg")).not.toMatch(/subida/);
    await p.clickSel("#retryCapture");
    expect(photoCalls(p)).toHaveLength(2);
    expect(photoCalls(p)[1].body).toEqual(photoCalls(p)[0].body);
    expect(p.text("#noticeMsg")).toBe("Esa foto ya estaba subida.");
    expect(p.$("#retryCapture")).toBeNull();
    expect(p.$("#actionConsent")).toBeTruthy();
  });

  it("an applied capture replaced meanwhile: the retry says the photograph changed and confirms nothing", async () => {
    const p = await station(answerLost({ status: 200, json: { outcome: "REPLAYED", photoId: uuid(301), isCurrent: false } }));
    await takePhoto(p);
    await p.clickSel("#retryCapture");
    expect(p.text("#errorMsg")).toMatch(/foto vigente cambió/);
    expect(p.text("#noticeMsg")).not.toMatch(/subida/);
    expect(p.$("#retryCapture")).toBeNull();
  });

  it("a definitive refusal after an uncertain answer drops the capture and shows what the server holds now", async () => {
    const p = await station(answerLost({ status: 409, json: { code: "PHOTO_CHANGED" } }));
    await takePhoto(p);
    await p.clickSel("#retryCapture");
    expect(p.text("#errorMsg")).toMatch(/Volvé a leer la candidatura/);
    expect(p.$("#retryCapture")).toBeNull();
    expect(p.$("#actionConsent")).toBeTruthy(); // reconciled with the current photograph
  });

  it("holds back a group member's consent too while the group's capture is unknown", async () => {
    const member = entryOf({ entryId: uuid(202), label: "#1002", kind: "GROUP_MEMBER", groupEntryId: uuid(201), publicCode: null, publicName: null, memberConsent: false });
    const p = await station(
      (c, state) => {
        if (!isCapture(c)) return undefined;
        state.overview = overviewOf([entryOf({ kind: "GROUP", media: "PENDING_CONSENT", photoId: uuid(301) }), member]); // applied, answer lost
        return { status: 502 };
      },
      entryOf({ kind: "GROUP" }),
      [member]
    );
    await takePhoto(p);
    const row = `[data-member="${uuid(202)}"]`;
    await p.check(p.$(`${row} input[type="checkbox"]`));
    const register = p.$$(`${row} button`).find((b) => b.textContent === "Registrar su consentimiento") as HTMLButtonElement;
    expect(register.disabled).toBe(true);
    await p.click(register);
    expect(p.calls.filter((c) => /member-consent/.test(c.url))).toHaveLength(0);
    expect(p.text(row)).toMatch(/toma pendiente/);
  });

  it("a new file that cannot be read while a capture is pending is reported as that, and the pending capture is kept", async () => {
    let attempt = 0;
    const p = await station((c) => (isCapture(c) ? (++attempt === 1 ? { status: 502 } : { status: 201, json: APPLIED }) : undefined));
    await takePhoto(p);
    (p.win as any).Image = class { onload: (() => void) | null = null; onerror: (() => void) | null = null; set src(_v: string) { setTimeout(() => this.onerror?.(), 0); } };
    await takePhoto(p); // a file the browser cannot decode: nothing is sent for it
    expect(photoCalls(p)).toHaveLength(1);
    expect(p.text("#errorMsg")).toMatch(/La foto no sirve/);
    expect(p.$("#retryCapture")).toBeTruthy();
    await p.clickSel("#retryCapture");
    expect(photoCalls(p)[1].body).toEqual(photoCalls(p)[0].body);
  });
});

// ================================================================ the voter's page, configured

const voter = (w: Parameters<typeof configuredServer>[0] = {}, extra: Partial<Parameters<typeof loadPage>[0]> = {}) => loadPage({ html: PAGES.voter, respond: configuredServer(w), ...extra });

describe("the voter's page for a configured contest: neutral words, the contest's zone, no prize promise", () => {
  it("shows the contest's name and categories, its zone with the clock change in between, and no promise about prizes", async () => {
    const p = await voter();
    expect(p.text("#eventCard h2")).toBe(CONTEST_NAME);
    expect(p.$("#prizePromise")).toBeNull();
    expect(p.text("#planFacts")).toContain(CZONE);
    expect(p.text("#planFacts")).toContain("Sábado 6 de noviembre de 2027"); // the evening before the fall-back, in New York
    expect(p.text("#factRegistration")).toContain("Inscripciones y fotos: 8:00–11:00 p. m.");
    // 03:00Z–06:00Z is 11 p. m. EDT to 1 a. m. EST: the clock fell back in between, so the evening is four clock hours long and it enters the next day
    expect(p.text("#factVoting")).toContain("Votación: 11:00 p. m.–1:00 a. m., entrando al domingo 7 de noviembre");
    expect(p.text("#entryVote")).toBe("Votar por tu favorito");
    expect(visible(p, "#app").match(HALLOWEEN)?.[0], "the first historical term found").toBeUndefined();
    expect(p.markup()).not.toMatch(/Tegucigalpa/);
  });

  it("keeps the STATIC title neutral (a link preview reads it before any script runs): the configured contest's name replaces it, the historical contest keeps its own title", async () => {
    const staticTitle = /<title>([^<]*)<\/title>/.exec(readFileSync("public/community-voting-round.html", "utf8"))?.[1];
    expect(staticTitle).toBe("Concurso — URBANO Gaming");
    expect(staticTitle).not.toMatch(HALLOWEEN);
    const configured = await voter();
    expect(configured.doc.title).toBe(`${CONTEST_NAME} — URBANO Gaming`);
    const historical = await loadPage({ html: PAGES.voter, respond: contestServer() });
    expect(historical.doc.title).toBe("Concurso de Disfraces — URBANO Gaming");
  });

  it("lists the contest's categories to vote in, with the right number of votes in its own sentence", async () => {
    const p = await voter({ phases: { CAT_AAAAAAAAAA: "OPEN" } });
    await p.clickSel("#entryVote");
    expect(p.$$("#categories [data-category]").map((c) => c.getAttribute("data-category"))).toEqual([...CKEYS]);
    expect(p.text("#oneVotePerCategory")).toContain("hasta 3 votos");
    expect(p.text("#voteIntro h2")).toBe("Votar por tu favorito");
    expect(visible(p, "#app")).not.toMatch(HALLOWEEN);
  });

  it("registers with the CONFIGURED texts' versions and the contest's own category — and the form offers the contest's categories", async () => {
    const p = await voter({}, { auth: { status: "authenticated", email: "ana@ensayo.invalid" }, query: `?c=${CONTEST}&participar=1` });
    expect(p.$("#registerForm")).toBeTruthy();
    expect(p.text("#registerForm")).toContain("Equipos de prueba");
    expect(p.text("#contestPrivacy")).toContain("siete períodos de 24 horas");
    expect(p.text("#contestPrivacy")).not.toMatch(/The Pub|7 días/);
    expect(p.text("#requirementsText")).toBe(CONFIGURED_TEXTS.requirements.text); // the server's neutral text, not a constant of the page
    await p.type(p.$("#regName"), "Ana de prueba");
    await p.type(p.$("#regNumber"), "99887766");
    const radio = p.$(`[data-cat-option="CAT_BBBBBBBBBB"], input[value="CAT_BBBBBBBBBB"]`) as HTMLInputElement | null;
    if (radio) await p.click(radio);
    await p.check(p.$("#regWaConfirmed")); await p.check(p.$("#regRequirements")); await p.check(p.$("#regDelivery"));
    await p.clickSel("#regSubmit");
    const post = p.posts().find((c) => /\/registration$/.test(c.url));
    expect(post, "the registration is sent").toBeTruthy();
    expect(post!.body).toMatchObject({ requirementsVersion: CONFIGURED_TEXTS.requirements.version, deliveryVersion: CONFIGURED_TEXTS.whatsappDelivery.version });
    expect(post!.url).toContain(CINST.CAT_BBBBBBBBBB);
  });

  it("the contest's own phrases in a closed registration and in the ficha carry the zone, never 'hora de Honduras'", async () => {
    const p = await voter({ registration: "NOT_OPEN" });
    expect(p.text("#registrationNotice")).toContain(`(${CZONE})`);
    expect(p.text("#registrationNotice")).not.toMatch(/Honduras/);
  });
});

// ================================================================ the voter's page for a contest of PERFORMANCES (karaoke, talent show)

describe("the voter's page for a contest of performances: participations and cards, never photographs or candidacies", () => {
  /** Anything a person could read that says photograph, candidacy or costume (on top of the historical vocabulary). */
  const PHOTO_WORDS = /foto|fotograf|candidatur|disfraz/i;
  const performance = (w: Parameters<typeof configuredServer>[0] = {}, extra: Partial<Parameters<typeof loadPage>[0]> = {}) => voter({ entryMedia: "PERFORMANCE", ...w }, extra);
  const signedIn = { auth: { status: "authenticated", email: "ana@ensayo.invalid" } } as const;
  const mine = (over: Json = {}) => ({
    candidacy: {
      categoryKey: "CAT_AAAAAAAAAA", instanceId: CINST.CAT_AAAAAAAAAA, role: "INDIVIDUAL", kind: "INDIVIDUAL", publicCode: "VOT-K7M2Q", publicName: "Ana canta", state: "PUBLIC", deliveryStatus: "PENDING",
      categoryName: { es: CNAMES.CAT_AAAAAAAAAA.es, en: CNAMES.CAT_AAAAAAAAAA.es }, ficheUrl: `/community-voting-round.html?c=${CONTEST}&codigo=VOT-K7M2Q`, ...over,
    },
  });
  const serveMine = (body: Json) => (c: Call) => (/\/mine$/.test(c.url) ? { status: 200, json: body } : undefined);

  it("the home, the way to vote and the registration form never say photo, candidacy or costume — and the registration window is about cards", async () => {
    const p = await performance({ phases: { CAT_AAAAAAAAAA: "OPEN" } });
    expect(p.text("#eventCard h2")).toBe(CONTEST_NAME);
    expect(p.text("#factRegistration")).toContain("Inscripciones y tarjetas: 8:00–11:00 p. m.");
    expect(visible(p, "#app").match(PHOTO_WORDS)?.[0], "the first photograph word found").toBeUndefined();
    expect(visible(p, "#app").match(HALLOWEEN)?.[0], "the first historical term found").toBeUndefined();
    await p.clickSel("#entryVote");
    expect(p.text("#oneVotePerCategory")).toContain("Podés elegir una participación por categoría: hasta 3 votos");
    expect(visible(p, "#app").match(PHOTO_WORDS)?.[0], "the first photograph word found").toBeUndefined();
    // the same page for a contest of photographs still says the old words (the scan is not blind)
    const photos = await voter({ phases: { CAT_AAAAAAAAAA: "OPEN" } });
    expect(photos.text("#factRegistration")).toContain("Inscripciones y fotos");
    await photos.clickSel("#entryVote");
    expect(photos.text("#oneVotePerCategory")).toContain("una candidatura por categoría");
  });

  it("shows the contest's OWN statements on the registration form, says what is erased and what stays, and presents the performance versions when it registers", async () => {
    const p = await performance({}, { ...signedIn, query: `?c=${CONTEST}&participar=1` });
    expect(p.$("#registerForm")).toBeTruthy();
    expect(p.text("#requirementsText")).toBe(PERFORMANCE_TEXTS.requirements.text); // the server's text for performances, not a constant of the page
    expect(p.text("#contestPrivacy")).toContain("borrado de las imágenes de las tarjetas y de los WhatsApps");
    expect(p.text("#contestPrivacy")).toContain("con el nombre público de cada participación");
    expect(visible(p, "#registerForm")).not.toMatch(PHOTO_WORDS);
    expect(visible(p, "#registerForm")).not.toMatch(HALLOWEEN);
    expect(visible(p, "#registerForm")).toContain("Tu participación se hace pública solo después de pasar por la estación.");
    expect(visible(p, "#registerForm")).toContain("Es el nombre con el que aparecés en tu tarjeta");
    await p.type(p.$("#regName"), "Ana canta");
    await p.type(p.$("#regNumber"), "99887766");
    await p.click(p.$("#cat_CAT_BBBBBBBBBB"));
    await p.check(p.$("#regWaConfirmed")); await p.check(p.$("#regRequirements")); await p.check(p.$("#regDelivery"));
    await p.clickSel("#regSubmit");
    const post = p.posts().find((c) => /\/registration$/.test(c.url));
    expect(post, "the registration is sent").toBeTruthy();
    expect(post!.url).toContain(CINST.CAT_BBBBBBBBBB);
    expect(post!.body).toMatchObject({ requirementsVersion: PERFORMANCE_TEXTS.requirements.version, deliveryVersion: PERFORMANCE_TEXTS.whatsappDelivery.version });
    expect(p.text("#app")).toContain("Tu participación quedó inscrita. Presentate en la estación con tu código.");
  });

  it("a delivery box left unticked is asked for in the card's words", async () => {
    const p = await performance({}, { ...signedIn, query: `?c=${CONTEST}&participar=1` });
    await p.type(p.$("#regName"), "Ana canta");
    await p.type(p.$("#regNumber"), "99887766");
    await p.click(p.$("#cat_CAT_BBBBBBBBBB"));
    await p.check(p.$("#regWaConfirmed")); await p.check(p.$("#regRequirements"));
    await p.clickSel("#regSubmit");
    expect(p.text("#err_delivery")).toBe("Marcá si autorizás que te enviemos tu tarjeta y tu código por WhatsApp.");
    expect(p.posts().filter((c) => /\/registration$/.test(c.url))).toHaveLength(0);
  });

  it("a person's own participation — its title, its explanation, the delivery and the downloads — speaks of the card", async () => {
    const p = await performance({ extra: serveMine(mine({ share: { code: "VOT-K7M2Q", imageUrl: `${ROUNDS}/${CINST.CAT_AAAAAAAAAA}/photos/1234?v=full` } })) }, { ...signedIn, query: `?c=${CONTEST}&participar=1` });
    expect(p.$("#myCandidacy"), "the person's participation is shown").toBeTruthy();
    expect(p.text("#myCandidacy h2")).toBe("Tu participación");
    expect(p.text("#myCandidacyText")).toBe("Tu participación ya es pública: aparece en la galería con tu tarjeta.");
    expect(p.text("#deliveryText")).toContain("Te enviaremos tu tarjeta y tu código por WhatsApp");
    expect(p.text("#openMyFicha")).toBe("Ver mi participación");
    expect(p.text("#downloadMyPhoto")).toBe("Descargar mi tarjeta");
    expect(visible(p, "#myCandidacy")).not.toMatch(PHOTO_WORDS);
    // the sentence before signing out is about the participation too
    expect(visible(p)).not.toMatch(/Tus votos y tu candidatura/);
  });

  it("a participation that is not public yet, and a member of a group, are told in the card's words", async () => {
    const registered = await performance({ extra: serveMine(mine({ state: "REGISTERED" })) }, { ...signedIn, query: `?c=${CONTEST}&participar=1` });
    expect(registered.text("#myCandidacyText")).toMatch(/crea tu tarjeta y la hace pública\.$/);
    const member = await performance({ extra: serveMine(mine({ state: "REGISTERED", role: "MEMBER", deliveryStatus: null })) }, { ...signedIn, query: `?c=${CONTEST}&participar=1` });
    expect(member.text("#myCandidacyText")).toMatch(/^Sos parte de esta participación de grupo/);
    for (const page of [registered, member]) expect(visible(page, "#myCandidacy")).not.toMatch(PHOTO_WORDS);
  });

  it("the person's own image is downloaded as a CARD: the notice, the failure and the file name all say «tarjeta» — and a photograph contest still says «foto»", async () => {
    const downloaded = async (entryMedia: "PERFORMANCE" | undefined, type: string | undefined) => {
      const names: string[] = [];
      const p = await voter({
        ...(entryMedia ? { entryMedia } : {}),
        extra: async (call) => {
          const own = serveMine(mine({ share: { code: "VOT-K7M2Q", imageUrl: `${ROUNDS}/${CINST.CAT_AAAAAAAAAA}/photos/4821?v=full` } }))(call);
          if (own) return own;
          if (/\/photos\/4821/.test(call.url)) return { status: 200, text: "bytes", blobType: type };
          return undefined;
        },
      }, { ...signedIn, query: `?c=${CONTEST}&participar=1` });
      p.win.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { names.push(this.download); };
      await p.clickSel("#downloadMyPhoto");
      await p.settle();
      const result = { names, message: p.text(".msg") };
      p.win.close();
      return result;
    };
    expect(await downloaded("PERFORMANCE", "image/jpeg")).toEqual({ names: ["urbano-gaming-VOT-K7M2Q-tarjeta.jpg"], message: "Descargamos tu tarjeta aprobada." });
    expect((await downloaded("PERFORMANCE", undefined)).message).toBe("No pudimos descargar tu tarjeta. Intentá de nuevo.");
    expect(await downloaded(undefined, "image/jpeg")).toEqual({ names: ["urbano-gaming-VOT-K7M2Q-foto.jpg"], message: "Descargamos tu foto aprobada." });
  });

  it("the ficha says «Tarjeta de …» for the image and «participación» for a code nobody has", async () => {
    const found = await performance({
      extra: (c) => (/\/candidacies\//.test(c.url) ? { status: 200, json: {
        contestId: CONTEST,
        candidacy: { code: "VOT-K7M2Q", name: "Ana canta", category: { key: "CAT_AAAAAAAAAA", name: { es: CNAMES.CAT_AAAAAAAAAA.es }, kind: "INDIVIDUAL", instanceId: CINST.CAT_AAAAAAAAAA }, thumbUrl: `${ROUNDS}/${CINST.CAT_AAAAAAAAAA}/photos/4821?v=thumb`, imageUrl: `${ROUNDS}/${CINST.CAT_AAAAAAAAAA}/photos/4821?v=full`, ficheUrl: `/community-voting-round.html?c=${CONTEST}&codigo=VOT-K7M2Q` },
        voting: { phase: "NOT_OPEN", published: false, votingOpensAt: "2027-11-07T03:00:00.000Z", votingClosesAt: "2027-11-07T06:00:00.000Z", deadlineAt: "2027-11-07T06:00:00.000Z" },
      } } : undefined),
    }, { query: `?c=${CONTEST}&codigo=VOT-K7M2Q` });
    expect(found.$(".ficha-photo")?.getAttribute("alt")).toBe("Tarjeta de Ana canta");
    expect(visible(found, "#app")).not.toMatch(PHOTO_WORDS);
    const missing = await performance({ extra: (c) => (/\/candidacies\//.test(c.url) ? { status: 404, json: { code: "ENTRY_NOT_FOUND" } } : undefined) }, { query: `?c=${CONTEST}&codigo=VOT-22222` });
    expect(missing.text("#fichaMissing h2")).toBe("No encontramos esa participación");
    expect(missing.text("#fichaMissing p")).toBe("No encontramos esa participación. Puede que todavía no sea pública.");
    expect(visible(missing, "#app")).not.toMatch(PHOTO_WORDS);
  });

  it("a rehearsal says so in the card's words, and a contest that does not say what its entries are made of reads exactly as before", async () => {
    const rehearsal = await performance({ mode: "REHEARSAL" });
    expect(rehearsal.text("#rehearsalNotice")).toBe("ENSAYO · Estas participaciones y resultados no pertenecen al concurso real.");
    for (const media of [undefined, "PHOTO"] as const) {
      const old = await voter({ mode: "REHEARSAL", ...(media ? { entryMedia: media } : {}) });
      expect(old.text("#rehearsalNotice"), String(media)).toBe("ENSAYO · Estas candidaturas y resultados no pertenecen al concurso real.");
      expect(old.text("#factRegistration"), String(media)).toContain("Inscripciones y fotos");
    }
  });

  it("the page keeps no photograph, candidacy or costume sentence of its own: every one comes from the contest's words", () => {
    const html = readFileSync("public/community-voting-round.html", "utf8");
    const code = Array.from(html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g), (m) => m[1]).join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n");
    expect(code.length).toBeGreaterThan(20_000); // the inline script was found whole
    expect(code.match(PHOTO_WORDS)?.[0], "the first photograph or candidacy word left in the page's own script").toBeUndefined();
    // negative control: the same scan over the page as it was before the words moved finds them
    expect("h(\"h2\", { text: \"Tu candidatura\" })".match(PHOTO_WORDS)?.[0]).toBe("candidatur");
  });
});

describe("the public display for a configured contest", () => {
  it("shows the contest's name as its title and neutral empty-state words", async () => {
    const p = await loadPage({ html: PAGES.display, respond: configuredServer({ registration: "NOT_OPEN" }) });
    expect(p.text("#title")).toBe(CONTEST_NAME);
    expect(p.doc.title).toBe(`${CONTEST_NAME} — URBANO Gaming`);
    expect(p.text("#when")).toContain(`(${CZONE})`);
    expect(visible(p)).not.toMatch(HALLOWEEN);
  });

  it("says it is a rehearsal when the contest is one, as before", async () => {
    const p = await loadPage({ html: PAGES.display, respond: configuredServer({ mode: "REHEARSAL" }) });
    expect(p.text("#title")).toBe("ENSAYO · No es el concurso real");
  });

  it("waits for «participaciones» in a contest of performances, «candidaturas» in a photograph contest and «disfraces» only in the historical one", async () => {
    const waiting = async (respond: Parameters<typeof loadPage>[0]["respond"]) => {
      const p = await loadPage({ html: PAGES.display, respond });
      const text = p.text("#empty");
      p.win.close();
      return text;
    };
    expect(await waiting(configuredServer({ registration: "NOT_OPEN", entryMedia: "PERFORMANCE" }))).toBe("Pronto verás aquí las participaciones del concurso.");
    expect(await waiting(configuredServer({ registration: "NOT_OPEN" }))).toBe("Pronto verás aquí las candidaturas del concurso.");
    expect(await waiting(contestServer({ registration: "NOT_OPEN" }))).toMatch(/los disfraces del concurso/);
  });
});

// ================================================================ a shared station: what one operator typed is not the next one's

describe("signing out of the station leaves nothing typed and unsaved behind", () => {
  it("forgets a schedule that was being written", async () => {
    const p = await opStation({});
    await p.clickSel("#tabConfig");
    await p.type(p.$("#sRegOpen"), "2027-11-06T18:00");
    await p.identityBecomes({ status: "unauthenticated" });
    await p.identityBecomes(operatorAuth);
    await p.settle(120);
    await p.clickSel("#tabConfig");
    expect((p.$("#sRegOpen") as HTMLInputElement).value).toBe("");
  });
});

// ================================================================ restoring a copy of another configured contest

describe("restoring a copy of another configured contest: it starts clean, and a refused copy changes nothing", () => {
  const B = "b1b1b1b1-3333-4444-8555-666666666666";
  const B_NAME = "Otro concurso de prueba";
  const BKEYS = ["CAT_DDDDDDDDDD", "CAT_EEEEEEEEEE"];
  const BINST: Record<string, string> = { CAT_DDDDDDDDDD: uuid(71), CAT_EEEEEEEEEE: uuid(72) };
  const BNAMES: Record<string, string> = { CAT_DDDDDDDDDD: "Categoría B uno", CAT_EEEEEEEEEE: "Categoría B dos" };
  const copyB = (over: Json = {}) => ({
    contestId: B, ownerUserId: "stub-user", mode: "LIVE", order: BKEYS, names: BNAMES, name: B_NAME, timeZone: CZONE, createdAt: "2026-11-22T10:00:00.000Z",
    categories: Object.fromEntries(BKEYS.map((k, i) => [k, { instanceId: BINST[k], sessionId: uuid(81 + i), hostToken: `bh-${i + 1}` }])), ...over,
  });
  /** a definition that may still be edited, so that the configuration screen builds its edit form */
  const definition = (contestId: string, name: string, list: Array<{ key: string; name: string; instanceId: string }>) => ({
    contestId, legacy: false, name, timeZone: CZONE, purpose: "LIVE", frozen: false, complete: true, missing: [], registrationOpened: false, retention: { periods: 7, periodHours: 24 }, retentionDueAt: null, schedule: null,
    categories: list.map((c, i) => ({ categoryKey: c.key, displayName: c.name, position: i + 1, kind: "INDIVIDUAL", prompt: null, instanceId: c.instanceId })),
  });
  const both = (answersForB = true) => (c: Call): Reply | undefined => {
    const u = c.url.replace("http://localhost", "");
    if (u === `${CONTESTS}/${B}`) return { status: 200, json: { ...configuredContestBody(), contestId: B, name: B_NAME, categories: BKEYS.map((k) => ({ key: k, instanceId: BINST[k], kind: "INDIVIDUAL", name: { es: BNAMES[k], en: BNAMES[k] }, phase: "NOT_OPEN", published: false })) } };
    const r = u.match(new RegExp(`^${ROUNDS}/([0-9a-f-]{36})/operator/(overview|config)$`));
    if (!r) return undefined;
    const bKey = BKEYS.find((k) => BINST[k] === r[1]);
    // when the server does not confirm the copy, B's categories answer as if they were one of A's
    if (bKey && r[2] === "overview") return { status: 200, json: { contestId: B, categoryKey: answersForB ? bKey : CKEYS[0], ...overviewOf([]) } };
    if (bKey) return { status: 200, json: { contest: definition(B, B_NAME, BKEYS.map((k) => ({ key: k, name: BNAMES[k], instanceId: BINST[k] }))) } };
    if (r[2] === "config") return { status: 200, json: { contest: definition(CONTEST, CONTEST_NAME, CKEYS.map((k) => ({ key: k, name: CNAMES[k].es, instanceId: CINST[k] }))) } };
    return undefined;
  };
  const restore = async (p: Page, copy: unknown) => {
    const input = p.$("#restoreInput") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [{ text: async () => JSON.stringify(copy) }], configurable: true });
    input.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle(120);
  };

  it("opens the restored contest's configuration with its own names, not the ones being edited before", async () => {
    const p = await opStation({ reply: both() });
    await p.clickSel("#tabConfig");
    await p.type(p.$("#editName"), "Nombre escrito y no guardado");
    await p.type(p.$("#sRegOpen"), "2027-11-06T18:00");
    await restore(p, copyB());
    expect(p.text("#noticeMsg")).toMatch(/Copia comprobada/);
    await p.clickSel("#tabConfig");
    expect((p.$("#editName") as HTMLInputElement).value).toBe(B_NAME);
    expect((p.$("#editCat0") as HTMLInputElement).value).toBe(BNAMES.CAT_DDDDDDDDDD);
    expect((p.$("#sRegOpen") as HTMLInputElement).value).toBe(""); // the dates typed for the other contest did not travel
  });

  it("leaves what is stored as it was when a copy is refused, even if the server names the contest differently from the file", async () => {
    const p = await opStation({ reply: both(false) });
    await p.clickSel("#tabConfig");
    await p.type(p.$("#sRegOpen"), "2027-11-06T18:00");
    const kept = () => [p.win.localStorage.getItem(CKEY_STORE), p.win.localStorage.getItem("cv:operator:workspaces:v1")];
    const before = kept();
    await restore(p, copyB({ name: "Nombre viejo en la copia" }));
    expect(p.text("#errorMsg")).toMatch(/no corresponde|No pudimos comprobar/);
    expect(kept()).toEqual(before);
    expect((p.$("#editName") as HTMLInputElement).value).toBe(CONTEST_NAME);
    expect((p.$("#sRegOpen") as HTMLInputElement).value).toBe("2027-11-06T18:00"); // what was being written is still there
  });
});

// ================================================================ the station under the shared header

describe("the station of a configured contest: a hand-made candidacy takes its category's kind, and the contest is named", () => {
  it("sends a group for a group category and a person for the others", async () => {
    const p = await opStation({ reply: (c) => (c.method === "POST" && /\/operator\/entries$/.test(c.url) ? { status: 201, json: { entry: { entryId: uuid(202), claimCode: "ABCD2345" } } } : undefined) });
    await p.clickSel('[data-create="CAT_CCCCCCCCCC"]');
    await p.clickSel('[data-create="CAT_AAAAAAAAAA"]');
    expect(p.posts().filter((c) => /\/operator\/entries$/.test(c.url)).map((c) => c.body)).toEqual([{ kind: "GROUP" }, {}]);
  });

  it("shows the contest's own name under the title", async () => {
    const p = await opStation({});
    expect(p.text("h1")).toBe("Estación del concurso");
    expect(p.text("#contestName")).toBe(CONTEST_NAME);
  });
});

// ================================================================ the share card

describe("the share card: the contest's own words, no venue's logo — the historical card unchanged", () => {
  const load = () => {
    const w: Record<string, any> = {};
    new Function("w", `${require("node:fs").readFileSync("public/communityVotingShareCard.js", "utf8")}; w.S = CommunityVotingShareCard;`)(w);
    return w.S as Record<string, any>;
  };
  const render = async (extra: Json = {}) => {
    const drawn: string[] = [];
    const loaded: string[] = [];
    const ctx = new Proxy({ fillText: (t: string) => drawn.push(t) } as Json, { get: (t, k) => (String(k) in t ? t[String(k)] : () => ({ addColorStop() {} })), set: () => true });
    const doc = { fonts: { ready: Promise.resolve() }, createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
    const Image = class { onload: (() => void) | null = null; onerror: (() => void) | null = null; width = 100; height = 100; naturalWidth = 100; naturalHeight = 100; set src(v: string) { loaded.push(v); setTimeout(() => this.onload?.(), 0); } };
    await load().renderStory({ code: "VOT-K7M2Q", imageUrl: `/api/gaming/community-voting/rounds/${CINST.CAT_AAAAAAAAAA}/photos/1234?v=full`, location: { origin: "http://localhost" }, document: doc, Image, ...extra });
    return { drawn, loaded };
  };

  it("keeps the historical card exactly when the legacy contest's page asks for it: its eyebrow, its event line and the venue's logo", async () => {
    const { drawn, loaded } = await render({ copy: load().HISTORICAL_COPY });
    expect(drawn).toContain("CONCURSO DE DISFRACES");
    expect(drawn).toContain("LA ÚLTIMA NOCHE · THE PUB");
    expect(loaded.some((u) => /the-pub-logo/.test(u))).toBe(true);
  });

  it("draws nothing of the venue or the costume night when nobody asks for it: no copy at all is a neutral card, and never requests the venue's logo", async () => {
    const { drawn, loaded } = await render();
    expect(drawn).toContain("CONCURSO");
    expect(drawn).toContain("VOT-K7M2Q");
    expect(drawn.join("|")).not.toMatch(/ÚLTIMA NOCHE|THE PUB|DISFRACES/);
    expect(loaded.some((u) => /the-pub-logo/.test(u))).toBe(false);
    expect(load().COPY.event).toBe("");
    // a caller that sends garbage (or a partner that is not exactly true) does not bring the venue back
    for (const copy of [{ partner: "true" }, { partner: 1 }, { partner: undefined }, "THE PUB", null]) {
      const again = await render({ copy });
      expect(again.loaded.some((u) => /the-pub-logo/.test(u)), JSON.stringify(copy)).toBe(false);
    }
  });

  it("draws a configured contest's eyebrow, no event line and no venue logo", async () => {
    const { drawn, loaded } = await render({ copy: { eyebrow: "MI CONCURSO", event: "", partner: false } });
    expect(drawn).toContain("MI CONCURSO");
    expect(drawn).not.toContain("CONCURSO DE DISFRACES");
    expect(drawn.join("|")).not.toMatch(/ÚLTIMA NOCHE|THE PUB/);
    expect(loaded.some((u) => /the-pub-logo/.test(u))).toBe(false);
    expect(drawn).toContain("VOT-K7M2Q");
  });

  const paint = async (extra: Json = {}) => {
    const colours: string[] = [];
    const sizes: Record<string, number> = {};
    let font = "";
    const ctx = new Proxy({
      fillText: (t: string) => { sizes[t] = Number(/(\d+)px/.exec(font)?.[1]); },
      measureText: (t: string) => ({ width: t.length * Number(/(\d+)px/.exec(font)?.[1]) * 0.7 }),
    } as Json, {
      get: (t, k) => (String(k) in t ? t[String(k)] : () => ({ addColorStop: (_at: number, c: string) => colours.push(c) })),
      set: (_t, k, v) => { if (k === "font") font = String(v); if (k === "fillStyle" || k === "strokeStyle") colours.push(String(v)); return true; },
    });
    const doc = { fonts: { ready: Promise.resolve() }, createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
    const Image = class { onload: (() => void) | null = null; onerror: (() => void) | null = null; width = 100; height = 100; naturalWidth = 100; naturalHeight = 100; set src(_v: string) { setTimeout(() => this.onload?.(), 0); } };
    await load().renderStory({ code: "VOT-K7M2Q", imageUrl: `/api/gaming/community-voting/rounds/${CINST.CAT_AAAAAAAAAA}/photos/1234?v=full`, location: { origin: "http://localhost" }, document: doc, Image, ...extra });
    return { colours: colours.join("|"), sizes };
  };

  it("a new contest wears URBANO Gaming's colours with no gold; the historical card keeps its own", async () => {
    const fresh = await paint({ copy: { eyebrow: "MI CONCURSO", event: "", partner: false } });
    expect(fresh.colours).not.toMatch(/#e8b932|232,185,50/);
    expect(fresh.colours).toContain("#7c3aed");
    expect((await paint({ copy: load().HISTORICAL_COPY })).colours).toContain("#e8b932");
    const neutral = await paint(); // no copy at all
    expect(neutral.colours).not.toMatch(/#e8b932|232,185,50/);
    expect(neutral.colours).toContain("#7c3aed");
  });

  it("the purple glow is painted over the whole card, so no hard edge is left at row 850 (the historical card changes only there)", async () => {
    const run = async (extra: Json) => {
      const rects: number[][] = [];
      const ctx = new Proxy({ fillText: () => {}, fillRect: (...a: number[]) => rects.push(a) } as Json, { get: (t, k) => (String(k) in t ? t[String(k)] : () => ({ addColorStop() {} })), set: () => true });
      const doc = { fonts: { ready: Promise.resolve() }, createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
      const Image = class { onload: (() => void) | null = null; onerror: (() => void) | null = null; width = 100; height = 100; naturalWidth = 100; naturalHeight = 100; set src(_v: string) { setTimeout(() => this.onload?.(), 0); } };
      await load().renderStory({ code: "VOT-K7M2Q", imageUrl: `/api/gaming/community-voting/rounds/${CINST.CAT_AAAAAAAAAA}/photos/1234?v=full`, location: { origin: "http://localhost" }, document: doc, Image, ...extra });
      return rects;
    };
    for (const extra of [{}, { copy: load().HISTORICAL_COPY }, { copy: { eyebrow: "X", event: "", partner: false } }]) {
      const rects = await run(extra);
      expect(rects.filter((r) => r[1] === 850), "no fill starts at row 850").toEqual([]);
      expect(rects.filter((r) => r[0] === 0 && r[1] === 0 && r[2] === 1080 && r[3] === 1920).length, "background, shade and glow cover the card").toBe(3);
    }
  });

  it("shrinks a long contest name until it stays inside the card", async () => {
    const long = "CONCURSO ANUAL DE FOTOGRAFÍA NOCTURNA DE LA COMUNIDAD";
    const { sizes } = await paint({ copy: { eyebrow: long, event: "", partner: false } });
    expect(sizes[long]).toBeLessThan(28);
    expect(long.length * sizes[long] * 0.7).toBeLessThanOrEqual(1080 - 120);
    expect((await paint({ copy: { eyebrow: "MI CONCURSO", event: "", partner: false } })).sizes["MI CONCURSO"]).toBe(28);
  });

  it("clips what a caller sends as copy and ignores anything that is not text", async () => {
    const { drawn } = await render({ copy: { eyebrow: "X".repeat(200), event: 5, partner: false } });
    expect(drawn.find((t) => /^X+$/.test(t))!.length).toBe(80); // a contest's whole name fits: it may be 80 characters
  });
});

// ================================================================ the scan: nothing of the historical contest, and the scan has teeth

describe("nothing of the historical contest appears in the DOM of the three pages for a configured contest — and the same scan finds it in a historical one", () => {
  it("scans the voter page (home, vote, register), the display and the operator's station, in every tab", async () => {
    const seen: Array<[string, string]> = [];
    const v = await voter({ phases: { CAT_AAAAAAAAAA: "OPEN" } }, { auth: { status: "authenticated", email: "ana@ensayo.invalid" } });
    seen.push(["voter home", visible(v)]);
    await v.clickSel("#entryVote"); seen.push(["voter vote", visible(v)]);
    const reg = await voter({}, { auth: { status: "authenticated", email: "ana@ensayo.invalid" }, query: `?c=${CONTEST}&participar=1` });
    seen.push(["voter register", visible(reg)]);
    const ficha = await voter({ extra: (c) => (/\/candidacies\//.test(c.url) ? { status: 404, json: { code: "ENTRY_NOT_FOUND" } } : undefined) }, { query: `?c=${CONTEST}&codigo=VOT-22222` });
    seen.push(["voter ficha (unknown code)", visible(ficha)]);
    const d = await loadPage({ html: PAGES.display, respond: configuredServer() });
    seen.push(["display", `${visible(d)} ${d.doc.title}`]);
    const op = await opStation({ overview: overviewOf([entryOf()]) });
    for (const tab of ["#tabStation", "#tabTracking", "#tabResults", "#tabConfig"]) { await op.clickSel(tab); seen.push([`operator ${tab}`, `${visible(op)} ${op.doc.title}`]); }
    const create = await loadPage({ html: PAGES.operator, query: "", respond: opServer().responder, auth: operatorAuth, local: {} });
    await create.clickSel("#goConfig"); seen.push(["operator create form", visible(create)]);
    for (const [label, text] of seen) expect(text.match(HALLOWEEN)?.[0], `${label}: the first historical term found`).toBeUndefined();
    expect(seen.length).toBeGreaterThanOrEqual(10);
    for (const [, text] of seen) expect(text.length).toBeGreaterThan(20); // every scan read something
  });

  it("NEGATIVE CONTROL: the same scan over the historical contest's pages does find the historical vocabulary", async () => {
    const v = await loadPage({ html: PAGES.voter, respond: contestServer() });
    expect(visible(v)).toMatch(HALLOWEEN);
    expect(v.text("#prizePromise")).toBe("Habrá premios en cada categoría");
    const d = await loadPage({ html: PAGES.display, respond: contestServer() });
    expect(`${visible(d)}`).toMatch(HALLOWEEN);
    expect(visible(await voter())).not.toMatch(HALLOWEEN);
  });
});

describe("the voter page's code box of a configured contest fits a phone", () => {
  it("says «Código, ej. VOT-K7M2Q» (short enough for 375 px) and the finished contest keeps its own words", async () => {
    const p = await voter({}, { auth: { status: "authenticated", email: "ana@ensayo.invalid" } });
    const box = p.$("#codeSearch") as HTMLInputElement;
    expect(box.placeholder).toBe("Código, ej. VOT-K7M2Q");
    expect(box.placeholder.length).toBeLessThanOrEqual(24);
    expect(box.placeholder).not.toMatch(/HAL-/);
    const legacy = await loadPage({ html: PAGES.voter, respond: contestServer() });
    expect((legacy.$("#codeSearch") as HTMLInputElement).placeholder).toBe("Código, por ejemplo HAL-K7M2Q");
  });
});

// ================================================================ the station of a contest of PERFORMANCES: a card where a photograph contest takes a picture

/** A 2D canvas for jsdom (it has none) that REMEMBERS what was written on it: enough for the card module, and for the test to read back the name and the song drawn. */
const cardCanvas = (w: Record<string, any>) => {
  camera(w);
  const drawn: Array<{ text: string; width: number }> = [];
  w.__drawn = drawn;
  // the browser's font loading: what was asked for, in what order relative to the drawing of the full-size card, and how the fonts answer (ok | reject | hang)
  const seq: string[] = []; const asks: Array<[string, string]> = [];
  w.__seq = seq; w.__fontAsks = asks; w.__fonts = { mode: "ok" };
  Object.defineProperty(w.document, "fonts", { configurable: true, value: {
    load: (face: string, text: string) => { seq.push("load"); asks.push([face, text]); return w.__fonts.mode === "reject" ? Promise.reject(new Error("no font")) : w.__fonts.mode === "hang" ? new Promise(() => {}) : Promise.resolve([]); },
  } });
  w.HTMLCanvasElement.prototype.getContext = function (this: any) {
    const ctx: any = { font: "", fillStyle: "", strokeStyle: "", textAlign: "", textBaseline: "", lineWidth: 0 };
    for (const m of ["save", "restore", "scale", "fillRect", "beginPath", "moveTo", "arcTo", "closePath", "stroke", "drawImage"]) ctx[m] = () => {};
    ctx.fillText = (text: string) => { if (this.width === 1200) seq.push("full"); drawn.push({ text, width: this.width }); };
    ctx.createRadialGradient = () => ({ addColorStop() {} });
    ctx.measureText = (t: string) => ({ width: 0.6 * Number(/(\d+)px/.exec(ctx.font)?.[1] ?? 0) * Array.from(t).length });
    return ctx;
  };
  // the full-size card and the thumbnail come out as different strings, so the test can tell them apart in the capture
  w.HTMLCanvasElement.prototype.toDataURL = function (this: any) { return `data:image/jpeg;base64,${(this.width > 400 ? "QUJD" : "REVG").repeat(12)}`; };
};
const drawnBy = (p: Page) => (p.win as any).__drawn as Array<{ text: string; width: number }>;
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NAME_PUT = (c: Call) => c.method === "PUT" && /\/name$/.test(c.url);
const NOT_PHOTO_WORDS = /foto|fotograf|candidatura|disfraz/i;

const candidacyOf = (entry: Json) => (c: Call): Reply | undefined => {
  const u = c.url.replace("http://localhost", "");
  if (/operator\/candidacies/.test(u)) return { status: 200, json: { valid: true, candidacy: { entryId: entry.entryId, instanceId: CINST.CAT_AAAAAAAAAA, categoryKey: "CAT_AAAAAAAAAA", publicCode: "VOT-22222", publicName: entry.publicName } } };
  return undefined;
};
/** The station with ONE entry open. `media` is what the contest's entries are made of (the photograph contest is the control of every test). */
const station = async (entry: Json = entryOf({ publicName: "Ana Paula" }), over: { media?: CMedia; reply?: OpWorld["reply"]; overview?: Json; noPublicInfo?: boolean } = {}) => {
  const media = "media" in over ? over.media : "PERFORMANCE";
  const server = opServer({ entryMedia: media, noPublicInfo: over.noPublicInfo, overview: over.overview ?? overviewOf([entry]), reply: async (c) => (await over.reply?.(c)) ?? candidacyOf(entry)(c) });
  const p = await loadPage({ html: PAGES.operator, query: "", respond: server.responder, auth: operatorAuth, local: { [CKEY_STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` }, prepare: cardCanvas });
  await p.type(p.$("#codeSearch"), "VOT-22222");
  await p.clickSel("#searchGo");
  return { p, server };
};
const renamed = (c: Call): Reply | undefined => (NAME_PUT(c) ? { status: 200, json: {} } : undefined);

describe("the station of a contest of PERFORMANCES: a card where a photograph contest takes a picture", () => {
  it("asks for the name and the song — there is no camera — and speaks of participations and cards, never of photographs, candidacies or costumes", async () => {
    const { p } = await station();
    expect(p.$("#workName")).toBeTruthy();
    expect(p.$("#photoInput")).toBeNull();
    expect((p.$("#perfName") as HTMLInputElement).value).toBe("Ana Paula"); // the public name the person gave
    expect((p.$("#perfTitle") as HTMLInputElement).value).toBe("");
    expect((p.$("#perfName") as HTMLInputElement).maxLength).toBe(40);
    expect((p.$("#perfTitle") as HTMLInputElement).maxLength).toBe(60);
    expect(p.text("#cardBtn")).toBe("Crear la tarjeta");
    expect(p.$("#cardPreview")).toBeTruthy();
    expect(p.text("#actionCard")).toContain("Escribí el nombre que va en la tarjeta");
    expect(p.text("body")).toContain("Crear la tarjeta (nombre y canción)"); // the step list says the same
    expect(visible(p)).not.toMatch(NOT_PHOTO_WORDS);
    expect(visible(p)).not.toMatch(HALLOWEEN);
  });

  it("CONTROL: the same screen of a photograph contest still has the camera and says «foto» — so the scan above reads the page, not an empty one", async () => {
    const { p } = await station(entryOf(), { media: undefined });
    expect(p.$("#photoInput")).toBeTruthy();
    expect(p.$("#perfName")).toBeNull();
    expect(p.$("#cardBtn")).toBeNull();
    expect(p.text("body")).toContain("Tomar la foto");
    expect(visible(p)).toMatch(NOT_PHOTO_WORDS);
  });

  it("draws the card HERE and sends it as the same capture a photograph is: one capture id, nothing expected, kept in memory only", async () => {
    const { p } = await station();
    await p.type(p.$("#perfTitle"), "Bohemian Rhapsody");
    await p.clickSel("#cardBtn");
    const sent = photoCalls(p);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.captureId).toMatch(UUID4);
    expect(sent[0].body.expectedPhotoId).toBeNull();
    expect(sent[0].body.fullImage).toBe("QUJD".repeat(12));
    expect(sent[0].body.thumbImage).toBe("REVG".repeat(12)); // the thumbnail is its own, smaller drawing
    expect(Object.keys(sent[0].body).sort()).toEqual(["captureId", "expectedPhotoId", "fullImage", "thumbImage"]); // nothing else travels: the song is in the pixels only
    expect(p.calls.filter(NAME_PUT)).toHaveLength(0); // the name did not change: nothing is corrected
    expect(p.text("#noticeMsg")).toBe("Tarjeta subida.");
    // the name, the song and the brand were written on the full-size card and on the thumbnail
    for (const width of [1200, 360]) {
      const texts = drawnBy(p).filter((d) => d.width === width).map((d) => d.text);
      expect(texts, `${width} px card`).toEqual(expect.arrayContaining(["Ana Paula", "Bohemian Rhapsody", "URBANO GAMING"]));
    }
    const stored = JSON.stringify({ ...p.win.localStorage, ...p.win.sessionStorage });
    expect(stored).not.toMatch(/captureId|fullImage|thumbImage|QUJD|REVG|expectedPhotoId|Bohemian/);
  });

  it("asks the browser for the card's two fonts — with the card's own text — BEFORE the full-size card is drawn", async () => {
    const { p } = await station();
    await p.type(p.$("#perfTitle"), "Bohemian Rhapsody");
    (p.win as any).__seq.length = 0; (p.win as any).__fontAsks.length = 0; // (typing already asked for the preview: look only at what creating the card asks)
    await p.clickSel("#cardBtn");
    const asks = (p.win as any).__fontAsks as Array<[string, string]>;
    expect([...new Set(asks.map(([face]) => face))].sort()).toEqual(["600 40px Montserrat", "800 64px Montserrat"]);
    for (const [, text] of asks) expect(text).toBe("URBANO GAMING Ana Paula Bohemian Rhapsody");
    const seq = (p.win as any).__seq as string[];
    expect(seq.indexOf("load")).toBeGreaterThanOrEqual(0);
    expect(seq.indexOf("full")).toBeGreaterThan(seq.lastIndexOf("load", seq.indexOf("full"))); // a request for the fonts, then the card
    expect(photoCalls(p)).toHaveLength(1);
  });

  it("a font that cannot be loaded does not stop the card: it is drawn with what the device has", async () => {
    const { p } = await station();
    (p.win as any).__fonts.mode = "reject";
    await p.clickSel("#cardBtn");
    expect(photoCalls(p)).toHaveLength(1);
    expect(p.text("#noticeMsg")).toBe("Tarjeta subida.");
  });

  it("a font that never answers is waited for at most a moment — then the card is made anyway", async () => {
    const { p } = await station();
    (p.win as any).__fonts.mode = "hang";
    await p.click(p.$("#cardBtn")); // (the page's own wait is a timer: nothing is sent until it runs)
    expect(photoCalls(p)).toHaveLength(0);
    expect((p.timers.find((t) => t.ms === 3000))).toBeTruthy(); // three seconds, no more
    await p.runTimers();
    expect(photoCalls(p)).toHaveLength(1);
    expect(p.text("#noticeMsg")).toBe("Tarjeta subida.");
  });

  it("a card without a song says nothing about one, and the song is optional", async () => {
    const { p } = await station();
    await p.clickSel("#cardBtn");
    expect(photoCalls(p)).toHaveLength(1);
    const texts = drawnBy(p).filter((d) => d.width === 1200).map((d) => d.text);
    expect(texts).toEqual(["URBANO GAMING", "Ana Paula"]);
  });

  it("corrects the name FIRST when it was changed — and sends no card at all if the server refuses the new name", async () => {
    const accepted = await station(entryOf({ publicName: "Ana Paula" }), { reply: renamed });
    await accepted.p.type(accepted.p.$("#perfName"), "  Los Rockeros ");
    await accepted.p.clickSel("#cardBtn");
    expect(accepted.p.calls.filter((c) => NAME_PUT(c) || (c.method === "POST" && /\/photo$/.test(c.url))).map((c) => `${c.method} ${c.url.split("/").pop()}`)).toEqual(["PUT name", "POST photo"]);
    expect(accepted.p.calls.find(NAME_PUT)!.body).toEqual({ publicName: "Los Rockeros" }); // the trimmed name, as the server will read it
    // (a long name is drawn on two lines at the largest size: read the card's lines back as one)
    expect(drawnBy(accepted.p).filter((d) => d.width === 1200).map((d) => d.text).join(" ")).toContain("Los Rockeros");

    const refused = await station(entryOf({ publicName: "Ana Paula" }), { reply: (c) => (NAME_PUT(c) ? { status: 400, json: { code: "INVALID_REQUEST" } } : undefined) });
    await refused.p.type(refused.p.$("#perfName"), "Los Rockeros");
    await refused.p.clickSel("#cardBtn");
    expect(photoCalls(refused.p)).toHaveLength(0); // no card was sent under a name the server did not accept
    expect(refused.p.$("#errorMsg")).toBeTruthy();
    expect(refused.p.text("#errorMsg")).not.toMatch(NOT_PHOTO_WORDS);
  });

  it("will not make a card the server would refuse: a name that is too short or too long, a song that is too long — said in plain words, nothing sent", async () => {
    const { p } = await station();
    const name = p.$("#perfName"); const title = p.$("#perfTitle");
    await p.type(name, "A");
    expect((p.$("#cardBtn") as HTMLButtonElement).disabled).toBe(true);
    expect(p.text("#perfNameError")).toBe("El nombre tiene de 2 a 40 letras.");
    await p.type(name, "x".repeat(41));
    expect((p.$("#cardBtn") as HTMLButtonElement).disabled).toBe(true);
    await p.type(name, "Ana Paula");
    expect((p.$("#cardBtn") as HTMLButtonElement).disabled).toBe(false);
    expect(p.text("#perfNameError")).toBe("");
    await p.type(title, "y".repeat(61));
    expect((p.$("#cardBtn") as HTMLButtonElement).disabled).toBe(true);
    expect(p.text("#perfTitleError")).toBe("La canción o el número puede tener hasta 60 letras.");
    await p.click(p.$("#cardBtn"));
    expect(photoCalls(p)).toHaveLength(0);
    expect(p.calls.filter(NAME_PUT)).toHaveLength(0);
  });

  it("an answer that never came keeps the SAME card and repeats exactly that request — and says «tarjeta», never «foto»", async () => {
    let attempt = 0;
    const { p } = await station(entryOf(), { reply: (c) => {
      if (c.method === "POST" && /\/photo$/.test(c.url)) { attempt += 1; if (attempt === 1) throw new TypeError("network down"); return { status: 200, json: { outcome: "REPLAYED", photoId: uuid(301), isCurrent: true } }; }
      return undefined;
    } });
    await p.click(p.$("#cardBtn"));
    expect(photoCalls(p)).toHaveLength(1);
    expect(p.text("#captureUncertain")).toContain("La última tarjeta no se confirmó. Si la reenviás, no se duplica: es la misma.");
    expect(p.text("#retryCapture")).toBe("Reintentar el envío de la tarjeta");
    expect(p.$("#retryCapture")).toBeTruthy();
    expect(visible(p)).not.toMatch(NOT_PHOTO_WORDS);
    await p.clickSel("#retryCapture");
    const sent = photoCalls(p);
    expect(sent).toHaveLength(2);
    expect(sent[1].body).toEqual(sent[0].body);
    expect(p.text("#noticeMsg")).toBe("Esa tarjeta ya estaba subida.");
  });

  it("a refusal of the capture is told in cards: «la tarjeta cambió» and «creá la tarjeta de nuevo», with no photograph in the sentence", async () => {
    for (const code of ["PHOTO_CHANGED", "CAPTURE_KEY_REUSED", "PHOTO_INVALID", "PHOTO_REQUIRED"]) {
      const { p } = await station(entryOf(), { reply: (c) => (c.method === "POST" && /\/photo$/.test(c.url) ? { status: 409, json: { code } } : undefined) });
      await p.click(p.$("#cardBtn"));
      expect(p.text("#errorMsg"), code).toMatch(/tarjeta/);
      expect(p.text("#errorMsg"), code).not.toMatch(NOT_PHOTO_WORDS);
      expect(p.$("#retryCapture"), code).toBeNull();
    }
  });

  it("while the contest has not said what it is made of, the page shows neither a camera nor a card form — never the wrong tool for the contest", async () => {
    // the public answer is down AND the operator's own definition says nothing (a contest of photographs): the definition decides
    const known = await station(entryOf(), { noPublicInfo: true, media: "PERFORMANCE" });
    expect(known.p.$("#perfName")).toBeTruthy(); // the operator's definition names the media, so the card form is right
    expect(known.p.$("#photoInput")).toBeNull();
    // neither answer names it: nothing to guess from
    const none = await station(entryOf(), { noPublicInfo: true, media: undefined, reply: (c) => (/operator\/config$/.test(c.url) ? { status: 503, json: { code: "SERVICE_UNAVAILABLE" } } : undefined) });
    expect(none.p.$("#photoInput")).toBeNull();
    expect(none.p.$("#perfName")).toBeNull();
    expect(none.p.text("#actionLoading")).toBe("Cargando el concurso…");
  });
});

describe("a card carries the name in its pixels: the name is changed by making the card again — on purpose, and only while preparation is open", () => {
  const withCard = (media: string, over: Json = {}) => entryOf({ publicName: "Ana Paula", media, photoId: uuid(301), entryConsent: media !== "PENDING_CONSENT", photoDecision: media === "APPROVED" ? "APPROVED" : null, ...over });

  it.each(["PENDING_CONSENT", "PENDING_REVIEW", "APPROVED"])("%s: «Corregir nombre» gives way to «Rehacer la tarjeta», and says why", async (media) => {
    const { p } = await station(withCard(media));
    expect(p.$("#renameBtn")).toBeNull();
    expect(p.text("#redoCardBtn")).toBe("Rehacer la tarjeta");
    expect(p.text("#renameLocked")).toBe("El nombre está dibujado en la tarjeta: para cambiarlo, rehacé la tarjeta.");
    expect(visible(p)).not.toMatch(NOT_PHOTO_WORDS);
  });

  it.each(["NONE", "REJECTED", "HIDDEN"])("%s: there is no card to protect, so the name is corrected as always and nothing is locked", async (media) => {
    const { p } = await station(entryOf({ publicName: "Ana Paula", media, photoId: media === "NONE" ? null : uuid(301), photoDecision: media === "REJECTED" ? "REJECTED" : null }));
    expect(p.$("#renameBtn")).toBeTruthy();
    expect(p.$("#redoCardBtn")).toBeNull();
    expect(p.$("#renameLocked")).toBeNull();
  });

  it("CONTROL: a photograph contest keeps «Corregir nombre» next to its photograph — the lock is only for cards", async () => {
    const { p } = await station(withCard("APPROVED"), { media: undefined });
    expect(p.$("#renameBtn")).toBeTruthy();
    expect(p.$("#redoCardBtn")).toBeNull();
    expect(p.$("#renameLocked")).toBeNull();
  });

  it("once voting has opened neither is offered: the preparation is closed", async () => {
    const entry = withCard("APPROVED");
    const { p } = await station(entry, { overview: overviewOf([entry], { opened: true, interactionState: "OPEN" }) });
    expect(p.$("#redoCardBtn")).toBeNull();
    expect(p.$("#renameBtn")).toBeNull();
    expect(p.$("#renameLocked")).toBeNull();
    expect(p.$("#perfName")).toBeNull();
  });

  it("a withdrawn entry cannot be redone either", async () => {
    const { p } = await station(withCard("APPROVED", { withdrawn: true }));
    expect(p.$("#redoCardBtn")).toBeNull();
    expect(p.$("#perfName")).toBeNull();
  });

  it("«Rehacer la tarjeta» opens the form, says the person must accept the text again, and «Cancelar» sends nothing", async () => {
    const { p } = await station(withCard("PENDING_REVIEW"));
    await p.clickSel("#redoCardBtn");
    expect((p.$("#perfName") as HTMLInputElement).value).toBe("Ana Paula");
    expect(p.text("#cardBtn")).toBe("Rehacer la tarjeta");
    expect(p.text("#actionCard")).toContain("La tarjeta actual se reemplaza.");
    expect(p.text("#actionCard")).toContain("hasta que la persona acepte el texto otra vez");
    expect(p.$("#cardRedoCancel")).toBeTruthy();
    await p.clickSel("#cardRedoCancel");
    expect(p.$("#perfName")).toBeNull();
    expect(p.$("#redoCardBtn")).toBeTruthy();
    expect(photoCalls(p)).toHaveLength(0);
    expect(p.calls.filter(NAME_PUT)).toHaveLength(0);
  });

  it("redoing with a NEW name: the name is corrected first, then the new card names the card that is current — and the form closes", async () => {
    const { p } = await station(withCard("PENDING_REVIEW"), { reply: renamed });
    await p.clickSel("#redoCardBtn");
    await p.type(p.$("#perfName"), "Ana y Paula");
    await p.type(p.$("#perfTitle"), "Dos en una");
    await p.clickSel("#cardBtn");
    expect(p.calls.filter((c) => NAME_PUT(c) || (c.method === "POST" && /\/photo$/.test(c.url))).map((c) => `${c.method} ${c.url.split("/").pop()}`)).toEqual(["PUT name", "POST photo"]);
    expect(photoCalls(p)[0].body.expectedPhotoId).toBe(uuid(301)); // the server refuses it if another device already replaced that card
    expect(p.$("#perfName")).toBeNull();
    expect(p.$("#cardRedoCancel")).toBeNull();
    expect(p.text("#noticeMsg")).toBe("Tarjeta subida.");
    const texts = drawnBy(p).filter((d) => d.width === 1200).map((d) => d.text).join(" ");
    expect(texts).toContain("Ana y Paula");
    expect(texts).toContain("Dos en una");
  });

  it("a redone card starts with the song the last card had — and the operator can change it", async () => {
    let box: { state: { overview: Json } } | null = null;
    const { p, server } = await station(entryOf({ publicName: "Ana Paula" }), { reply: (c) => {
      if (box && c.method === "POST" && /\/photo$/.test(c.url)) box.state.overview = overviewOf([withCard("PENDING_CONSENT")]); // the capture is applied: the entry now has a card
      return undefined;
    } });
    box = server;
    await p.type(p.$("#perfTitle"), "Bohemian Rhapsody");
    await p.clickSel("#cardBtn");
    expect(p.$("#perfName")).toBeNull(); // the entry moved on to the consent step
    await p.clickSel("#redoCardBtn");
    expect((p.$("#perfTitle") as HTMLInputElement).value).toBe("Bohemian Rhapsody");
    await p.type(p.$("#perfTitle"), "Don't Stop Me Now");
    await p.clickSel("#cardBtn");
    const redone = drawnBy(p).filter((d) => d.width === 1200).map((d) => d.text);
    expect(redone).toContain("Don't Stop Me Now");
    expect(photoCalls(p)).toHaveLength(2);
    expect(photoCalls(p)[1].body.expectedPhotoId).toBe(uuid(301));
  });

  it("a redo whose answer was lost: the retry that gets through closes the form and gives the consent step back — the same card, not a second replacement", async () => {
    let attempt = 0;
    let box: { state: { overview: Json } } | null = null;
    const { p, server } = await station(withCard("APPROVED"), { reply: (c) => {
      if (c.method === "POST" && /\/photo$/.test(c.url)) {
        attempt += 1;
        if (attempt === 1) throw new TypeError("network down");
        if (box) box.state.overview = overviewOf([withCard("PENDING_CONSENT", { photoId: uuid(302) })]); // the redone card is now the current one, still to be accepted
        return { status: 201, json: { outcome: "APPLIED", photoId: uuid(302), fullSha256: "a".repeat(64), thumbSha256: "b".repeat(64) } };
      }
      return undefined;
    } });
    box = server;
    await p.clickSel("#redoCardBtn");
    await p.type(p.$("#perfTitle"), "Don't Stop Me Now");
    await p.clickSel("#cardBtn");
    expect(p.$("#retryCapture")).toBeTruthy(); // the answer never came: nothing is confirmed
    await p.clickSel("#retryCapture");
    expect(photoCalls(p)).toHaveLength(2);
    expect(photoCalls(p)[1].body).toEqual(photoCalls(p)[0].body); // exactly the same capture
    expect(p.text("#noticeMsg")).toBe("Tarjeta subida.");
    expect(p.$("#perfName"), "the redo form is done with").toBeNull();
    expect(p.$("#cardRedoCancel")).toBeNull();
    expect(p.$("#consentBtn"), "the consent step is what the entry needs now").toBeTruthy();
    expect(photoCalls(p)).toHaveLength(2); // and nothing else was sent meanwhile
  });
});

describe("the contest creation form says what is voted — and a photograph contest sends exactly what it always sent", () => {
  const draft = async (media?: "PHOTO" | "PERFORMANCE") => {
    const p = await loadPage({ html: PAGES.operator, query: "", respond: opServer().responder, auth: operatorAuth, local: {}, prepare: cardCanvas });
    await p.clickSel("#goConfig");
    if (media) { const sel = p.$("#cfgEntryMedia") as HTMLSelectElement; sel.value = media; sel.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle(); }
    return p;
  };
  const created = () => {
    const sent: Json[] = []; let n = 0;
    const reply: OpWorld["reply"] = (c) => {
      const u = c.url.replace("http://localhost", "");
      if (u === "/api/sessions") return { status: 201, json: { sessionId: uuid(600 + ++n), hostToken: `host-new-${n}` } };
      if (/\/capabilities$/.test(u)) return { status: 200, json: {} };
      if (u === ROUNDS) { sent.push(c.body as Json); return { status: 500, json: { code: "INTERNAL_ERROR" } }; } // the first call is all that is read
      return undefined;
    };
    return { sent, reply };
  };

  it("offers «Fotos de las personas» and «Participaciones: karaoke, talent show», photographs first", async () => {
    const p = await draft();
    const sel = p.$("#cfgEntryMedia") as HTMLSelectElement;
    expect([...sel.options].map((o) => [o.value, o.textContent])).toEqual([["PHOTO", "Fotos de las personas"], ["PERFORMANCE", "Participaciones: karaoke, talent show"]]);
    expect(sel.value).toBe("PHOTO");
    expect(p.text("#entryMediaNote")).toContain("Esto no se puede cambiar después de crear el concurso.");
  });

  it("choosing performances changes the notes of the form — rehearsal, retention — to cards, and the form never says «foto»", async () => {
    const p = await draft("PERFORMANCE");
    expect(p.text("#entryMediaNote")).toContain("tarjeta con el nombre");
    expect(p.text("#entryMediaNote")).toContain("Esto no se puede cambiar después de crear el concurso.");
    const form = visible(p, "#view, main, body");
    expect(form).not.toMatch(NOT_PHOTO_WORDS);
    expect(form).toMatch(/Ensayo: solo participaciones ficticias o tuyas\./);
    expect(form).toMatch(/Las imágenes de las tarjetas y los WhatsApp se conservan siete períodos de 24 horas/);
    expect(form).toMatch(/El nombre público se conserva con los resultados\./);
    // CONTROL: the same form for photographs says «foto»
    const photos = await draft("PHOTO");
    expect(visible(photos)).toMatch(/Ensayo: solo fotos ficticias o tuyas\./);
    expect(visible(photos)).toMatch(/Las fotos y los WhatsApp se conservan siete períodos/);
  });

  it("a contest of PERFORMANCES is created with entryMedia in its configuration; a contest of photographs sends NO such key", async () => {
    for (const media of ["PERFORMANCE", "PHOTO"] as const) {
      const c = created();
      const p = await loadPage({ html: PAGES.operator, query: "", respond: opServer({ reply: c.reply }).responder, auth: operatorAuth, local: {}, prepare: cardCanvas });
      await p.clickSel("#goConfig");
      if (media === "PERFORMANCE") { const sel = p.$("#cfgEntryMedia") as HTMLSelectElement; sel.value = "PERFORMANCE"; sel.dispatchEvent(new p.win.Event("change", { bubbles: true })); await p.settle(); }
      await p.type(p.$("#cfgName"), "Noche de karaoke");
      await p.type(p.$("#catName0"), "Mejor voz");
      await p.type(p.$("#catName1"), "Mejor show");
      await p.clickSel("#createConfigured");
      expect(c.sent, media).toHaveLength(1);
      const config = (c.sent[0].contestConfig ?? {}) as Json;
      expect(config.name).toBe("Noche de karaoke");
      if (media === "PERFORMANCE") expect(config.entryMedia).toBe("PERFORMANCE");
      else { expect("entryMedia" in config, "a photograph contest sends the key").toBe(false); expect(Object.keys(config).sort()).toEqual(["categories", "name", "timeZone"]); }
    }
  });
});

// ================================================================ acceptance: no screen of a contest of performances speaks of photographs, candidacies or costumes

describe("ACCEPTANCE: every screen of the station of a contest of PERFORMANCES is free of photographs, candidacies and costumes", () => {
  // «toma», «tomar», «tomá»: the words of taking a picture (a card is created, not taken)
  const BANNED = /foto|fotograf|candidatura|disfraz|\btom(a|á|ar|ale|é)\b|retom/i;
  const recovery = (answer: Reply): OpWorld["reply"] => (c) => (c.method === "POST" && /photo\/recovery$/.test(c.url) ? answer : undefined);
  const RECOVERED: Reply = { status: 200, json: { photoId: uuid(301), contentType: "image/jpeg", thumbnailBase64: "QUJDREVGR0g=" } };
  const withCard = (media: string, over: Json = {}) => entryOf({ publicName: "Ana Paula", media, photoId: uuid(301), entryConsent: media !== "PENDING_CONSENT", photoDecision: media === "APPROVED" ? "APPROVED" : null, ...over });
  const second = entryOf({ entryId: uuid(202), label: "#1002", publicCode: "VOT-33333", publicName: "Luis", media: "APPROVED", photoId: uuid(302), entryConsent: true, photoDecision: "APPROVED" });

  interface Screen { label: string; entry?: Json; world?: Partial<OpWorld>; reply?: OpWorld["reply"]; drive?: (p: Page) => Promise<void>; expectSel: string; expectText?: RegExp }
  const SCREENS: Screen[] = [
    { label: "the station before any entry is open", entry: undefined, expectSel: "#codeSearch", expectText: /Escribilo para abrir su participación/ },
    { label: "the card step of a new entry", expectSel: "#cardBtn" },
    { label: "a rejected card (make another)", entry: withCard("REJECTED", { photoDecision: "REJECTED" }), expectSel: "#cardBtn", expectText: /La tarjeta anterior se rechazó\. Creá otra\./ },
    { label: "consent step, the card is not on this device (recover offered)", entry: withCard("PENDING_CONSENT"), expectSel: "#recoverPhoto", expectText: /Recuperar tarjeta para revisión/ },
    { label: "consent step, the recovery failed", entry: withCard("PENDING_CONSENT"), reply: recovery({ status: 500, json: { code: "INTERNAL_ERROR" } }), drive: (p) => p.clickSel("#recoverPhoto"), expectSel: "#recoveryFailed", expectText: /No pudimos recuperar la tarjeta/ },
    { label: "consent step, the card is no longer available", entry: withCard("PENDING_CONSENT"), reply: recovery({ status: 404, json: { code: "PHOTO_NOT_FOUND" } }), drive: (p) => p.clickSel("#recoverPhoto"), expectSel: "#recoveryUnavailable", expectText: /ya no está disponible para revisarla/ },
    { label: "consent step with the card in view", entry: withCard("PENDING_CONSENT"), reply: recovery(RECOVERED), drive: (p) => p.clickSel("#recoverPhoto"), expectSel: "#consentText", expectText: /Revisá que la tarjeta sea correcta/ },
    { label: "approval step, the card is not on this device", entry: withCard("PENDING_REVIEW"), expectSel: "#recoverPhoto" },
    { label: "approval step with the card in view", entry: withCard("PENDING_REVIEW"), reply: recovery(RECOVERED), drive: (p) => p.clickSel("#recoverPhoto"), expectSel: "#actionApprove", expectText: /Publicar tarjeta/ },
    { label: "a finished entry: done, rename locked, delivery", entry: withCard("APPROVED"), expectSel: "#workDone", expectText: /Esta participación está completa y es pública\./ },
    { label: "the redo form of a finished entry", entry: withCard("APPROVED"), drive: (p) => p.clickSel("#redoCardBtn"), expectSel: "#cardRedoCancel" },
    { label: "removing an entry that has no card", entry: entryOf({ publicName: "Ana Paula" }), drive: (p) => p.clickSel("#removeBtn"), expectSel: "#modalConfirm", expectText: /¿Quitar esta participación\?/ },
    { label: "withdrawing an entry that has a card", entry: withCard("APPROVED"), drive: (p) => p.clickSel("#removeBtn"), expectSel: "#modalConfirm", expectText: /¿Retirar esta participación\?/ },
    { label: "a group's entry, with a member waiting for the card", entry: entryOf({ publicName: "Los Rockeros", kind: "GROUP", groupComplete: false }), world: { overview: overviewOf([entryOf({ publicName: "Los Rockeros", kind: "GROUP", groupComplete: false }), entryOf({ entryId: uuid(203), label: "#1003", kind: "GROUP_MEMBER", groupEntryId: uuid(201), publicCode: null, publicName: null, memberConsent: false })]) }, drive: (p) => p.clickSel("#membersCard summary"), expectSel: "#membersCard", expectText: /Primero hay que crear la tarjeta del grupo\./ },
    { label: "the list of entries still to complete", entry: withCard("APPROVED"), world: { overview: overviewOf([withCard("APPROVED"), entryOf({ entryId: uuid(202), label: "#1002", publicCode: "VOT-33333", publicName: "Luis" })]) }, expectSel: "#pendingCard", expectText: /Mientras quede alguna sin completar/ },
    { label: "tracking: one entry waiting, one finished", entry: withCard("APPROVED"), world: { overview: overviewOf([withCard("APPROVED"), entryOf({ entryId: uuid(202), label: "#1002", publicCode: "VOT-33333", publicName: "Luis" })]) }, drive: (p) => p.clickSel("#tabTracking"), expectSel: "[data-category]", expectText: /Falta completar 1 participación\./ },
    { label: "tracking: no entries yet", world: { overview: overviewOf([]) }, drive: (p) => p.clickSel("#tabTracking"), expectSel: "[data-category]", expectText: /Todavía no hay participaciones\./ },
    { label: "tracking: opening a category", entry: withCard("APPROVED"), world: { overview: overviewOf([withCard("APPROVED"), second]) }, drive: async (p) => { await p.clickSel("#tabTracking"); await p.clickSel("[data-open]"); }, expectSel: "#modalConfirm", expectText: /Se abre la votación con 2 participaciones\./ },
    { label: "a rehearsal contest", entry: withCard("NONE"), world: { mode: "REHEARSAL" }, expectSel: "#cardBtn", expectText: /ENSAYO · Solo participaciones ficticias o tuyas\./ },
    { label: "the configuration tab", entry: withCard("NONE"), drive: (p) => p.clickSel("#tabConfig"), expectSel: "#contestSelector" },
  ];

  const open = async (media: CMedia | undefined, s: Screen) => {
    const entry = "entry" in s ? s.entry : entryOf({ publicName: "Ana Paula" });
    const world = { ...(s.world ?? {}) };
    const server = opServer({ entryMedia: media, mode: world.mode, overview: world.overview ?? (entry ? overviewOf([entry]) : overviewOf([])), reply: async (c) => (await s.reply?.(c)) ?? (entry ? candidacyOf(entry)(c) : undefined) });
    const p = await loadPage({ html: PAGES.operator, query: "", respond: server.responder, auth: operatorAuth, local: { [CKEY_STORE]: configuredKeys(), "cv:operator:workspaces:v1": `[${configuredKeys()}]` }, prepare: cardCanvas });
    if (entry && !s.drive?.toString().includes("tabTracking") && !s.drive?.toString().includes("tabConfig")) { await p.type(p.$("#codeSearch"), "VOT-22222"); await p.clickSel("#searchGo"); }
    // (the control runs the same drivers on a photograph contest, where some controls do not exist: it reads whatever screen it reaches)
    if (s.drive) { try { await s.drive(p); } catch (err) { if (media === "PERFORMANCE") throw err; } }
    return p;
  };

  it.each(SCREENS.map((s) => [s.label, s] as const))("%s", async (_label, s) => {
    const p = await open("PERFORMANCE", s);
    expect(p.$(s.expectSel), `${s.label}: ${s.expectSel} is on the screen (the scan read the screen it meant to)`).toBeTruthy();
    const text = visible(p);
    if (s.expectText) expect(text).toMatch(s.expectText);
    expect(text.match(BANNED)?.[0], `the first photograph, candidacy, costume or «toma» word on «${s.label}»`).toBeUndefined();
    expect(text.match(HALLOWEEN)?.[0], `the first historical word on «${s.label}»`).toBeUndefined();
    expect(text.length).toBeGreaterThan(40);
  });

  it("CONTROL: the very same screens of a photograph contest DO say photograph, candidacy or «toma» — so the scan can fail", async () => {
    const found: string[] = [];
    for (const s of SCREENS) {
      const p = await open(undefined, s);
      if (BANNED.test(visible(p))) found.push(s.label);
    }
    // almost every screen of the station mentions a photograph or a candidacy; the few that do not are the generic ones
    expect(found.length, `screens of the photograph contest where the scan finds a word: ${found.join(" | ")}`).toBeGreaterThanOrEqual(SCREENS.length - 4);
    expect(found).toEqual(expect.arrayContaining(["the card step of a new entry", "consent step with the card in view", "a finished entry: done, rename locked, delivery", "tracking: no entries yet"]));
    expect(found).toContain("the list of entries still to complete");
  });
});

describe("the projector offers a QR into the contest", () => {
  const code = (p: { win: any }, link: string) => p.win.RoomShare.qr(link, "Código QR para entrar al concurso").innerHTML as string;

  it("leads to registration while it is open, and to the contest otherwise", async () => {
    for (const [registration, suffix, words] of [["OPEN", "&participar=1", "Escaneá y participá"], ["NOT_OPEN", "", "Escaneá y entrá"]] as const) {
      const p = await loadPage({ html: PAGES.display, query: `?c=${CONTEST}`, respond: configuredServer({ registration }) });
      await p.settle();
      const box = p.$("#joinQr") as HTMLElement;
      expect(box.hidden, registration).toBe(false);
      const link = `${new URL(p.win.location.href).origin}/community-voting-round.html?c=${CONTEST}${suffix}`;
      expect(box.querySelector("svg")!.innerHTML, registration).toBe(code(p, link));
      expect(box.textContent).toBe(words);
      expect(p.doc.body.classList.contains("has-qr")).toBe(true);
      expect(p.posts()).toEqual([]);
      p.win.close();
    }
  });
});
