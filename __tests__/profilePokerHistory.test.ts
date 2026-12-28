import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The Poker section of the member's profile (public/profile.html → «Mis participaciones» → Póker), run whole in jsdom with the REAL
 * shipped language module and a stubbed sign-in component. No network, no credentials.
 *
 * Proves: the section asks the server with the account's token and nothing else; one row per table with the place, the Honduras date,
 * the players, the blinds and the chips; a table in progress or without a kept place never invents a place; the totals; the cut-list
 * note and the empty explanation; that Poker and Predictions fail and load on their own (one never hides the other); that nothing of
 * a previous person is painted; that server text is shown as text; Spanish and English (and a change of language in place); and that
 * the table screen's «My poker history» address (/profile.html#poker) opens the participations and goes to the Poker section.
 */

const ROOT = process.cwd();
const HTML = readFileSync(path.join(ROOT, "public/profile.html"), "utf8");
const I18N_SOURCE = readFileSync(path.join(ROOT, "public/urbanoI18n.js"), "utf8");

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const closers: Array<() => void> = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
  vi.restoreAllMocks();
});

const ANA = { status: "authenticated", email: "ana@example.com", emailVerified: true, displayName: "Ana", gamingMemberId: "gm-ana", memberSince: "2026-09-02T15:30:00.000Z" };

const row = (over: Record<string, unknown> = {}) => ({
  roomCode: "ABC234",
  playedAt: "2026-12-23T03:00:00Z", // 21:00 of the 22nd in Honduras
  status: "finished",
  players: 6,
  finishPlace: 3,
  finalStack: 0,
  startingStack: 1000,
  smallBlind: 5,
  bigBlind: 10,
  ...over,
});
const historyOf = (tables: unknown[], summary: Record<string, unknown> = {}, truncated = false) => ({
  tables,
  summary: { tablesPlayed: tables.length, placed: tables.length, wins: 1, bestPlace: 1, ...summary },
  truncated,
});

type PokerReply = { status?: number; json?: unknown; fail?: boolean; delayMs?: number };
type Fetched = { url: string; headers: Record<string, string> };

async function openProfile(opts: { hash?: string; lang?: "es" | "en"; spyDates?: boolean; poker?: PokerReply | ((call: number) => PokerReply); participations?: { status?: number; fail?: boolean } } = {}) {
  const fetched: Fetched[] = [];
  const scrolled: string[] = [];
  const dateZones: unknown[] = [];
  const identity: Array<(s: unknown) => void> = [];
  let pokerCalls = 0;
  const dom = new JSDOM(HTML, {
    url: "http://localhost/profile.html" + (opts.hash ?? ""),
    runScripts: "dangerously",
    pretendToBeVisual: true,
    beforeParse(window) {
      const w = window as any;
      if (opts.lang) window.localStorage.setItem("urbano.lang", opts.lang);
      w.eval(I18N_SOURCE);
      if (opts.spyDates) {
        // Worker threads cannot change the process time zone, so what is pinned is the zone the page asks for.
        const original = w.Date.prototype.toLocaleDateString;
        w.Date.prototype.toLocaleDateString = function (this: Date, locale?: unknown, options?: { timeZone?: string }) {
          if (options && "day" in options) dateZones.push(options.timeZone);
          return original.call(this, locale, options);
        };
      }
      w.Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.id); };
      w.UrbanoAuth = {
        attachSignInButton: () => {},
        getProfile: async () => ANA,
        getAccessToken: async () => "tok-ana",
        onIdentityChange: async (cb: (s: unknown) => void) => { identity.push(cb); return () => {}; },
        openSignIn: () => true,
      };
      w.fetch = async (url: string, init: Record<string, any> = {}) => {
        fetched.push({ url: String(url), headers: init.headers ?? {} });
        if (String(url).startsWith("/api/gaming/predictions/participations")) {
          const p = opts.participations ?? {};
          if (p.fail) throw new TypeError("network failure");
          const status = p.status ?? 200;
          return { ok: status < 300, status, json: async () => ({ participations: [], limit: 50, truncated: false }) };
        }
        if (String(url) === "/api/gaming/poker/history") {
          const reply = typeof opts.poker === "function" ? opts.poker(pokerCalls++) : (opts.poker ?? { json: historyOf([]) });
          if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
          if (reply.fail) throw new TypeError("network failure");
          const status = reply.status ?? 200;
          return { ok: status < 300, status, json: async () => JSON.parse(JSON.stringify(reply.json ?? historyOf([]))) };
        }
        throw new Error("unexpected request " + url);
      };
    },
  });
  closers.push(() => dom.window.close());
  await tick();
  const doc = dom.window.document;
  const section = () => doc.querySelector('[data-participations-section="poker"]') as HTMLElement;
  const textOf = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  return {
    win: dom.window as any,
    doc,
    fetched,
    scrolled,
    dateZones,
    section,
    rows: () => Array.from(section().querySelectorAll("[data-poker-table]")),
    textOf,
    pokerText: () => textOf(section()),
    pokerRequests: () => fetched.filter((f) => f.url === "/api/gaming/poker/history"),
    changeIdentity: async () => { identity.forEach((cb) => cb({})); await tick(); },
    en: () => (doc.querySelector('[data-lang="en"]') as HTMLElement).click(),
    opened: () => (doc.querySelector("[data-participations]")!.closest("details") as HTMLDetailsElement).open,
  };
}

describe("«Mis participaciones» is split by experience", () => {
  it("has a Predictions section and a Poker section, in that order, each with its own title", async () => {
    const page = await openProfile();
    const sections = Array.from(page.doc.querySelectorAll("[data-participations] [data-participations-section]"));
    expect(sections.map((s) => s.getAttribute("data-participations-section"))).toEqual(["score", "poker"]);
    expect(sections.map((s) => s.querySelector("h3")!.textContent)).toEqual(["Predicciones", "Póker"]);
    expect(page.section().id).toBe("profile-poker");
  });
});

describe("the Poker section", () => {
  it("asks the server with the account's token and nothing else, and draws the totals and one row per table", async () => {
    const page = await openProfile({ poker: { json: historyOf([row(), row({ roomCode: "ZZZ999", finishPlace: 1, players: 4, finalStack: 4000 })], { tablesPlayed: 2, wins: 1, bestPlace: 1 }) } });
    expect(page.pokerRequests()).toEqual([{ url: "/api/gaming/poker/history", headers: { authorization: "Bearer tok-ana" } }]);
    expect(Array.from(page.section().querySelectorAll("[data-poker-stats] li")).map((li) => li.textContent)).toEqual(["Mesas jugadas: 2", "Victorias: 1", "Mejor puesto: 1"]);
    const rows = page.rows();
    expect(rows).toHaveLength(2);
    // 03:00 UTC is 21:00 of the day before in Honduras: the table keeps the date the players lived it on.
    expect(page.textOf(rows[0].querySelector(".poker-item-head"))).toBe("Mesa ABC234 Puesto 3 de 6");
    expect(page.textOf(rows[0].querySelector(".poker-meta"))).toBe("22/12/2026 6 jugadores Ciegas 5/10 Fichas 1,000 → 0");
    expect(page.textOf(rows[1])).toContain("Ganaste");
    expect(rows[1].querySelector(".poker-badge")!.classList.contains("is-won")).toBe(true);
    expect(rows[1].getAttribute("data-poker-table")).toBe("ZZZ999");
  });

  it("writes the date of Honduras wherever the phone is: it always asks for that time zone", async () => {
    const page = await openProfile({ poker: { json: historyOf([row({ playedAt: "2026-12-23T03:00:00Z" })]) }, spyDates: true });
    expect(page.rows()).toHaveLength(1);
    expect(page.dateZones.length).toBeGreaterThan(0);
    expect(new Set(page.dateZones)).toEqual(new Set(["America/Tegucigalpa"]));
  });

  it("shows a table in progress and a table with no place kept without inventing a place", async () => {
    const page = await openProfile({ poker: { json: historyOf([row({ status: "playing", finishPlace: null }), row({ finishPlace: null, players: 1 })], { placed: 0, wins: 0, bestPlace: null }) } });
    expect(page.rows().map((r) => r.querySelector(".poker-badge")!.textContent)).toEqual(["Jugando ahora", "Sin puesto registrado"]);
    expect(page.rows()[0].querySelector(".poker-badge")!.classList.contains("is-playing")).toBe(true);
    expect(page.textOf(page.rows()[1].querySelector(".poker-meta"))).toContain("1 jugador Ciegas");
    expect(page.textOf(page.section().querySelector("[data-poker-stats] li:last-child"))).toBe("Mejor puesto: —");
  });

  it("says so, and says there are older tables, when the list is cut", async () => {
    const page = await openProfile({ poker: { json: historyOf([row()], {}, true) } });
    const note = page.section().querySelector(".part-truncated")!;
    expect(note.textContent).toBe("Últimas 1 mesas. Hay mesas anteriores que no se muestran aquí.");
    expect(note.getAttribute("role")).toBe("status");
    const complete = await openProfile({ poker: { json: historyOf([row()]) } });
    expect(complete.section().querySelector(".part-truncated")).toBeNull();
  });

  it("with nothing played shows the explanation instead of an empty list", async () => {
    const page = await openProfile({ poker: { json: historyOf([], { tablesPlayed: 0, wins: 0, bestPlace: null }) } });
    expect(page.rows()).toHaveLength(0);
    expect(page.section().querySelector("[data-poker-stats]")).toBeNull();
    expect(page.pokerText()).toContain("Todavía no jugaste en una mesa de póker que guarde historial. Cuando lo hagas, aparece acá.");
  });

  it("ignores a row the server sent without a table code, and uses the rows it can read", async () => {
    const page = await openProfile({ poker: { json: historyOf([row({ roomCode: null }), null, "x", row({ roomCode: "OKAY22", players: "many", smallBlind: -1 })], { tablesPlayed: 4 }) } });
    expect(page.rows().map((r) => r.getAttribute("data-poker-table"))).toEqual(["OKAY22"]);
    // The numbers it cannot trust are left out instead of printed as NaN.
    expect(page.textOf(page.rows()[0])).not.toMatch(/NaN|undefined|null/);
    expect(page.textOf(page.rows()[0])).not.toContain("jugadores");
    expect(page.textOf(page.rows()[0])).not.toContain("Ciegas");
  });
});

describe("Poker and Predictions load and fail on their own", () => {
  it("a Poker failure shows its own message and leaves the Predictions section as it was", async () => {
    for (const reply of [{ fail: true }, { status: 500 }, { status: 401 }, { status: 403 }] as PokerReply[]) {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const page = await openProfile({ poker: reply });
      expect(page.pokerText(), JSON.stringify(reply)).toContain("No pudimos cargar tu historial de póker. Recargá la página para intentar de nuevo.");
      const score = page.doc.querySelector('[data-participations-section="score"]')!;
      expect(page.textOf(score)).toContain("Todavía no enviaste ninguna participación en URBANO Score.");
      expect(page.textOf(score)).not.toContain("póker");
    }
  });

  it("a Predictions failure leaves the Poker list as it was", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = await openProfile({ participations: { fail: true }, poker: { json: historyOf([row()]) } });
    expect(page.textOf(page.doc.querySelector('[data-participations-section="score"]'))).toContain("No pudimos cargar tus participaciones.");
    expect(page.rows()).toHaveLength(1);
  });

  it("while Poker is still loading it says so, and Predictions are already there", async () => {
    const page = await openProfile({ poker: { delayMs: 150, json: historyOf([row()]) } });
    expect(page.pokerText()).toContain("Cargando tu historial de póker…");
    expect(page.textOf(page.doc.querySelector('[data-participations-section="score"]'))).toContain("Todavía no enviaste ninguna participación");
    await tick(200);
    expect(page.rows()).toHaveLength(1);
  });
});

describe("nothing of a previous person is painted", () => {
  it("an older answer that arrives after the person changed is dropped", async () => {
    const page = await openProfile({
      poker: (call) => (call === 0 ? { delayMs: 120, json: historyOf([row({ roomCode: "OLD111" })]) } : { json: historyOf([row({ roomCode: "NEW222" })]) }),
    });
    const oldSection = page.section();
    await page.changeIdentity(); // a second person is looked up while the first one's answer is still on its way
    await tick(200);
    expect(page.doc.contains(oldSection)).toBe(false);
    expect(oldSection.textContent).not.toContain("OLD111"); // not even into the card that was already taken off the page
    expect(page.pokerRequests()).toHaveLength(2);
    expect(page.rows().map((r) => r.getAttribute("data-poker-table"))).toEqual(["NEW222"]);
    expect(page.doc.body.textContent).not.toContain("OLD111");
  });
});

describe("server text is text", () => {
  it("a hostile table code is shown as text, never as markup", async () => {
    const hostile = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
    const page = await openProfile({ poker: { json: historyOf([row({ roomCode: hostile, playedAt: hostile })]) } });
    const list = page.section();
    expect(list.querySelectorAll("img, script, svg, a")).toHaveLength(0);
    expect(page.rows()[0].querySelector("h4")!.textContent).toBe(`Mesa ${hostile}`);
    expect(page.win.__xss).toBeUndefined();
    expect(Array.from(list.querySelectorAll("*")).flatMap((el) => Array.from(el.attributes).map((a) => a.name)).filter((n) => n.startsWith("on"))).toEqual([]);
  });
});

describe("language", () => {
  const cases = () => historyOf([row(), row({ roomCode: "ZZZ999", finishPlace: 1, players: 4, finalStack: 4000 }), row({ status: "playing", finishPlace: null }), row({ finishPlace: null, players: 1 })], { tablesPlayed: 4 });

  it("reads in English with the page's own language module", async () => {
    const page = await openProfile({ lang: "en", poker: { json: cases() } });
    expect(page.doc.querySelector('[data-participations-section="poker"] h3')!.textContent).toBe("Poker");
    expect(Array.from(page.section().querySelectorAll("[data-poker-stats] li")).map((li) => li.textContent)).toEqual(["Tables played: 4", "Wins: 1", "Best place: 1"]);
    expect(page.rows().map((r) => r.querySelector("h4")!.textContent)).toEqual(["Table ABC234", "Table ZZZ999", "Table ABC234", "Table ABC234"]);
    expect(page.rows().map((r) => r.querySelector(".poker-badge")!.textContent)).toEqual(["Place 3 of 6", "You won", "Playing now", "No place kept"]);
    const meta = page.textOf(page.rows()[0].querySelector(".poker-meta"));
    expect(meta).toContain("6 players");
    expect(meta).toContain("Blinds 5/10");
    expect(meta).toContain("Chips 1,000 → 0");
    expect(page.textOf(page.rows()[3].querySelector(".poker-meta"))).toContain("1 player Blinds");
  });

  it("changing the language redraws the section in place, dates included, without asking the server again", async () => {
    const page = await openProfile({ poker: { json: cases() } });
    expect(page.textOf(page.rows()[0].querySelector(".poker-meta"))).toContain("22/12/2026");
    expect(page.rows()[0].querySelector("h4")!.textContent).toBe("Mesa ABC234");
    page.en();
    await tick();
    expect(page.rows()[0].querySelector("h4")!.textContent).toBe("Table ABC234");
    expect(page.rows()[0].querySelector(".poker-badge")!.textContent).toBe("Place 3 of 6");
    expect(page.textOf(page.rows()[0].querySelector(".poker-meta"))).toContain("12/22/2026"); // the English page writes the month first
    expect(page.pokerRequests()).toHaveLength(1);
  });
});

describe("the address the table screen opens (/profile.html#poker)", () => {
  it("opens «Mis participaciones» and goes to the Poker section", async () => {
    const page = await openProfile({ hash: "#poker", poker: { json: historyOf([row()]) } });
    expect(page.opened()).toBe(true);
    expect(page.scrolled.length).toBeGreaterThan(0);
    expect(new Set(page.scrolled)).toEqual(new Set(["profile-poker"]));
  });

  it("goes there again while the page settles, and stops for good at the person's first touch", async () => {
    const page = await openProfile({ hash: "#poker", poker: { json: historyOf([row()]) } });
    const first = page.scrolled.length;
    await tick(500); // the 400 ms pass
    expect(page.scrolled.length).toBeGreaterThan(first);
    page.win.dispatchEvent(new page.win.Event("wheel"));
    const touched = page.scrolled.length;
    await tick(1300); // the 1200 ms pass would be here
    expect(page.scrolled.length).toBe(touched);
  });

  it("an ordinary visit leaves the participations closed and does not scroll", async () => {
    const page = await openProfile({ poker: { json: historyOf([row()]) } });
    expect(page.opened()).toBe(false);
    expect(page.scrolled).toEqual([]);
  });

  it("the Poker section keeps room for the header that stays on top when the page scrolls to it", () => {
    expect(HTML).toMatch(/#profile-poker\s*\{\s*scroll-margin-top:\s*\d+px/);
  });

  it("the button on the table screen opens exactly that address, in a tab of its own (never in the table's tab)", () => {
    const participant = readFileSync(path.join(ROOT, "public/participant.html"), "utf8");
    expect(participant).toContain('window.open("/profile.html#poker", "_blank", "noopener")');
    expect(participant).not.toContain('window.location.assign("/profile.html#poker")');
    expect(participant).not.toMatch(/location\.(assign|replace)\(\s*["']\/profile\.html/);
    expect(HTML).toContain('const POKER_HASH = "#poker";');
  });
});
