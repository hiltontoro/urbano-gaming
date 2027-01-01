import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The public name URBANO Score (Founder decision) for the journey that used to be called "Soccer Predictions".
 *
 * What is pinned: the old name is gone from every PUBLIC text of the current journey — Home, the public page, the profile and the shared
 * sign-in panel — in both languages, including titles, accessibility labels and the language table; the name is the heading of the Home
 * card "Próximos partidos" (a preselection of the coming matches, informational: no call to play) and the name, its descriptor ("Tus
 * predicciones deportivas" / "Your sports predictions") and the honest scope ("Por ahora solo hay fútbol disponible." / "For now, only
 * soccer is available.") are shown on the public page; the name does not suggest any other sport; and nothing that is
 * identity rather than text was renamed: the route, the file, the API paths and the code keep their historical names and every existing
 * link still works.
 *
 * Update of 2026-12-30 (screen audit): basketball is published too, so the scope sentence now reads "Fútbol y básquetbol." / "Soccer and
 * basketball." and basketball left the list of other sports below.
 *
 * Out of scope (reported, not touched): other products' pages that still say "Soccer Predictions" (see the delivery inventory).
 *
 * Update of 2026-10-31 (Founder direction: the Home shows four experiences): the Home no longer carries the "Próximos partidos" card. The name is now the title
 * of the Home's Score panel and the h1 of its own page, /score.html, which leads to the application (the lineup and the history). The assertions about the
 * old card (its preselection, its chips, its two links, its element ids) were retired with it; the ones about the name, the old name, the scope and the
 * identity of the route were kept and now also cover the Score page. The old Home is kept verbatim in archive/home.score-card-2026-10-29.html.
 */

const ROOT = process.cwd();
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const HTML = { "index.html": read("public/index.html"), "score.html": read("public/score.html"), "soccer-predictions.html": read("public/soccer-predictions.html"), "profile.html": read("public/profile.html") } as const;
type PageName = keyof typeof HTML;
const UPCOMING_DATA_SOURCE = readFileSync(path.join(ROOT, "public/homeUpcomingData.js"), "utf8");
const UPCOMING_SOURCE = readFileSync(path.join(ROOT, "public/homeUpcoming.js"), "utf8");
const I18N_SOURCE = read("public/urbanoI18n.js");
const AUTH_SOURCE = read("public/urbanoAuth.js");
/** The Home's clock in these tests: the day of the Founder's decisions. The card's list is real data that leaves it as its matches pass, so the
 *  tests of the Home may not depend on today's date. */
const HOME_NOW = "2026-10-29T15:00:00Z";
/** An open participation as the member's own history route returns it (the shape profilePage.test.ts feeds the page). The profile draws its edit link, its way into the application, only for one that can still be changed. */
const OPEN_PARTICIPATION = {
  matchId: "m1", match: { competition: "Liga Nacional", homeTeam: "Alpha FC", awayTeam: "Beta FC", kickoffAt: "2031-10-25T20:00:00.000Z", cancelled: false },
  venueName: "Beer Box", contract: "PROGRESSIVE_LADDER_V1", attemptedLevel: 2, answers: { scoreline: { home: 1, away: 0 } },
  sentAt: "2026-10-24T20:00:00.000Z", lastChangedAt: null, state: "OPEN", editable: true, editBlockedReason: null, evaluation: { evaluated: false },
};

/** The page's own clock, fixed at `iso` and ticking from there. */
function fixClock(window: any, iso: string) {
  const RealDate = window.Date;
  const offset = Date.parse(iso) - RealDate.now();
  function FakeDate(...args: unknown[]) { return args.length ? new RealDate(...args) : new RealDate(RealDate.now() + offset); }
  FakeDate.prototype = RealDate.prototype;
  FakeDate.now = () => RealDate.now() + offset;
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  window.Date = FakeDate;
}

vi.setConfig({ testTimeout: 30_000 });
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

const OLD_NAME = /soccer[\s-]*predictions?/i;
const OTHER_SPORTS = /\b(NFL|NBA|MLB|NHL|MLS|b[eé]isbol|baseball|tenis|tennis|rugby|golf|boxeo|boxing|hockey|f[uú]tbol americano|american football|multi-?deporte|multi-?sport|todos los deportes|all sports|cualquier deporte|any sport|more sports|m[aá]s deportes)\b/i;

async function open(page: PageName, lang: "es" | "en", participations: unknown[] = []) {
  const dom = new JSDOM(HTML[page], {
    url: `http://localhost/${page}`, runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(window) {
      const w = window as any;
      if (page === "index.html") fixClock(w, HOME_NOW);
      w.localStorage.setItem("urbano.lang", lang);
      w.eval(I18N_SOURCE);
      w.eval(UPCOMING_DATA_SOURCE); // the Home card's editorial list and logic, as its two script tags would load them
      w.eval(UPCOMING_SOURCE);
      const state = { status: "authenticated", email: "m@example.com", authUserId: "u1", gamingMemberId: "gm1", displayName: "Member" };
      w.eval(AUTH_SOURCE + "\nwindow.__realAuth = UrbanoAuth;");
      w.UrbanoAuth = {
        attachSignInButton: (...args: unknown[]) => (w.__realAuth.attachSignInButton as (...a: unknown[]) => void)(...args),
        getState: async () => state, getProfile: async () => ({ ...state, emailVerified: true, memberSince: "2026-02-01T00:00:00.000Z" }),
        getAccessToken: async () => "t", onAuthStateChange: async () => () => {}, onIdentityChange: async () => () => {}, onIdentityReset: async () => () => {},
        openSignIn: () => true, consumeIntent: () => null,
      };
      w.supabase = { createClient: () => ({ auth: { onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }, async getSession() { return { data: { session: null } }; }, async signOut() { return { error: null }; } } }) };
      w.fetch = async (url: string) => {
        if (String(url) === "/api/gaming/config") return { ok: true, status: 200, json: async () => ({ supabaseUrl: "http://x", supabaseAnonKey: "k" }) };
        if (String(url) === "/api/gaming/auth-methods") return { ok: true, status: 200, json: async () => ({ email: true, phone: false }) };
        if (String(url) === "/api/gaming/predictions/matches") return { status: 200, json: async () => ({ matches: [] }) };
        if (String(url) === "/api/gaming/predictions/participations") return { ok: true, status: 200, json: async () => ({ participations }) }; // the profile's history (empty unless a test hands it some)
        return { ok: false, status: 404, json: async () => ({}) };
      };
    },
  });
  closers.push(() => dom.window.close());
  await tick();
  const doc = dom.window.document as Document;
  return { win: dom.window as any, doc, text: (sel: string) => (doc.querySelector(sel)?.textContent ?? "").replace(/\s+/g, " ").trim() };
}

/** Everything a person can read or hear: text nodes (not script or style) and the accessibility-relevant attributes. */
function publicStrings(doc: Document): string[] {
  const out: string[] = [doc.title];
  const walker = doc.createTreeWalker(doc.body, 4);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = (n as Text).parentElement;
    if (!parent || ["SCRIPT", "STYLE", "NOSCRIPT"].includes(parent.tagName)) continue;
    const text = (n.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  for (const el of Array.from(doc.querySelectorAll("[aria-label],[aria-description],[title],[placeholder],[alt],meta[content]"))) {
    for (const attr of ["aria-label", "aria-description", "title", "placeholder", "alt", "content"]) { const v = el.getAttribute(attr); if (v) out.push(v); }
  }
  return out;
}

const dictionary = (() => {
  const sandbox: any = { window: {}, document: undefined };
  sandbox.window = sandbox;
  new Function("window", "document", I18N_SOURCE + "\n;return window.UrbanoI18n;").call(sandbox, sandbox, undefined);
  return sandbox.UrbanoI18n.dictionary() as { es: Record<string, string>; en: Record<string, string> };
})();

describe("the old public name is gone from every public text of the current journey", () => {
  for (const page of Object.keys(HTML) as PageName[]) {
    for (const lang of ["es", "en"] as const) {
      it(`${page} in ${lang}: no visible text, title or accessibility label says "Soccer Predictions"`, async () => {
        const loaded = await open(page, lang);
        expect(publicStrings(loaded.doc).filter((t) => OLD_NAME.test(t))).toEqual([]);
        // and after the shared sign-in panel has been opened
        const button = loaded.doc.getElementById("btn-signin") as HTMLElement | null;
        button?.click();
        await tick();
        expect(publicStrings(loaded.doc).filter((t) => OLD_NAME.test(t))).toEqual([]);
      });
    }
  }

  it("the language table (both languages) never says it", () => {
    for (const lang of ["es", "en"] as const) {
      const offenders = Object.entries(dictionary[lang]).filter(([, value]) => OLD_NAME.test(value)).map(([key]) => key);
      expect(offenders, lang).toEqual([]);
    }
  });

  it("neither does the shared sign-in component's own English fallback text", () => {
    const strings = Array.from(AUTH_SOURCE.matchAll(/(?:urbanoAuthText|tr)\(\s*"[^"]+"\s*,\s*"([^"]+)"/g)).map((m) => m[1]);
    expect(strings.length).toBeGreaterThan(40);
    expect(strings.filter((t) => OLD_NAME.test(t))).toEqual([]);
  });

  it("the markup a page ships as its first paint (before any script) never says it either", () => {
    for (const page of Object.keys(HTML) as PageName[]) {
      // (the route /soccer-predictions.html is an address, not a text: it keeps its name and is what the links point at)
      const withoutScripts = HTML[page].replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/\/soccer-predictions\.html/g, "/ROUTE");
      expect(withoutScripts.match(OLD_NAME)?.[0] ?? null, page).toBeNull();
    }
  });
});

describe("URBANO Score is named, described and bounded where a person meets it", () => {
  const COPY = {
    es: { descriptor: "Tus predicciones deportivas", scope: "Fútbol y básquetbol.", loading: "Cargando URBANO Score…", profileEdit: "Editar en URBANO Score →", homeLine: "Preselección de los próximos partidos de URBANO Score.", homePill: "Próximos partidos", homePast: "Mis participaciones y premios", homeLineup: "Ver cartelera de Score", homeChip: "Preselección" },
    en: { descriptor: "Your sports predictions", scope: "Soccer and basketball.", loading: "Loading URBANO Score…", profileEdit: "Edit in URBANO Score →", homeLine: "Shortlist of the upcoming URBANO Score matches.", homePill: "Upcoming matches", homePast: "My participations and prizes", homeLineup: "See the Score fixtures", homeChip: "Shortlisted" },
  } as const;

  for (const lang of ["es", "en"] as const) {
    it(`Home (${lang}): the Score panel is "URBANO Score" (the name is not translated), in a heading the panel is named by, with one link: to the Score page`, async () => {
      const page = await open("index.html", lang);
      expect(page.text("#xp-score-title")).toBe("URBANO Score");
      expect(page.doc.querySelector("article.xp-score h3")!.id).toBe("xp-score-title");
      expect(page.doc.querySelector("article.xp-score")!.getAttribute("aria-labelledby")).toBe("xp-score-title");
      expect(page.text("article.xp-score .xp-kicker")).toBe(dictionary[lang]["home.xp.score.kicker"]);
      expect(page.text("article.xp-score .xp-desc")).toBe(dictionary[lang]["home.xp.score.desc"]);
      const links = Array.from(page.doc.querySelectorAll("article.xp-score a")) as HTMLAnchorElement[];
      expect(links.map((a) => a.getAttribute("href"))).toEqual(["/score.html"]);
    });

    it(`the Score page (${lang}): h1 "URBANO Score", the descriptor and the scope are its lead, and its two ways into the application are the lineup and the history`, async () => {
      const page = await open("score.html", lang);
      expect(page.doc.title).toBe(dictionary[lang]["lp.score.pageTitle"]);
      expect(Array.from(page.doc.querySelectorAll("h1")).map((h) => h.textContent)).toEqual(["URBANO Score"]);
      expect(page.text(".xp-desc")).toBe(`${dictionary[lang]["pred.descriptor"]}. ${dictionary[lang]["pred.scope"]}`);
      const links = Array.from(page.doc.querySelectorAll(".xp--hero a")) as HTMLAnchorElement[];
      expect(links.map((a) => a.getAttribute("href"))).toEqual(["/soccer-predictions.html", "/soccer-predictions.html#historial"]);
      expect(links.map((a) => a.textContent)).toEqual([dictionary[lang]["home.upcoming.play"], dictionary[lang]["home.upcoming.past"]]);
    });

    it(`the public page (${lang}): title, one heading, descriptor, scope and the loading text carry the name`, async () => {
      const page = await open("soccer-predictions.html", lang);
      expect(page.doc.title).toBe("URBANO Score — URBANO Gaming");
      expect(Array.from(page.doc.querySelectorAll("h1")).map((h) => h.textContent)).toEqual(["URBANO Score"]);
      expect(page.doc.getElementById("score-title")!.textContent).toBe("URBANO Score");
      // Founder, 2026-12-14: the list is on screen from the start; the title is for readers of the page, and the sports say what is played
      expect(page.doc.getElementById("score-title")!.className).toBe("sr-only");
      expect(page.doc.querySelector(".score-descriptor, .score-scope, .score-heading")).toBeNull();
      expect(dictionary[lang]["pred.loading"]).toBe(COPY[lang].loading);
    });

    // The profile's general link to the journey was removed on purpose (Profile proposal B, approved and published 2026-12-17; profilePage.test.ts pins that it is gone).
    // What leads from the profile into the application now is the edit link of an open participation, and it still carries the public name and the historical route.
    it(`the profile (${lang}) has no general link to the journey, and the edit link of an open participation names it by its public name`, async () => {
      const page = await open("profile.html", lang, [OPEN_PARTICIPATION]);
      expect(page.doc.querySelector("a.link-out")).toBeNull();
      expect(page.text("a.part-edit")).toBe(COPY[lang].profileEdit);
      expect((page.doc.querySelector("a.part-edit") as HTMLAnchorElement).getAttribute("href")).toBe("/soccer-predictions.html");
    });
  }

  it("the name and the panel's one link (Home), the name, lead and the two links (Score page), and the name, descriptor, scope and access to the history (public page), are static markup: on screen before any script runs", () => {
    expect(HTML["index.html"]).toMatch(/<h3 class="xp-title" id="xp-score-title" data-i18n="home\.xp\.score\.title">URBANO Score<\/h3>/);
    expect(HTML["index.html"]).toMatch(/<a class="xp-cta" href="\/score\.html">/);
    expect(HTML["score.html"]).toMatch(/<h1 class="xp-title" id="lp-title" data-i18n="home\.xp\.score\.title">URBANO Score<\/h1>/);
    expect(HTML["score.html"]).toMatch(/<a class="lp-btn" href="\/soccer-predictions\.html" data-i18n="lp\.score\.cta\.lineup">Ver cartelera de Score<\/a>/);
    expect(HTML["score.html"]).toMatch(/<a class="lp-btn is-quiet" href="\/soccer-predictions\.html#historial" data-i18n="lp\.score\.cta\.history">Mis participaciones y premios<\/a>/);
    expect(HTML["soccer-predictions.html"]).toMatch(/<a class="score-access-link" id="score-access-history" href="#historial" data-i18n="pred\.access\.history">Mis participaciones y premios<\/a>/);
    expect(HTML["soccer-predictions.html"]).toMatch(/<h1 class="sr-only" id="score-title">URBANO Score<\/h1>/);
    expect(HTML["soccer-predictions.html"]).toMatch(/<div class="score-sports" role="group" aria-label="Deporte"/);
  });

  it("neither the Home nor the Score page offers a call to action to play — nothing says 'Jugar ahora' or 'Play now' — and the Home reaches the application only through the Score page", async () => {
    const everyPlayable = (document: Document) => Array.from(document.querySelectorAll("a, button, [role='button'], input[type='submit']")).filter((e) => /Jugar ahora|Play now/i.test(`${e.textContent} ${e.getAttribute("aria-label") ?? ""}`));
    for (const lang of ["es", "en"] as const) {
      const home = await open("index.html", lang);
      expect(everyPlayable(home.doc), `Home ${lang}`).toEqual([]);
      expect(home.doc.querySelector("#featured-action, #featured-play, .featured-play, .featured-cta")).toBeNull();
      const score = await open("score.html", lang);
      expect(everyPlayable(score.doc), `Score ${lang}`).toEqual([]);
    }
    const doc = (await open("index.html", "es")).doc;
    expect(Array.from(doc.querySelectorAll("a")).map((a) => a.getAttribute("href")).filter((h) => /soccer-predictions/.test(h ?? ""))).toEqual([]);
    expect(Array.from(doc.querySelectorAll("article.xp-score a")).map((a) => a.getAttribute("href"))).toEqual(["/score.html"]);
  });
});

describe("the name does not enable other sports or a multi-sport architecture", () => {
  it("no public text names or hints at another sport or at 'all sports', in either language", async () => {
    for (const page of Object.keys(HTML) as PageName[]) {
      for (const lang of ["es", "en"] as const) {
        const loaded = await open(page, lang);
        loaded.doc.querySelector(".score-sports")?.remove(); // the one place that names the sports still to come (below)
        expect(publicStrings(loaded.doc).filter((t) => OTHER_SPORTS.test(t)), `${page}/${lang}`).toEqual([]);
      }
    }
    for (const lang of ["es", "en"] as const) {
      const offenders = Object.entries(dictionary[lang]).filter(([key, value]) => /^(home|pred|profile)\./.test(key) && !key.startsWith("pred.sport.") && OTHER_SPORTS.test(value)).map(([key]) => key);
      expect(offenders, lang).toEqual([]);
    }
  });

  // Founder, 2026-12-14: the Score line-up shows a square per sport. Soccer is still the only one that can be chosen.
  it("the Score line-up names four sports and only soccer can be chosen; the Home and the Score page have no sport selector", async () => {
    for (const page of ["index.html", "score.html"] as const) {
      const loaded = await open(page, "es");
      expect(loaded.doc.querySelector("[data-sport], [name='sport'], #sport, .sport-tabs, .sport-filter, [aria-label*='deporte' i]")).toBeNull();
      expect(HTML[page]).not.toMatch(/data-sport|sport-tabs|sport-filter/);
    }
    for (const [lang, names, soon] of [["es", ["Fútbol", "Básquetbol", "Fútbol americano", "Béisbol"], "Próximamente"], ["en", ["Soccer", "Basketball", "American football", "Baseball"], "Coming soon"]] as const) {
      const loaded = await open("soccer-predictions.html", lang);
      const tiles = Array.from(loaded.doc.querySelectorAll(".score-sports button")) as HTMLButtonElement[];
      expect(tiles.map((b) => b.querySelector(".sport-name")!.textContent)).toEqual(names);
      expect(tiles.map((b) => b.disabled)).toEqual([false, true, true, true]);
      expect(tiles.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", null, null, null]);
      expect(tiles.map((b) => b.querySelector(".sport-soon")?.textContent ?? "")).toEqual(["", soon, soon, soon]);
      expect(loaded.doc.querySelectorAll("select")).toHaveLength(0);
    }
    expect(HTML["soccer-predictions.html"]).not.toMatch(/sportKey|sport_key/);
  });

  it("the scope sentence names soccer and basketball, and the other words of the Home and of the Score page that mention sport say soccer (or repeat the approved descriptor)", () => {
    for (const lang of ["es", "en"] as const) {
      const mentions = Object.entries(dictionary[lang]).filter(([key, value]) => /^(home|pred|profile|lp)\./.test(key) && !key.startsWith("pred.sport.") && /f[uú]tbol|soccer|deport|sport/i.test(value) && !/^pred\.(f\.|dim\.|geo\.)/.test(key));
      const keys = mentions.map(([key]) => key).sort();
      expect(keys, lang).toEqual(["home.hero.sub", "home.xp.score.desc", "home.xp.score.kicker", "lp.score.lead", "pred.descriptor", "pred.scope"].filter((k) => keys.includes(k)).sort());
      expect(keys, lang).toEqual(expect.arrayContaining(["pred.descriptor", "pred.scope", "home.xp.score.desc", "lp.score.lead"]));
      expect(dictionary[lang]["home.xp.score.desc"]).toMatch(/f[uú]tbol|soccer/i);
      expect(dictionary[lang]["lp.score.lead"]).toBe(`${dictionary[lang]["pred.descriptor"]}. ${dictionary[lang]["pred.scope"]}`);
      expect(dictionary[lang]["pred.scope"]).toMatch(lang === "es" ? /^Fútbol y básquetbol\.$/ : /^Soccer and basketball\.$/);
    }
  });
});

describe("what is identity, not text, kept its historical name", () => {
  it("the route and the file are unchanged, and every existing link to them still points there; /score.html is the Score page of the four experiences, not a rename (it holds no predictions code and links to the application)", () => {
    expect(existsSync(path.join(ROOT, "public/soccer-predictions.html"))).toBe(true);
    expect(existsSync(path.join(ROOT, "public/score.html"))).toBe(true);
    expect(HTML["score.html"]).not.toMatch(/\/api\/gaming\/predictions|UrbanoClubCrests|homeUpcoming/);
    expect(HTML["score.html"].match(/href="\/soccer-predictions\.html"/g)!).toHaveLength(1); // the lineup
    expect(HTML["score.html"].match(/href="\/soccer-predictions\.html#historial"/g)!).toHaveLength(1); // the past participations and prizes: the Score page's history
    expect(HTML["index.html"]).not.toContain("soccer-predictions"); // the Home leads to the Score page, which leads to the application
    expect(HTML["profile.html"]).toContain('edit.href = "/soccer-predictions.html"'); // the profile's link into the application is the edit link of a participation that can be changed (its general link was removed on purpose)
  });

  it("the API paths, the code and the persistence keep their historical names (nothing was renamed)", () => {
    expect(HTML["soccer-predictions.html"]).toContain("/api/gaming/predictions/matches");
    for (const dir of ["app/api/gaming/predictions", "lib/gaming/predictions", "supabase/migrations"]) expect(existsSync(path.join(ROOT, dir)), dir).toBe(true);
    expect(existsSync(path.join(ROOT, "lib/gaming/predictions/types.ts"))).toBe(true);
  });
});
