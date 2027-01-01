import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The public shell in Spanish and English: the Home page (public/index.html) and the public URBANO Score journey
 * (public/soccer-predictions.html), each parsed and run whole in jsdom with the REAL shipped language module and stubbed network and
 * sign-in. No network, no credentials, no real mail.
 *
 * Proves: Spanish first, never from the browser; the visible ES/EN selector and its persistence (and the page working without storage);
 * the header (logo link, selector, account group), the footer (Powered by TecnoMovi) and the internal navigation; honest cards (what is
 * informational stays informational, Level 33 has its one link, no other card gains a new operational link); Predictions' dynamic states, validations and
 * known server errors in both languages, translated IN PLACE so what a person typed survives a change of language; and that language never
 * changes data, API requests or the time-zone policy.
 *
 * Limits, stated plainly: jsdom does not lay a page out, so "no overflow at 375 px" is pinned here as CSS contract only and measured in a
 * real browser separately. The scan for English left on a Spanish page is a HEURISTIC (a list of unambiguous English function words in
 * what is visible); it can miss English that uses none of them, and it is not a proof of absence.
 */

const ROOT = process.cwd();
const INDEX_HTML = readFileSync(path.join(ROOT, "public/index.html"), "utf8");
const PRED_HTML = readFileSync(path.join(ROOT, "public/soccer-predictions.html"), "utf8");
const I18N_SOURCE = readFileSync(path.join(ROOT, "public/urbanoI18n.js"), "utf8");
const UPCOMING_DATA_SOURCE = readFileSync(path.join(ROOT, "public/homeUpcomingData.js"), "utf8");
const UPCOMING_SOURCE = readFileSync(path.join(ROOT, "public/homeUpcoming.js"), "utf8");
const MATCHES_URL = "/api/gaming/predictions/matches";

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const closers: Array<() => void> = [];
afterEach(() => { while (closers.length) closers.pop()!(); vi.restoreAllMocks(); });

interface StorageOpts { stored?: "es" | "en" | null; storage?: "ok" | "blocked"; now?: string }

/** The page's own clock, fixed at `iso` and ticking from there: the "Próximos partidos" list is real data that leaves the card as its matches
 *  pass, so the tests of the Home may not depend on today's date. */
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
const HOME_NOW = "2026-10-29T15:00:00Z"; // the day of the Founder's decisions: nothing in the list has started

function prepareWindow(window: any, opts: StorageOpts) {
  if (opts.now) fixClock(window, opts.now);
  if (opts.storage === "blocked") Object.defineProperty(window, "localStorage", { get() { throw new Error("storage blocked"); }, configurable: true });
  else if (opts.stored) window.localStorage.setItem("urbano.lang", opts.stored);
  // The browser says English; the page must ignore that.
  Object.defineProperty(window.navigator, "language", { value: "en-US", configurable: true });
  Object.defineProperty(window.navigator, "languages", { value: ["en-US"], configurable: true });
  window.eval(I18N_SOURCE); // jsdom does not load external scripts: the REAL shipped module is evaluated, as the script tag would
  window.eval(UPCOMING_DATA_SOURCE); // the "Próximos partidos" card's editorial list and logic, as its two script tags would load them
  window.eval(UPCOMING_SOURCE);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Heuristic: English function words that cannot be Spanish, looked for in everything a person can read or hear on the page.
// ---------------------------------------------------------------------------------------------------------------------------------
const ENGLISH_WORDS = /\b(the|and|your|you|you're|of|for|with|is|are|was|will|can|please|before|until|check|again|this|that|from|into|not|reload|sign|log|submit|update|loading|location|enable)\b/i;
function visibleStrings(doc: Document): string[] {
  const out: string[] = [];
  const walker = doc.createTreeWalker(doc.body, 4 /* SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = (n as Text).parentElement;
    if (!parent || ["SCRIPT", "STYLE", "NOSCRIPT"].includes(parent.tagName)) continue;
    const text = (n.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  for (const el of Array.from(doc.body.querySelectorAll("[aria-label],[placeholder],[title],[alt]"))) {
    for (const attr of ["aria-label", "placeholder", "title", "alt"]) { const v = el.getAttribute(attr); if (v) out.push(v); }
  }
  return out;
}
// A venue's own name is a proper noun, not a sentence: "The Pub by Beer Box" (and "The Pub" for short) is written in English and stays so in Spanish.
const PROPER_NAMES = /The Pub by Beer Box|The Pub/g;
const englishLeft = (doc: Document) => visibleStrings(doc).map((t) => t.replace(PROPER_NAMES, "")).filter((t) => ENGLISH_WORDS.test(t));

// ---------------------------------------------------------------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------------------------------------------------------------

/** A match the server would accept a participation for (an ENABLED activation of an ACTIVE venue with an AVAILABLE offer), three hours after the
 *  PAGE's clock, between two teams that are none of the announced ones. */
function hostileSafeMatch(over: Record<string, unknown> = {}) {
  return {
    matchId: "m1", competition: "Liga Nacional", cancelledAt: null, finalized: false, participationOpensAt: null,
    kickoffAt: new Date(Date.parse(HOME_NOW) + 3 * 3600_000).toISOString(),
    homeTeam: { name: "Alpha FC" }, awayTeam: { name: "Beta FC" },
    venueActivations: [{ enabled: true, venue: { active: true }, offer: { available: true } }],
    ...over,
  };
}

async function loadHome(opts: StorageOpts & { matches?: unknown[]; matchesAnswer?: () => Promise<unknown>; account?: boolean } = {}) {
  const attach: Array<{ button: any; status: any; options: any }> = [];
  const calls: Array<{ url: string; method: string }> = [];
  const dom = new JSDOM(INDEX_HTML, {
    url: "http://localhost/", runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(window) {
      const w = window as any;
      prepareWindow(w, { now: HOME_NOW, ...opts });
      w.UrbanoAuth = {
        attachSignInButton: (button: any, status: any, options: any) => { attach.push({ button, status, options }); },
        ...(opts.account ? { getState: async () => ({ status: "unauthenticated" }), onIdentityChange: async () => () => {}, onIdentityReset: async () => () => {}, onAuthStateChange: async () => () => {} } : {}),
      };
      w.fetch = async (url: string, init?: any) => {
        calls.push({ url: String(url), method: init?.method ?? "GET" });
        if (String(url) === MATCHES_URL) return opts.matchesAnswer ? opts.matchesAnswer() : { status: 200, json: async () => ({ matches: opts.matches ?? [] }) };
        return { status: 404, json: async () => ({}) };
      };
    },
  });
  closers.push(() => dom.window.close());
  const win = dom.window as any;
  const doc = win.document as Document;
  await tick();
  const card = (title: string) => Array.from(doc.querySelectorAll(".exp-card")).find((c) => c.querySelector("h3")?.textContent === title) as HTMLElement | undefined;
  const chips = () => Array.from(doc.querySelectorAll("#upcoming-list .upcoming-chip")).map((c) => c.textContent);
  return { win, doc, attach, calls, card, chips, text: (sel: string) => (doc.querySelector(sel)?.textContent ?? "").replace(/\s+/g, " ").trim() };
}
type HomePage = Awaited<ReturnType<typeof loadHome>>;

/** The Home pushes nobody into a flow: no element anywhere on the page says "Jugar ahora" / "Play now"; the links in its body are the four experiences'
 *  "Descubrí más" / "Discover more", the minigames open to play, a duel room, the past event and applying to organize; Organizer Access is a button with no
 *  address, and the other buttons show and hide what is already written. */
function expectNoCallToPlay(page: HomePage, label: string) {
  expect(visibleStrings(page.doc).filter((t) => /Jugar ahora|Play now/i.test(t)), label).toEqual([]);
  expect(Array.from(page.doc.querySelectorAll("main a[href]")).map((a) => a.getAttribute("href")), label).toEqual(["/score.html", "/trivia.html", "/voting.html", "/halloween-2026.html", "/poker.html", "/competitions.html#como-funciona", "/become-a-host.html", "/level33-info.html", "/sala.html?juego=papelitos", "/sala.html?juego=impostor", "/sala.html?juego=pizarrazo", "/sala.html?juego=confesiones", "/sala.html?juego=pura-paja", "/ajedrez.html", "/linea.html?juego=tictactoe", "/duelo.html", "/radar.html", "/linea.html?juego=cuatro", "/cruza.html", "/palabra.html", "/rutas.html", "/towers.html", "/sumazo.html", "/sudoku.html", "/tickets.html"]);
  expect(Array.from(page.doc.querySelectorAll("main a:not([href])")).map((a) => a.getAttribute("data-href")), label).toEqual([]);
  expect(Array.from(page.doc.querySelectorAll("main button")).map((b) => b.id || (b.classList.contains("past-toggle") ? "past" : b.className)), label).toEqual(["past", "comp-organizer", "btn btn-secondary", "btn btn-secondary", "tab-mini", "tab-duel", "tab-solo"]);
  expect(page.doc.querySelectorAll("main form, main input"), label).toHaveLength(0);
}

describe("Home — Spanish first, never from the browser", () => {
  it("opens in Spanish for a browser that says English: <html lang>, hero, navigation, the four experiences, the ways to play and the footer", async () => {
    const page = await loadHome();
    expect(page.doc.documentElement.lang).toBe("es");
    expect(page.text(".hero h1")).toBe("Jugá, predecí y competí con tu comunidad.");
    expect(page.text(".hero p")).toBe("Predicciones, trivia, poker, votaciones y más juegos para vivir juntos.");
    expect(Array.from(page.doc.querySelectorAll(".primary-nav a")).map((a) => a.textContent)).toEqual(["Inicio", "Experiencias", "Premios"]);
    expect(page.text("#featured-title")).toBe("Destacados");
    expect(Array.from(page.doc.querySelectorAll("article.xp .xp-title")).map((e) => e.textContent)).toEqual(["URBANO Score", "URBANO Trivia", "URBANO Voting", "URBANO Poker", "URBANO Tickets"]);
    expect(Array.from(page.doc.querySelectorAll("a.xp-cta")).map((a) => (a.textContent ?? "").replace(/\s+/g, " "))).toEqual([
      "Descubrí más: URBANO Score", "Descubrí más: URBANO Trivia", "Descubrí más: URBANO Voting", "Descubrí más: URBANO Poker", "Descubrí más: URBANO Competitions", "Descubrí más: URBANO Level 33", "Descubrí más: URBANO Tickets",
    ]);
    expect(page.text("#play-title")).toBe("URBANO Minigames");
    expect(page.text(".past-toggle")).toBe("Ver eventos anteriores");
    expect(page.text(".comp p")).toBe("Torneos de tu comunidad: equipos, partidos y resultados.");
    expect(page.text("#halloween-history .xf-label")).toBe("Evento finalizado");
    expect(page.text("#halloween-history .xf-title")).toBe("Halloween 2026");
    expect(page.text("#halloween-history a")).toBe("Ver el evento");
    expect(page.doc.querySelector("#halloween-history a")!.getAttribute("href")).toBe("/halloween-2026.html");
    expect(page.doc.querySelector("[data-feat]")).toBeNull();
    expect(page.text("#featured-teams-label")).toBe("Equipos que podrían aparecer en URBANO Score");
    expect(page.doc.querySelectorAll("article.xp-score ul.ten-crests > li.crest-chip")).toHaveLength(10);
    expect(page.text("article.xp-score .featured-legal")).toBe("Los escudos solo identifican a los equipos. URBANO no está afiliado a estos clubes ni a las ligas o competiciones que se nombran, ni cuenta con su patrocinio o respaldo.");
    expectNoCallToPlay(page, "es");
    expect(page.text("footer")).toContain("URBANO Gaming, parte de URBANO");
  });

  it("the Spanish page leaves no English behind (heuristic scan of everything visible, cards included)", async () => {
    const page = await loadHome();
    expect(englishLeft(page.doc)).toEqual([]);
  });
});

describe("Home — the visible, accessible, remembered ES / EN selector", () => {
  it("each of its two places (the computer header's list and the menu) is a labelled group of two real buttons named by their own language; Spanish is pressed; both are in the tab order", async () => {
    const page = await loadHome();
    const groups = Array.from(page.doc.querySelectorAll(".lang-switch"));
    expect(groups.map((g) => g.className)).toEqual(["lang-menu lang-switch", "menu-lang lang-switch"]);
    for (const group of groups) {
      expect(group.getAttribute("role"), group.className).toBe("group");
      expect(group.getAttribute("aria-label"), group.className).toBe("Idioma");
      const buttons = Array.from(group.querySelectorAll("button[data-lang]")) as HTMLButtonElement[];
      expect(buttons.map((b) => [b.textContent, b.getAttribute("data-lang"), b.getAttribute("lang"), b.getAttribute("aria-pressed"), b.type, b.tabIndex]), group.className).toEqual([
        ["Español", "es", "es", "true", "button", 0], ["English", "en", "en", "false", "button", 0],
      ]);
      // the visible word is the button's name: no label that says something else
      expect(buttons.some((b) => b.hasAttribute("aria-label")), group.className).toBe(false);
    }
    const trigger = page.doc.querySelector(".lang-trigger")!;
    expect(trigger.textContent).toBe("Idioma: ES");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("choosing English changes the page, the pressed state, <html lang> and the saved choice, and the four panels are redrawn in English", async () => {
    const page = await loadHome();
    (page.doc.querySelector('[data-lang="en"]') as HTMLElement).click();
    expect(page.doc.documentElement.lang).toBe("en");
    expect(page.win.localStorage.getItem("urbano.lang")).toBe("en");
    expect(page.text(".hero h1")).toBe("Play, predict, and compete with your community.");
    expect(page.text(".hero p")).toBe("Predictions, trivia, poker, voting and more games to enjoy together.");
    for (const button of page.doc.querySelectorAll("[data-lang]")) expect(button.getAttribute("aria-pressed")).toBe(String(button.getAttribute("data-lang") === "en"));
    expect(page.text(".lang-trigger")).toBe("Language: EN");
    expect(page.text("#featured-title")).toBe("Featured");
    expect(Array.from(page.doc.querySelectorAll("article.xp .xp-title")).map((e) => e.textContent)).toEqual(["URBANO Score", "URBANO Trivia", "URBANO Voting", "URBANO Poker", "URBANO Tickets"]);
    expect(Array.from(page.doc.querySelectorAll("a.xp-cta")).map((a) => (a.textContent ?? "").replace(/\s+/g, " "))).toEqual([
      "Discover more: URBANO Score", "Discover more: URBANO Trivia", "Discover more: URBANO Voting", "Discover more: URBANO Poker", "Discover more: URBANO Competitions", "Discover more: URBANO Level 33", "Discover more: URBANO Tickets",
    ]);
    expect(page.text("#play-title")).toBe("URBANO Minigames");
    expect(page.text(".past-toggle")).toBe("View past events");
    expect(page.text(".comp p")).toBe("Your community's tournaments: teams, matches and results.");
    expect(page.text("#halloween-history .xf-label")).toBe("Event ended");
    expect(page.text("#halloween-history .xf-title")).toBe("Halloween 2026");
    expect(page.text("#halloween-history a")).toBe("View the event");
    expect(page.doc.querySelector("[data-feat]")).toBeNull();
    expect(page.text("#featured-teams-label")).toBe("Teams that may appear in URBANO Score");
    expect(page.text("article.xp-score .featured-legal")).toBe("Crests only identify the teams. URBANO is not affiliated with, sponsored by or endorsed by these clubs or by the leagues and competitions named here.");
    expectNoCallToPlay(page, "en");
    expect(page.text("footer")).toContain("URBANO Gaming, a part of URBANO");
  });

  it("a saved choice is honoured on the next visit; without storage the page opens in Spanish and switching still works", async () => {
    const saved = await loadHome({ stored: "en" });
    expect(saved.doc.documentElement.lang).toBe("en");
    expect(saved.text(".hero h1")).toBe("Play, predict, and compete with your community.");
    const blocked = await loadHome({ storage: "blocked" });
    expect(blocked.doc.documentElement.lang).toBe("es");
    (blocked.doc.querySelector('[data-lang="en"]') as HTMLElement).click();
    expect(blocked.text(".hero h1")).toBe("Play, predict, and compete with your community.");
  });
});

describe("Home — header and footer", () => {
  it("the URBANO mark and wordmark are one link to https://urbanohn.com/; the Gaming badge is a separate link back to this application", async () => {
    const page = await loadHome();
    const logo = page.doc.querySelector("a.brand-link") as HTMLAnchorElement;
    expect(logo.getAttribute("href")).toBe("https://www.urbanohn.com/");
    expect(logo.getAttribute("rel")).toContain("noopener");
    expect(logo.querySelector("img.brand-logo")!.getAttribute("alt")).toBe("URBANO");
    expect(logo.querySelector(".brand-mark, .brand-word")).toBeNull();
    expect(logo.getAttribute("aria-label")).toBe("URBANO — ir a urbanohn.com");
    const badge = page.doc.querySelector("a.brand-badge") as HTMLAnchorElement;
    expect(badge.getAttribute("href")).toBe("/");
    expect(badge.textContent).toBe("Gaming");
    expect(logo.contains(badge)).toBe(false); // links are never nested
  });

  it("the footer reads Powered by TecnoMovi, and TecnoMovi (only) links to https://www.tecnomovi.com/", async () => {
    const page = await loadHome();
    const footer = page.doc.querySelector("footer")!;
    expect(footer.textContent!.replace(/\s+/g, " ")).toContain("Powered by TecnoMovi");
    const links = Array.from(footer.querySelectorAll("a"));
    // Founder-confirmed destinations, not guessed social accounts or contact details.
    const outside = links.filter((a) => /^https?:/.test(a.getAttribute("href") ?? ""));
    expect(outside.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["URBANO", "https://www.urbanohn.com/"], ["", "https://www.instagram.com/realurbanohn/"], ["TecnoMovi", "https://www.tecnomovi.com/"]]);
    expect(links.filter((a) => !outside.includes(a)).map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Contactanos", "mailto:info@urbanohn.com"], ["Términos y condiciones", "/legal.html"]]);
    expect(footer.querySelector('.footer-instagram')!.getAttribute('aria-label')).toBe('Instagram: @realurbanohn');
    expect(footer.querySelector('.footer-instagram svg')).not.toBeNull();
    expect(footer.querySelector('.footer-rights em')!.textContent).toBe('Todos los derechos reservados.');
    expect(footer.querySelector('.footer-bottom a[href="/legal.html"]')).toBeNull();
    expect(footer.querySelector('.footer-powered img')!.getAttribute('src')).toBe('/assets/brand/tecnomovi.svg');
    expect(footer.textContent).toContain('Contactanos');
    expect(outside[0].getAttribute("rel")).toContain("noopener");
    // The footer line is not translated: it is a name, the same in both languages.
    (page.doc.querySelector('[data-lang="en"]') as HTMLElement).click();
    expect(footer.textContent!.replace(/\s+/g, " ")).toContain("Powered by TecnoMovi");
    expect(footer.textContent).toContain('Contact us');
    expect(footer.querySelector('.footer-rights em')!.textContent).toBe('All rights reserved.');
  });

  it("the header row holds the menu button, the brand, the navigation, the language and 'Entrar' of a computer, and the account button of a phone; the shared component is handed only its anchor and the status line, once", async () => {
    const page = await loadHome();
    const header = page.doc.querySelector("header.shell-header")!;
    const row = header.querySelector(".header-row")!;
    expect(header.firstElementChild).toBe(row);
    expect(Array.from(row.children).map((c) => c.classList[c.classList.length - 1])).toEqual(["menu-btn", "brand", "primary-nav", "header-tools", "account-btn"]);
    // the module draws its panel beside its own button and places it against that button's box: the box is outside the row (which goes inert
    // while the menu or the sheet is open) and is never hidden; the button itself is not shown, the header's own controls open the panel
    const anchor = header.querySelector(".auth-anchor")!;
    expect(anchor.closest("[hidden]")).toBeNull();
    expect(row.contains(anchor)).toBe(false);
    expect((page.doc.getElementById("btn-signin") as HTMLButtonElement).hidden).toBe(true);
    expect(anchor.contains(page.doc.getElementById("btn-signin"))).toBe(true);
    expect(page.attach).toHaveLength(1);
    expect(page.attach[0].button).toBe(page.doc.getElementById("btn-signin"));
    expect(page.attach[0].status).toBe(page.doc.getElementById("signin-status"));
    expect(page.attach[0].options).toBeUndefined();
    // a client that cannot say who is here shows no account control at all (as the old button stayed invisible until it knew)
    expect(Array.from(page.doc.querySelectorAll("[data-account-open], [data-account-block]")).every((e) => (e as HTMLElement).hidden)).toBe(true);
  });

  it("keyboard order through the header follows what is on screen (the phone's three, then the computer's), and the primary navigation is labelled", async () => {
    const page = await loadHome({ account: true });
    const named = (e: Element) => {
      const label = e.getAttribute("aria-label");
      if (label) return label;
      const copy = e.cloneNode(true) as Element;
      copy.querySelectorAll("[hidden]").forEach((hidden) => hidden.remove());
      return copy.textContent;
    };
    const focusable = Array.from(page.doc.querySelectorAll("header a[href], header button")).filter((e) => !e.closest("[hidden]"));
    expect(focusable.map(named)).toEqual([
      "Menú", "URBANO — ir a urbanohn.com", "URBANO Gaming — inicio", "Inicio", "Experiencias", "Premios", "Idioma: ES", "Entrar", "Iniciar sesión o crear cuenta",
    ]);
    expect(page.doc.querySelector("nav.primary-nav")!.getAttribute("aria-label")).toBe("Navegación principal");
    expect(page.doc.querySelector('nav a[aria-current="page"]')!.textContent).toBe("Inicio");
  });

  it("the internal navigation still reaches the same places", async () => {
    const page = await loadHome();
    expect(Array.from(page.doc.querySelectorAll(".primary-nav a")).map((a) => a.getAttribute("href"))).toEqual(["/", "/#experiences", "/rewards.html"]);
  });
});

describe("Home — honest panels", () => {
  it("the Founder's order; every experience card is informational: its one control is the link to its own page (Voting also opens its past event), and nothing on a card is a status that promises availability (the Tickets card alone says it is coming)", async () => {
    const page = await loadHome();
    const panels = Array.from(page.doc.querySelectorAll("article.xp"));
    expect(panels.map((c) => c.querySelector(".xp-title")!.textContent)).toEqual(["URBANO Score", "URBANO Trivia", "URBANO Voting", "URBANO Poker", "URBANO Tickets"]);
    for (const panel of panels) {
      const voting = panel.classList.contains("xp-voting");
      expect(Array.from(panel.querySelectorAll("a")).filter((a) => !a.closest("#history")), panel.className).toHaveLength(1);
      expect(Array.from(panel.querySelectorAll("button")).map((b) => b.classList.contains("past-toggle")), panel.className).toEqual(voting ? [true] : []);
      expect(panel.querySelector("form, input, select, [tabindex]"), panel.className).toBeNull();
      expect(panel.querySelector(".status-pill"), panel.className).toBeNull();
      // Screen audit of 2026-12-30: ticket sales are not open, and the Tickets card says so with one chip.
      const soon = panel.querySelector(".tickets-soon");
      expect(soon?.textContent, panel.className).toBe(panel.classList.contains("tickets-card") ? "Próximamente" : undefined);
      expect(panel.textContent!.replace(soon?.textContent ?? "", ""), panel.className).not.toMatch(/Playtest|Próximamente|Coming soon/i);
    }
    // In the VS tab the two are «Math» (its button opens a duel of arithmetic) and «Quiz»; neither is called a duel in English.
    expect(visibleStrings(page.doc).join(" ")).not.toMatch(/\bDuel\b/);
    expect(page.doc.querySelector('a[href*="quiz"], a[href*="community-voting"]')).toBeNull();
    // Competitions: how it works and applying have an address (applying sits inside the organizer's answer, hidden); Organizer Access has none
    expect(Array.from(page.doc.querySelectorAll('a[href*="competitions"], a[href*="become-a-host"]')).map((a) => a.getAttribute("href"))).toEqual(["/competitions.html#como-funciona", "/become-a-host.html"]);
  });

  it("Rutas is discoverable after its launch check; Race is off the Home (Founder, 2026-12-26: not a game for a duel); Pulse stays hidden; the games linked directly are the minigames of the room (Papelitos, Founder 2026-12-08; Impostor and Pizarrazo, 2026-12-13; Confesiones and Pura Paja, 2026-12-22; Sumazo is a solo game, 2026-12-28) and URBANO Towers (Founder, 2026-12-07), each once; Towers says it is only in English", async () => {
    const page = await loadHome();
    expect(page.doc.querySelector('a[href*="pulse"]')).toBeNull();
    expect(page.doc.querySelectorAll('a[href="/rutas.html"]')).toHaveLength(1);
    expect(page.doc.querySelector('a[href="/race.html"]')).toBeNull();
    expect(INDEX_HTML).not.toMatch(/pulse/i);
    const towers = page.doc.querySelectorAll('a[href*="towers"]');
    expect(towers).toHaveLength(1);
    expect(towers[0].getAttribute("href")).toBe("/towers.html");
    expect(towers[0].getAttribute("aria-describedby")).toBeNull(); // Towers speaks Spanish too
    expect(towers[0].closest("article.xp")).toBeNull(); // not one of the four experiences
    const room = page.doc.querySelectorAll('a[href*="sala"]');
    expect(Array.from(room).map((a) => a.getAttribute("href"))).toEqual(["/sala.html?juego=papelitos", "/sala.html?juego=impostor", "/sala.html?juego=pizarrazo", "/sala.html?juego=confesiones", "/sala.html?juego=pura-paja"]);
    expect(room[0].closest("#panel-mini .game")).not.toBeNull();
  });

  it("Level 33 shows «Descubrí más» like the other cards and opens its own presentation page, in both languages; URBANO Score is still a panel of its own (Founder, 2026-12-20)", async () => {
    const page = await loadHome();
    const card = page.doc.querySelector("article.l33")!;
    const links = card.querySelectorAll("a, button");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/level33-info.html");
    expect(links[0].textContent).toContain("Descubrí más");
    expect(Array.from(page.doc.querySelectorAll("article.xp")).map((c) => c.textContent).join(" ")).not.toMatch(/Level\s*33/i);
    (page.doc.querySelector('[data-lang="en"]') as HTMLElement).click();
    expect(links[0].textContent).toContain("Discover more");
    expect(card.querySelector(".l33-title")!.textContent).toBe("URBANO Level 33");
    expect(page.doc.querySelector("article.xp-score .xp-title")!.textContent).toBe("URBANO Score");
  });

  it("the Home page's own code requests nothing from the application: no matches list (the one request of the featured card is made by /featuredContest.js, and is tested in experienceHome.test.ts; the two questions of the Competitions doors are made by their own readers, in homeCompetitionsEntries.test.ts)", async () => {
    const page = await loadHome();
    await tick(60);
    expect(page.calls).toEqual([]);
  });
});

describe("the shared header of the experience pages — the layout contract for phones and tablets (CSS pinned here; the Home carries its own header styles, covered by homeRedesign.test.ts)", () => {
  const css = readFileSync(path.join(ROOT, "public/experience.css"), "utf8"); // the shell rules moved, unchanged, from the Home's own <style> into the stylesheet the five pages share
  const rule = (selector: string) => {
    const m = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
    return m ? m[1] : "";
  };

  it("the selector buttons are 44 px touch targets; the header wraps and its tools never exceed it; the name truncates, Sign out never wraps", () => {
    expect(rule(".lang-switch button")).toMatch(/min-height:\s*44px/);
    expect(rule(".lang-switch button")).toMatch(/min-width:\s*44px/);
    expect(rule(".header-tools")).toMatch(/max-width:\s*100%/);
    expect(rule(".account-group")).toMatch(/justify-content:\s*flex-end/);
    expect(rule(".account-group")).toMatch(/min-width:\s*0/);
    expect(rule(".signin-btn")).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule(".account-group [data-urbano-signout]")).toMatch(/white-space:\s*nowrap/);
  });

  it("on phones the account group gets its own full-width row (right-aligned) so a real name has room; the brand and selector share row 1", () => {
    const start = css.indexOf("@media (max-width: 640px)");
    const phone = css.slice(start, css.indexOf("@media (max-width: 374px)"));
    expect(phone).toMatch(/\.header-tools\s*\{[^}]*display:\s*contents/);
    expect(phone).toMatch(/\.lang-switch\s*\{[^}]*margin-left:\s*auto/);
    expect(phone).toMatch(/\.account-group\s*\{[^}]*flex:\s*1 1 100%/);
    expect(rule(".account-group")).toMatch(/justify-content:\s*flex-end/);
    for (const file of ["public/soccer-predictions.html", "public/profile.html"]) {
      const other = readFileSync(path.join(ROOT, file), "utf8");
      expect(other, file).toMatch(/\.header-tools\s*\{\s*display:\s*contents;\s*\}/);
      expect(other, file).toMatch(/\.account-group\s*\{\s*flex:\s*1 1 100%;\s*\}/);
    }
  });

  it("every interactive control shows a visible keyboard focus", () => {
    expect(css).toMatch(/\.lang-switch button:focus-visible/);
    expect(css).toMatch(/\.brand-link:focus-visible/);
    expect(css).toMatch(/footer a:focus-visible/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Public URBANO Score journey (historically "Soccer Predictions": the route and the file keep that name)
// ---------------------------------------------------------------------------------------------------------------------------------

interface PredOpts extends StorageOpts {
  authenticated?: boolean | "incomplete";
  match?: Record<string, unknown>;
  mine?: Record<string, unknown>;
  position?: { latitude: number; longitude: number; accuracy: number } | null;
  predict?: { status: number; json: unknown };
  matchesFail?: boolean;
  noMatches?: boolean;
  /** Replaces the answer of the public matches list (an error status, a body without the list…). */
  answerMatches?: () => Promise<unknown>;
  /** The device's distance from UTC in minutes, as the page reads it (Honduras is 360), whatever zone this machine is in. */
  offset?: number;
}

function predMatch(over: Record<string, unknown> = {}) {
  return {
    matchId: "m1", competition: "Liga Nacional", kickoffAt: new Date(Date.now() + 5 * 3600_000).toISOString(), cancelledAt: null, finalized: false,
    homeTeam: { teamId: "ta", name: "Alpha FC", players: [{ playerId: "p1", name: "Ana Díaz" }, { playerId: "p2", name: "Bob Stone" }] },
    awayTeam: { teamId: "tb", name: "Beta FC", players: [{ playerId: "p3", name: "Cleo Park" }] },
    venueActivations: [{
      venueActivationId: "act-1", enabled: true,
      venue: { venueId: "v1", name: "Beer Box", latitude: 14.07, longitude: -87.19, radiusMeters: 150, active: true },
      prizeTiers: [{ prizeTierId: "tier-2", correctDimensionCount: 2, prizeLabel: "Pitcher gratis" }],
    }],
    ...over,
  };
}

async function loadPredictions(opts: PredOpts = {}) {
  const posts: Array<{ url: string; body: any }> = [];
  const matches = opts.noMatches ? [] : [predMatch(opts.match)];
  const identity = opts.authenticated === false ? { status: "unauthenticated" } : opts.authenticated === "incomplete" ? { status: "profile_incomplete" } : { status: "authenticated", email: "m@example.com", gamingMemberId: "m-1", displayName: "Member" };
  const attach: Array<{ button: any; status: any; options: any }> = [];
  const dom = new JSDOM(PRED_HTML, {
    url: "http://localhost/soccer-predictions.html", runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(window) {
      const w = window as any;
      prepareWindow(w, opts);
      if (opts.offset !== undefined) w.Date.prototype.getTimezoneOffset = () => opts.offset;
      const position = opts.position === undefined ? { latitude: 14.07, longitude: -87.19, accuracy: 8 } : opts.position;
      Object.defineProperty(w.navigator, "geolocation", {
        configurable: true,
        value: { getCurrentPosition: (ok: (p: unknown) => void, fail: () => void) => (position ? ok({ coords: { latitude: position.latitude, longitude: position.longitude, accuracy: position.accuracy } }) : fail()) },
      });
      w.UrbanoAuth = {
        attachSignInButton: (button: any, status: any, options: any) => { attach.push({ button, status, options }); },
        getState: async () => identity,
        getAccessToken: async () => "stub-token",
        onAuthStateChange: async () => () => {},
        onIdentityChange: async () => () => {},
        openSignIn: () => true,
        consumeIntent: () => null,
      };
      w.fetch = async (url: string, init?: any) => {
        const target = String(url);
        if (init?.method === "POST") {
          posts.push({ url: target, body: JSON.parse(init.body) });
          const out = opts.predict ?? { status: 201, json: { prediction: { predictionId: "pr1" } } };
          return { status: out.status, json: async () => out.json };
        }
        if (target === "/api/gaming/predictions/matches") {
          if (opts.matchesFail) throw new TypeError("network");
          if (opts.answerMatches) return opts.answerMatches();
          return { status: 200, json: async () => ({ matches: JSON.parse(JSON.stringify(matches)) }) };
        }
        if (target.endsWith("/mine")) return { status: 200, json: async () => JSON.parse(JSON.stringify(opts.mine ?? {})) };
        return { status: 404, json: async () => ({}) };
      };
    },
  });
  closers.push(() => dom.window.close());
  const win = dom.window as any;
  const doc = win.document as Document;
  const drawn = () => !!doc.querySelector("#content .card, #content .empty-state:not([data-i18n='pred.loading'])") && !doc.querySelector("[data-card-loading]");
  for (let i = 0; i < 100 && !drawn(); i += 1) await tick(5);
  await tick(20);
  const q = (sel: string) => doc.querySelector(sel) as HTMLElement | null;
  const text = (sel: string) => (q(sel)?.textContent ?? "").replace(/\s+/g, " ").trim();
  const en = () => (q('[data-lang="en"]') as HTMLElement).click();
  const es = () => (q('[data-lang="es"]') as HTMLElement).click();
  return { win, doc, q, text, en, es, posts, attach };
}

describe("Predictions — Spanish first, header, footer and navigation", () => {
  it("opens in Spanish; <html lang>, title, navigation, back link, footer", async () => {
    const page = await loadPredictions({ authenticated: false });
    expect(page.doc.documentElement.lang).toBe("es");
    expect(page.doc.title).toBe("URBANO Score — URBANO Gaming");
    expect(page.doc.querySelector(".primary-nav")).toBeNull(); // Founder, 2026-12-14: no tabs here, the menu and the way back are enough
    expect(page.text(".back-link")).toBe("← Volver al inicio");
    expect(page.q(".back-link")!.getAttribute("href")).toBe("/");
    expect(page.doc.querySelector("a.brand-link")!.getAttribute("href")).toBe("https://urbanohn.com/");
    expect(page.doc.querySelector('footer a[href^="https://"]')!.getAttribute("href")).toBe("https://www.tecnomovi.com/");
    expect(page.doc.querySelector('footer a[href="/legal.html"]')).not.toBeNull();
    expect(page.text("footer")).toContain("Powered by TecnoMovi");
    expect(page.attach[0].options.accountLink).toBe(page.doc.getElementById("account-link"));
    expect(Array.from(page.doc.querySelectorAll(".lang-switch button")).map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
  });

  it("the selector works and is remembered here too", async () => {
    const page = await loadPredictions({ authenticated: false });
    page.en();
    expect(page.doc.documentElement.lang).toBe("en");
    expect(page.win.localStorage.getItem("urbano.lang")).toBe("en");
    expect(page.text(".back-link")).toBe("← Back to home");
    const saved = await loadPredictions({ authenticated: false, stored: "en" });
    expect(saved.text(".back-link")).toBe("← Back to home");
    const blocked = await loadPredictions({ authenticated: false, storage: "blocked" });
    expect(blocked.text(".back-link")).toBe("← Volver al inicio");
  });
});

describe("Predictions — the fixtures, the shortlist and the history, in both languages", () => {
  const LISTED_IDS = Array.from(UPCOMING_DATA_SOURCE.matchAll(/\{"id": "([A-Z0-9-]+)"/g), (m) => m[1]!);
  // the page's clock is fixed (the announced matches leave the list as they pass), and the server's one match starts five hours after it
  const options = { now: HOME_NOW, match: { kickoffAt: new Date(Date.parse(HOME_NOW) + 5 * 3600_000).toISOString() } };

  it("Spanish first: Cartelera, Próximos partidos with its note, Historial; the shortlist lists every announced match, by month, as coming soon and every word of it follows the language", async () => {
    const page = await loadPredictions(options);
    expect(page.text("#cartelera-title")).toBe("Cartelera");
    expect(page.text("#lineup-upcoming h3")).toBe("Próximos partidos");
    expect(page.text("#lineup-upcoming .score-section-intro")).toBe("Por ahora no están abiertos para participar. Fechas y horarios informativos: pueden cambiar. Hora de Honduras.");
    expect((page.q("#lineup-upcoming") as HTMLElement).hidden).toBe(false);
    expect(page.text("#historial-title")).toBe("Historial");
    // which ones, not only how many: every entry of the data file, in its order (at this date none has passed), under the two months to come
    expect(Array.from(page.doc.querySelectorAll("#score-upcoming .upcoming-item")).map((li) => li.getAttribute("data-match"))).toEqual(LISTED_IDS);
    expect(Array.from(page.doc.querySelectorAll("#score-upcoming .upcoming-month h4")).map((h) => h.textContent)).toEqual(["Noviembre 2026", "Diciembre 2026", "Enero 2027"]);
    expect(Array.from(page.doc.querySelectorAll("#score-upcoming .upcoming-chip")).map((c) => c.textContent)).toEqual([]);
    expect(page.text("#lineup-upcoming .upcoming-soon")).toBe("Próximamente");
    expect(page.q("#score-upcoming")!.getAttribute("aria-label")).toBe("Lista de próximos partidos");
    expect(page.text("#score-access-history")).toBe("Mis participaciones y premios");
  });

  it("English: the lineup is 'Fixtures', its shortlist 'Upcoming matches' with the English note, the chips say 'Coming soon', the history is 'History' — all redrawn in place by the selector", async () => {
    const page = await loadPredictions(options);
    const list = page.q("#score-upcoming")!;
    const heading = page.q("#cartelera-title")!;
    page.en();
    expect(page.text("#cartelera-title")).toBe("Fixtures");
    expect(page.q("#cartelera-title")).toBe(heading); // translated in place, not rebuilt
    expect(page.text("#lineup-upcoming h3")).toBe("Upcoming matches");
    expect(page.text("#lineup-upcoming .score-section-intro")).toBe("They are not open for participation for now. Dates and times are informational and may change. Honduras time.");
    expect(page.text("#historial-title")).toBe("History");
    expect(page.text("#historial .score-section-intro")).toBe("Finished matches, with your participation and your prizes.");
    expect(page.q("#score-upcoming")).toBe(list);
    expect(Array.from(page.doc.querySelectorAll("#score-upcoming .upcoming-chip")).map((c) => c.textContent)).toEqual([]);
    expect(page.text("#lineup-upcoming .upcoming-soon")).toBe("Coming soon");
    // a round without an official date reads in the English order, like every other row
    expect(page.q('#score-upcoming li[data-match="DE26-062"]')!.closest(".upcoming-day")!.querySelector(".upcoming-date")!.textContent).toBe("Round of Jan 10 · date and time to be confirmed");
    expect(Array.from(page.doc.querySelectorAll("#score-upcoming .upcoming-month h4")).map((h) => h.textContent)).toEqual(["November 2026", "December 2026", "January 2027"]);
    expect(page.q("#score-upcoming")!.getAttribute("aria-label")).toBe("List of upcoming matches");
    expect(page.text("#score-access-history")).toBe("My participations and prizes");
    expect(page.doc.querySelector(".score-access-note")).toBeNull();
    // and a page opened in English draws the same
    const saved = await loadPredictions({ ...options, stored: "en" });
    expect(saved.text("#cartelera-title")).toBe("Fixtures");
    expect(saved.text("#lineup-upcoming h3")).toBe("Upcoming matches");
    expect(saved.text("#historial-title")).toBe("History");
    // no Spanish word of the old design is left in the English page's lineup and shortlist
    expect(saved.text("#cartelera")).not.toMatch(/Cartelera|Preselección|Próximamente|Próximos|preselección/);
  });

  it("the shortlist is announced as a list; the access arrow is decoration (CSS content with an empty alternative text) and never part of the link's name; the crests note closes every drawing, in the language chosen", async () => {
    const page = await loadPredictions(options);
    expect(page.q("#score-upcoming")!.tagName).toBe("UL");
    expect(page.q("#score-upcoming")!.getAttribute("role")).toBe("list");
    expect(page.q("#score-access-history")!.textContent).not.toMatch(/→/);
    expect(PRED_HTML).toMatch(/\.score-access-link::after\s*\{[^}]*content:\s*"→";\s*content:\s*"→"\s*\/\s*"";/);
    const lastOfContent = () => page.q("#content")!.lastElementChild as HTMLElement;
    expect([lastOfContent().tagName, lastOfContent().className]).toEqual(["P", "score-crests-note"]);
    expect(lastOfContent().textContent).toBe("Los escudos solo identifican a los equipos. URBANO no está afiliado a estos clubes ni a las ligas o competiciones que se nombran, ni cuenta con su patrocinio o respaldo.");
    page.en();
    expect(lastOfContent().textContent).toBe("Crests only identify the teams. URBANO is not affiliated with, sponsored by or endorsed by these clubs or by the leagues and competitions named here.");
  });

  it("an unreadable list is a load failure, not an empty one: no 'no matches yet', no 'no finished matches yet' and no shortlist is drawn from a list nobody read, and the usual error is shown in the chosen language", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: Array<[string, () => Promise<unknown>]> = [
      ["HTTP 500", async () => ({ status: 500, json: async () => ({ matches: [] }) })],
      ["no list in the answer", async () => ({ status: 200, json: async () => ({ error: "x" }) })],
    ];
    for (const [name, answer] of failing) {
      const page = await loadPredictions({ ...options, authenticated: false, answerMatches: answer });
      expect(page.text("#cartelera .load-error .msg"), name).toBe("No pudimos cargar los partidos. Intentá de nuevo.");
      expect(page.text("#historial .load-error .msg"), name).toBe("No pudimos cargar tu historial de participaciones y premios. Intentá de nuevo.");
      expect(page.text("#cartelera [data-retry]"), name).toBe("Reintentar");
      page.en();
      expect(page.text("#cartelera .load-error .msg"), name).toBe("Couldn't load the matches. Try again.");
      expect(page.text("#historial .load-error .msg"), name).toBe("Couldn't load your history of participations and prizes. Try again.");
      expect(page.text("#historial [data-retry]"), name).toBe("Try again");
      expect(page.text("#content"), name).not.toMatch(/Todavía no hay|There are no finished|No matches are open|Preselección|Shortlisted|Próximamente|Coming soon/); // nothing says that there are no matches or no history
      expect(page.doc.querySelector("#score-upcoming, #lineup-upcoming, .score-crests-note, .empty-state"), name).toBeNull();
    }
  });
});

describe("Predictions — signed out and unfinished account", () => {
  it("signed out: the Spanish prompt and action, translated IN PLACE when the language changes (the same button, not a new one)", async () => {
    const page = await loadPredictions({ authenticated: false });
    const button = page.q("[data-login-cta]")!;
    expect(button.textContent).toBe("Iniciar sesión o crear cuenta");
    expect(page.text("#content .msg")).toBe("Iniciá sesión o creá una cuenta para hacer tu predicción.");
    page.en();
    expect(page.q("[data-login-cta]")).toBe(button);
    expect(button.textContent).toBe("Log in or create account");
    expect(page.text("#content .msg")).toBe("Log in or create an account to make your prediction.");
  });

  it("an unfinished account gets the 'one more step' wording", async () => {
    const page = await loadPredictions({ authenticated: "incomplete" });
    expect(page.q("[data-login-cta]")!.textContent).toBe("Terminá de crear tu cuenta");
    expect(page.text("#content .msg")).toContain("Un paso más");
  });

  it("empty and failed states are in the chosen language", async () => {
    const empty = await loadPredictions({ authenticated: false, noMatches: true });
    expect(empty.text("#content .empty-state")).toBe("Todavía no hay partidos abiertos para predicciones — volvé pronto.");
    empty.en();
    expect(empty.text("#content .empty-state")).toBe("No matches are open for prediction yet — check back soon.");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await loadPredictions({ authenticated: false, matchesFail: true });
    expect(failed.text("#cartelera .load-error .msg")).toBe("No pudimos cargar los partidos. Intentá de nuevo.");
    failed.en();
    expect(failed.text("#cartelera .load-error .msg")).toBe("Couldn't load the matches. Try again.");
  });
});

describe("Predictions — the open form", () => {
  it("every label, option, placeholder, hint and button is Spanish; names (teams, players, venue, competition) are untouched data", async () => {
    const page = await loadPredictions();
    const labels = Array.from(page.doc.querySelectorAll("form label")).map((l) => l.textContent);
    expect(labels).toEqual(["Sede", "Marcador exacto", "¿Quién va a marcar?", "¿En qué minuto se marcará algún gol?", "¿Quién marca primero?"]);
    expect(page.text("form select option[value='']")).toBe("Sin goleador / Sin gol");
    expect((page.q('input[id^="goal-minute-regulation"]') as HTMLInputElement).placeholder).toBe("Sin gol — dejalo en blanco");
    expect((page.q('input[id^="goal-minute-stoppage"]') as HTMLInputElement).placeholder).toBe("agregado");
    expect(page.text('[id^="goal-minute-hint"]')).toBe("El tiempo agregado solo aplica en el minuto 45 o 90.");
    expect(Array.from(page.doc.querySelectorAll(".team-toggle")).map((b) => b.textContent)).toEqual(["Alpha FC", "Beta FC", "Sin gol"]);
    expect(page.text('button[type="submit"]')).toBe("Enviar predicción");
    expect(page.text("#content .match-meta span:first-child")).toBe("Liga Nacional");
    expect(page.text("#venue-select-m1")).toBe("Beer Box");
    expect(Array.from(page.doc.querySelectorAll("#goalscorer-select-m1 option")).map((o) => o.textContent)).toEqual(["Sin goleador / Sin gol", "Ana Díaz", "Bob Stone", "Cleo Park"]);
    expect(page.text('[id^="geo-status"]')).toBe("Tu navegador indica que estás dentro del alcance de esta sede. El servidor lo confirma al enviar.");
    expect(englishLeft(page.doc)).toEqual([]);
  });

  it("outside the venue's range, and with no location at all, say so in Spanish", async () => {
    expect((await loadPredictions({ position: { latitude: 14.5, longitude: -87.5, accuracy: 5 } })).text('[id^="geo-status"]')).toBe("Tu navegador indica que estás fuera del alcance de esta sede; al enviar, el servidor decide.");
    const none = await loadPredictions({ position: null });
    expect(none.text('[id^="geo-status"]')).toBe("Ubicación no disponible — activá el acceso a la ubicación para enviar una predicción.");
    none.en();
    expect(none.text('[id^="geo-status"]')).toBe("Location unavailable — enable location access to submit a prediction.");
  });

  it("changing language redraws the form IN PLACE: the same inputs, with everything the person already typed or chose", async () => {
    const page = await loadPredictions();
    const home = page.q('input[id^="home-score"]') as HTMLInputElement;
    const minute = page.q('input[id^="goal-minute-regulation"]') as HTMLInputElement;
    const scorer = page.q('select[id^="goalscorer"]') as HTMLSelectElement;
    const submit = page.q('button[type="submit"]') as HTMLButtonElement;
    home.value = "3"; minute.value = "45"; minute.dispatchEvent(new page.win.Event("input", { bubbles: true })); scorer.value = "p2";
    (page.doc.querySelector('.team-toggle[data-value="AWAY"]') as HTMLElement).click();
    page.en();
    expect(page.q('input[id^="home-score"]')).toBe(home);
    expect(page.q('button[type="submit"]')).toBe(submit);
    expect([home.value, minute.value, scorer.value]).toEqual(["3", "45", "p2"]);
    expect(page.q(".team-toggle.is-selected")!.getAttribute("data-value")).toBe("AWAY");
    expect(Array.from(page.doc.querySelectorAll("form label")).map((l) => l.textContent)).toEqual(["Venue", "Exact score", "Who will score?", "At what minute will any goal be scored?", "Who scores first?"]);
    expect(submit.textContent).toBe("Submit Prediction");
    expect(minute.placeholder).toBe("No Goal — leave blank");
    expect(Array.from(page.doc.querySelectorAll(".team-toggle")).map((b) => b.textContent)).toEqual(["Alpha FC", "Beta FC", "No Goal"]);
  });

  it("an existing prediction's form says 'Actualizar predicción' and keeps its values", async () => {
    const page = await loadPredictions({ mine: { prediction: { predictedHomeScore: 2, predictedAwayScore: 1, predictedGoalscorerPlayerId: "p1", predictedGoalMinuteRegulation: 30, predictedGoalMinuteStoppage: null, predictedFirstTeamToScore: "HOME", venueActivationId: "act-1" } } });
    expect(page.text('button[type="submit"]')).toBe("Actualizar predicción");
    expect((page.q('input[id^="home-score"]') as HTMLInputElement).value).toBe("2");
  });
});

describe("Predictions — submitting: what is sent never depends on the language; what is said does", () => {
  const submit = async (page: Awaited<ReturnType<typeof loadPredictions>>) => {
    (page.q("form") as HTMLFormElement).dispatchEvent(new page.win.Event("submit", { bubbles: true, cancelable: true }));
    await tick(40);
  };

  it("the request body is identical in Spanish and English (identifiers and values are never translated)", async () => {
    const make = async (lang: "es" | "en") => {
      const page = await loadPredictions({ stored: lang });
      (page.q('input[id^="home-score"]') as HTMLInputElement).value = "2";
      (page.q('input[id^="away-score"]') as HTMLInputElement).value = "1";
      (page.q('select[id^="goalscorer"]') as HTMLSelectElement).value = "p1";
      (page.q('input[id^="goal-minute-regulation"]') as HTMLInputElement).value = "30";
      (page.doc.querySelector('.team-toggle[data-value="HOME"]') as HTMLElement).click();
      await submit(page);
      return page.posts;
    };
    const [es, en] = [await make("es"), await make("en")];
    expect(es).toHaveLength(1);
    expect(es).toEqual(en);
    expect(Object.keys(es[0].body).sort()).toEqual(["accuracyMeters", "latitude", "longitude", "predictedAwayScore", "predictedFirstTeamToScore", "predictedGoalMinuteRegulation", "predictedGoalMinuteStoppage", "predictedGoalscorerPlayerId", "predictedHomeScore", "venueActivationId"]);
    expect(es[0].body).toMatchObject({ predictedFirstTeamToScore: "HOME", predictedGoalscorerPlayerId: "p1", venueActivationId: "act-1" });
    expect(es[0].url).toBe("/api/gaming/predictions/matches/m1/predict");
  });

  it("'No Goal' still sends null in Spanish (the label changes, the value does not)", async () => {
    const page = await loadPredictions();
    (page.doc.querySelector('.team-toggle[data-value=""]') as HTMLElement).click();
    await submit(page);
    expect(page.posts[0].body.predictedFirstTeamToScore).toBeNull();
  });

  it("success: 'Predicción guardada…', redrawn in English when the language changes", async () => {
    const page = await loadPredictions();
    await submit(page);
    expect(page.text('[id^="submit-msg"]')).toBe("Predicción guardada. Podés editarla hasta el inicio del partido.");
    expect(page.q('[id^="submit-msg"]')!.className).toContain("success");
    page.en();
    expect(page.text('[id^="submit-msg"]')).toBe("Prediction saved. You can edit it until kickoff.");
  });

  it("without a location the submit is refused locally, in the chosen language, and nothing is sent", async () => {
    const page = await loadPredictions({ position: null });
    await submit(page);
    expect(page.posts).toHaveLength(0);
    expect(page.text('[id^="submit-msg"]')).toBe("Se requiere tu ubicación para enviar una predicción.");
  });

  it("known server errors are translated; the same text is what the server sent in English", async () => {
    const cases: Array<[string, string, string]> = [
      ["Predictions are locked for this match.", "Las predicciones están cerradas para este partido.", "Predictions are locked for this match."],
      ["This match has been cancelled.", "Este partido fue cancelado.", "This match has been cancelled."],
      ["Submission failed geolocation eligibility.", "El envío no cumplió los requisitos de ubicación.", "Submission failed geolocation eligibility."],
      ["A valid Authorization header for an authenticated Gaming Member is required.", "Necesitás iniciar sesión como miembro de URBANO Gaming para hacer esto.", "A valid Authorization header for an authenticated Gaming Member is required."],
    ];
    for (const [server, spanish, english] of cases) {
      const page = await loadPredictions({ predict: { status: 409, json: { error: server } } });
      await submit(page);
      expect(page.text('[id^="submit-msg"]'), server).toBe(spanish);
      expect(page.q('[id^="submit-msg"]')!.className).toContain("error");
      page.en();
      expect(page.text('[id^="submit-msg"]'), server).toBe(english);
    }
  });

  it("an unknown server message is never guessed at: generic Spanish in Spanish, as received in English, and it follows a change of language", async () => {
    const page = await loadPredictions({ predict: { status: 500, json: { error: "Some brand-new server message nobody mapped." } } });
    await submit(page);
    expect(page.text('[id^="submit-msg"]')).toBe("No pudimos guardar tu predicción. Intentá de nuevo.");
    page.en();
    expect(page.text('[id^="submit-msg"]')).toBe("Some brand-new server message nobody mapped.");
    page.es();
    expect(page.text('[id^="submit-msg"]')).toBe("No pudimos guardar tu predicción. Intentá de nuevo.");
  });

  it("a failed request with no message at all says 'No se pudo enviar la predicción.'", async () => {
    const page = await loadPredictions({ predict: { status: 500, json: null } });
    await submit(page);
    expect(page.text('[id^="submit-msg"]')).toBe("No se pudo enviar la predicción.");
  });
});

describe("Predictions — results, prizes and times", () => {
  const FINAL = { finalized: true, finalResult: { homeScore: 2, awayScore: 1 }, kickoffAt: "2026-10-24T20:00:00.000Z" };
  const MINE = {
    prediction: { predictionId: "pr1", predictedHomeScore: 2, predictedAwayScore: 1, predictedGoalscorerPlayerId: "p1", predictedGoalMinuteRegulation: 30, predictedGoalMinuteStoppage: null, predictedFirstTeamToScore: "HOME", venueActivationId: "act-1" },
    evaluation: { evaluationId: "e1", scorelineCorrect: true, goalscorerCorrect: true, goalMinuteCorrect: false, firstTeamToScoreCorrect: false, correctDimensionCount: 2 },
    qualification: { prizeQualificationId: "q1", venueActivationId: "act-1", prizeTierId: "tier-2", redeemedAt: null, supersededAt: null, alreadyDelivered: false, underReview: false },
  };

  it("the finalized recap in Spanish; data stays data; the dynamic parts are re-translated in place", async () => {
    const page = await loadPredictions({ match: FINAL, mine: MINE });
    expect(page.text("#content .status-pill")).toBe("Resultado: 2–1");
    expect(Array.from(page.doc.querySelectorAll(".dimension-cell .label")).map((e) => e.textContent)).toEqual(["Marcador", "Goleador", "Minuto del gol", "Primer anotador"]);
    expect(page.doc.body.textContent).toContain("2 de 4 correctas.");
    expect(page.text("[data-prize-slot]")).toBe("Premio obtenido: Pitcher gratis — todavía sin canjear — consultá con un anfitrión de URBANO.");
    expect(page.doc.body.textContent).toContain("Tu predicción: 2–1, Ana Díaz, 30', primero: Alpha FC");
    expect(englishLeft(page.doc)).toEqual([]);
    page.en();
    expect(page.text("#content .status-pill")).toBe("Result: 2–1");
    expect(page.text("[data-prize-slot]")).toBe("Prize qualified: Pitcher gratis — not yet redeemed — see an URBANO host.");
    expect(page.doc.body.textContent).toContain("Your prediction: 2–1, Ana Díaz, 30', first: Alpha FC");
  });

  it("'no goalscorer' and 'no goal' inside a sentence follow the language (they are table entries, not stored words)", async () => {
    const page = await loadPredictions({ match: FINAL, mine: { ...MINE, prediction: { ...MINE.prediction, predictedGoalscorerPlayerId: null, predictedGoalMinuteRegulation: null, predictedFirstTeamToScore: null }, qualification: null } });
    expect(page.doc.body.textContent).toContain("Tu predicción: 2–1, Sin goleador, Sin gol, primero: Sin gol");
    page.en();
    expect(page.doc.body.textContent).toContain("Your prediction: 2–1, No Goalscorer, No Goal, first: No Goal");
  });

  it("each prize situation keeps its meaning in Spanish", async () => {
    const say = async (patch: Record<string, unknown>) => (await loadPredictions({ match: FINAL, mine: { ...MINE, qualification: { ...MINE.qualification, ...patch } } })).text("[data-prize-slot]");
    expect(await say({ redeemedAt: "2026-10-24T23:00:00Z" })).toBe("Premio obtenido: Pitcher gratis — ya canjeado.");
    expect(await say({ alreadyDelivered: true })).toBe("Premio obtenido: Pitcher gratis — ya entregado antes — el resultado corregido no lo cambia.");
    expect(await say({ underReview: true })).toContain("en revisión por la sede tras una corrección del resultado");
    expect(await say({ supersededAt: "x" })).toBe("Premio obtenido: Pitcher gratis (reemplazado por una corrección del resultado).");
  });

  it("locked, missed and awaiting-result states are Spanish", async () => {
    const past = { kickoffAt: new Date(Date.now() - 3600_000).toISOString() };
    expect((await loadPredictions({ match: past, mine: {} })).text("#content .status-pill")).toBe("Bloqueado — esperando el resultado oficial");
    expect((await loadPredictions({ match: past, mine: {} })).doc.body.textContent).toContain("No enviaste una predicción antes del inicio del partido.");
    expect((await loadPredictions({ match: past, mine: MINE })).doc.body.textContent).toContain("Tu predicción: 2–1. Esperando el resultado oficial.");
  });

  it("the kick-off time is short, written once, and follows the language; the time-zone policy is the one it always had (the device's)", async () => {
    // Weekday, day, month, hour and minute (screen audit of 2026-12-30): the year only when it has gone by, the zone only off Honduras time.
    const NOW = "2026-06-01T12:00:00.000Z";
    const when = (locale: "es-HN" | "en-US", iso: string) => {
      const date = new Date(iso);
      const year = date.getFullYear() < new Date(NOW).getFullYear() ? { year: "numeric" as const } : {};
      const zone = date.getTimezoneOffset() === 360 ? {} : { timeZoneName: "short" as const };
      const day = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", ...year }).format(date);
      const clock = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", ...zone }).format(date);
      return `${locale === "es-HN" ? day.replace(",", "") : day}, ${clock}`;
    };
    // One instant is both the start of the match and the end of participation: the start with its time, then the sentence about taking part.
    const OPEN = "2031-10-24T20:00:00.000Z";
    const page = await loadPredictions({ authenticated: false, now: NOW, match: { kickoffAt: OPEN } });
    const lines = () => Array.from(page.doc.querySelectorAll("[data-match-times] p")).map((n) => n.textContent);
    expect(lines()).toEqual([`Inicio del partido: ${when("es-HN", OPEN)}`, "Podés participar hasta que empiece."]);
    page.en();
    expect(lines()).toEqual([`Match start: ${when("en-US", OPEN)}`, "You can take part until it starts."]);
    // Once the instant has passed the participation is closed since then: one line with that time; a year that has gone by is written.
    for (const closedAt of ["2026-01-24T20:00:00.000Z", "2025-01-24T20:00:00.000Z"]) {
      const closed = await loadPredictions({ authenticated: false, now: NOW, match: { kickoffAt: closedAt } });
      expect(Array.from(closed.doc.querySelectorAll("[data-match-times] p")).map((n) => n.textContent)).toEqual([`Participación cerrada desde el inicio del partido: ${when("es-HN", closedAt)}`]);
    }
    expect(when("es-HN", "2025-01-24T20:00:00.000Z")).toContain("2025");
    expect(when("es-HN", "2026-01-24T20:00:00.000Z")).not.toContain("2026");
    expect(PRED_HTML).not.toMatch(/timeZone\s*:/); // Predictions never forced a zone (it only writes the device's out), and still does not
  });

  it("writes the zone on a match's time when the device is off Honduras time, and leaves it out when it is on it", async () => {
    // The page is told its offset, so both sides are checked on any machine: the test above only sees the one this machine is on.
    const NOW = "2026-06-01T12:00:00.000Z";
    const OPEN = "2031-10-24T20:00:00.000Z";
    const start = (zone: Intl.DateTimeFormatOptions) => {
      const date = new Date(OPEN);
      const day = new Intl.DateTimeFormat("es-HN", { weekday: "short", day: "numeric", month: "short" }).format(date).replace(",", "");
      return `Inicio del partido: ${day}, ${new Intl.DateTimeFormat("es-HN", { hour: "numeric", minute: "2-digit", ...zone }).format(date)}`;
    };
    const written = async (offset: number) =>
      (await loadPredictions({ authenticated: false, now: NOW, offset, match: { kickoffAt: OPEN } })).text("[data-match-times] p");
    const plain = (line: string) => line.replace(/\s+/g, " "); // as page.text reads it: es-HN puts a no-break space in «p. m.»
    expect(start({ timeZoneName: "short" })).not.toBe(start({}));
    expect(await written(300)).toBe(plain(start({ timeZoneName: "short" })));
    expect(await written(360)).toBe(plain(start({})));
  });

  it("the page script keeps the shared module as the only owner of the saved choice, and touches browser storage for one purpose only: the unsent progressive draft, in session storage, in one marked region, with no credentials", () => {
    const script = PRED_HTML.slice(PRED_HTML.lastIndexOf("<script>"));
    // No persistent storage of any kind, and no cookie, from the page script.
    expect(script).not.toMatch(/localStorage|indexedDB|document\.cookie|caches\.|openDatabase/);
    // Session storage is reached from the marked region and nowhere else.
    const beginMarker = "// ==== local draft storage (sessionStorage) — begin ====";
    const endMarker = "// ==== local draft storage (sessionStorage) — end ====";
    const begin = script.indexOf(beginMarker);
    const end = script.indexOf(endMarker);
    expect(begin).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(begin);
    expect(script.indexOf(beginMarker, begin + 1)).toBe(-1);
    expect(script.indexOf(endMarker, end + 1)).toBe(-1);
    expect(script.slice(0, begin) + script.slice(end + endMarker.length)).not.toMatch(/sessionStorage/);
    // What the region stores carries no credential, token, e-mail or personal profile field (comments aside).
    const code = script.slice(begin, end).split("\n").map((line) => line.replace(/\/\/.*$/, "")).join("\n");
    expect(code).toMatch(/sessionStorage/);
    expect(code).not.toMatch(/token|password|secret|apikey|api_key|authorization|bearer|email|displayName|authUserId|getAccessToken|UrbanoAuth/i);
    // The key is namespaced, and the only identity in it is the Gaming member id the page was already given.
    expect(code).toContain('"urbano.score.draft."');
    // The other pages still own no storage of their own.
    expect(INDEX_HTML.slice(INDEX_HTML.lastIndexOf("<script>"))).not.toMatch(/localStorage|sessionStorage/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The solo games' way back says what every other page's does (screen audit of 2026-12-30), in the page as shipped and once its own
// script has painted it, in both languages.
describe("the solo games' link back", () => {
  /** The page with its scripts taken out, and a stand-in for the saved language that a test can change. */
  function shipped(file: string) {
    const dom = new JSDOM(readFileSync(path.join(ROOT, "public", file), "utf8").replace(/<script[\s\S]*?<\/script>/g, ""), {
      url: "http://localhost/" + file, runScripts: "outside-only",
    });
    closers.push(() => dom.window.close());
    const win = dom.window as any;
    let current = "es";
    let changed = () => {};
    win.UrbanoI18n = { getLang: () => current, onChange: (listener: () => void) => { changed = listener; } };
    return {
      link: () => (win.document.querySelector("a.back-link") as HTMLElement).textContent,
      run: (script: string) => win.eval(readFileSync(path.join(ROOT, "public", script), "utf8")),
      english: () => { current = "en"; changed(); },
    };
  }

  it.each(["towers.html", "rutas.html", "sudoku.html", "sumazo.html"])("%s: «Volver al inicio», and \"Back to home\" in English", (file) => {
    const page = shipped(file);
    expect(page.link()).toBe("← Back to home");
    page.run("puzzleLanguage.js");
    expect(page.link()).toBe("← Volver al inicio");
    page.english();
    expect(page.link()).toBe("← Back to home");
  });

  it("palabra.html says the same, before and after its script paints it", () => {
    const page = shipped("palabra.html");
    expect(page.link()).toBe("← Volver al inicio");
    page.run("palabra.js");
    expect(page.link()).toBe("← Volver al inicio");
    page.english();
    expect(page.link()).toBe("← Back to home");
  });
});
