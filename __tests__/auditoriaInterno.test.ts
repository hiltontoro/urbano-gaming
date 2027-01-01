import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

import { findCategory } from "../lib/duel/categories";
import { CONTEST, PAGES, loadPage, uuid, type Call, type Page, type Reply } from "./helpers/contestPageHarness";

/**
 * Screen audit of 2026-12-30, the internal pages (H50 and H52 to H58): the shipped pages and scripts run in jsdom, with a stand-in for the
 * sign-in and for the server. No network, database or credentials. Nothing is measured on screen: jsdom has no layout engine.
 */

vi.setConfig({ testTimeout: 30_000 });

const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const pause = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: () => boolean, label: string) {
  for (let i = 0; i < 300; i += 1) {
    if (what()) return;
    await pause(5);
  }
  throw new Error("never happened: " + label);
}

const opened: Array<{ close: () => void }> = [];
afterEach(() => {
  for (const window of opened.splice(0)) window.close();
});

/** A shipped page without its external scripts; each test then runs the ones it needs, in the page's own order. */
function pageOf(file: string, url: string) {
  const dom = new JSDOM(read(file).replace(/<script[^>]*\bsrc=[^>]*><\/script>/g, ""), {
    url,
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  opened.push(dom.window);
  const doc = dom.window.document;
  return {
    dom,
    doc,
    w: dom.window as unknown as Record<string, any>,
    $: (id: string) => doc.getElementById(id) as any,
    run(source: string) {
      const script = doc.createElement("script");
      script.textContent = source;
      doc.body.appendChild(script);
    },
  };
}

describe("H53: an account with two businesses, a prize code of the one that is not chosen", () => {
  const prize = (code: string, displayName: string) => ({ code, displayName, prizeLabel: "Una cerveza", match: "Motagua vs Olimpia", status: "PENDING", redeemedAt: null });
  const business = (venueId: string, name: string, prizes: unknown[]) => ({ venueId, name, defaults: [], matches: [], prizes, staff: [] });
  const venues = [business("v1", "Bar Uno", [prize("CL-AAA111", "Ana")]), business("v2", "Bar Dos", [prize("CL-BBB222", "Beto")])];

  async function portal(script: string, fragment = "") {
    const page = pageOf("canjes.html", "https://gaming.urbanohn.com/canjes.html" + fragment);
    const sent: unknown[] = [];
    page.w.UrbanoAuth = {
      getState: async () => ({ status: "authenticated", authUserId: "u1" }),
      getAccessToken: async () => "t",
      attachSignInButton: () => {},
      onIdentityReset: () => {},
      onIdentityChange: () => {},
    };
    page.w.confirm = () => true;
    page.w.fetch = async (to: string, options: { body?: string }) => {
      if (options.body) sent.push(JSON.parse(options.body));
      return { status: 200, json: async () => (to === "/api/gaming/canjes" ? { venues: JSON.parse(JSON.stringify(venues)) } : { outcome: "REDEEMED" }) };
    };
    page.run(script);
    await until(() => page.$("portal").hidden === false, "the portal");
    const search = (code: string) => {
      page.$("code").value = code;
      page.$("code-form").dispatchEvent(new page.dom.window.Event("submit", { bubbles: true, cancelable: true }));
    };
    const shown = () => ({
      business: page.$("venue").value as string,
      found: page.doc.querySelector("#found .name")?.textContent ?? null,
      message: page.$("redeem-msg").textContent as string,
    });
    return { ...page, sent, search, shown };
  }

  it("is found, the page changes to that business, and the prize is handed over from there", async () => {
    const p = await portal(read("canjes.js"));
    expect(p.shown()).toEqual({ business: "v1", found: null, message: "" });
    p.search("cl-bbb222");
    expect(p.shown()).toEqual({ business: "v2", found: "Beto", message: "" });
    expect(p.$("prizes").textContent).toContain("Beto");
    expect(p.$("prizes").textContent).not.toContain("Ana");
    (p.doc.querySelector("#found button") as HTMLButtonElement).click();
    await until(() => p.$("redeem-msg").textContent !== "", "the answer");
    expect(p.sent).toEqual([{ code: "CL-BBB222", confirm: true }]);
    expect(p.shown()).toEqual({ business: "v2", found: null, message: "Entregado: Una cerveza a Beto." });
  });

  it("proof that the test can fail: looking only in the chosen business, as before, turns that winner away", async () => {
    const shipped = read("canjes.js");
    const chosenOnly = shipped.replace("[venue(), ...venues].find(", "[venue()].find(");
    expect(chosenOnly).not.toBe(shipped);
    const p = await portal(chosenOnly);
    p.search("CL-BBB222");
    expect(p.shown()).toEqual({ business: "v1", found: null, message: "Ese código no es un premio de tu comercio." });
  });

  it("a code that no business of the account holds is still refused, and the chosen business stays", async () => {
    const p = await portal(read("canjes.js"));
    p.$("venue").value = "v2";
    p.$("venue").dispatchEvent(new p.dom.window.Event("change", { bubbles: true }));
    p.search("CL-ZZZ999");
    expect(p.shown()).toEqual({ business: "v2", found: null, message: "Ese código no es un premio de tu comercio." });
  });

  it("a scanned code of the other business still opens that business", async () => {
    const p = await portal(read("canjes.js"), "#c=CL-BBB222");
    expect(p.shown()).toEqual({ business: "v2", found: "Beto", message: "" });
    expect(p.dom.window.location.hash).toBe("");
  });
});

describe("H54: an expired canje station that nobody closed", () => {
  async function station(initiallyRevokedAt: string | null = null) {
    const page = pageOf("canje-admin.html", "http://localhost/canje-admin.html");
    const posts: string[] = [];
    let revokedAt = initiallyRevokedAt;
    page.w.UrbanoAuth = {
      attachSignInButton: () => {},
      onAuthStateChange: async () => {},
      getState: async () => ({ status: "authenticated", gamingMemberId: "m-1" }),
      getAccessToken: async () => "tok",
    };
    page.w.fetch = async (to: string, init: { method?: string }) => {
      if (init.method === "POST") {
        posts.push(to);
        revokedAt = "2021-01-02T00:00:00.000Z";
        return { status: 200, json: async () => ({ ok: true }) };
      }
      const status = { label: "Puesto", pinSet: true, pinVersion: 1, activeSessions: 0, lastPinChangeAt: null, expiresAt: "2021-01-01T00:00:00.000Z", revokedAt };
      return { status: 200, json: async () => status };
    };
    page.run(read("canjeAdmin.js"));
    await until(() => page.$("admin").hidden === false, "the station");
    const type = (id: string, value: string) => {
      page.$(id).value = value;
      page.$(id).dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
    };
    const tickSure = () => {
      page.$("close-sure").checked = true;
      page.$("close-sure").dispatchEvent(new page.dom.window.Event("change", { bubbles: true }));
    };
    return { ...page, posts, type, tickSure };
  }

  it("can still be closed, though its PIN can no longer be set", async () => {
    const p = await station();
    expect(p.$("s-state").textContent).toBe("vencido");
    p.type("pin", "48261739");
    p.type("pin2", "48261739");
    expect(p.$("btn-save").disabled).toBe(true);
    expect(p.$("btn-close").disabled).toBe(true); // not before the box is ticked
    p.tickSure();
    expect(p.$("btn-close").disabled).toBe(false);
    p.$("btn-close").click();
    await until(() => p.$("close-msg").textContent === "Puesto cerrado.", "the close");
    expect(p.posts).toEqual(["/api/gaming/canje/clasico-the-pub-2026-10-25/revoke"]);
    expect(p.$("s-state").textContent).toMatch(/^cerrado \(/);
  });

  it("once closed, offers nothing more", async () => {
    const p = await station("2021-01-02T00:00:00.000Z");
    p.tickSure();
    expect(p.$("btn-close").disabled).toBe(true);
  });
});

describe("H52 and H56: the admin portal signed out, with the real sign-in and language modules", () => {
  it("offers a sign-in button inside the box, and it opens the window, in Spanish", async () => {
    const page = pageOf("admin.html", "http://localhost/admin.html");
    page.w.supabase = {
      createClient: () => ({
        auth: {
          getSession: async () => ({ data: { session: null }, error: null }),
          onAuthStateChange: (listener: (event: string, session: null) => void) => {
            setTimeout(() => listener("INITIAL_SESSION", null), 0);
            return { data: { subscription: { unsubscribe() {} } } };
          },
        },
      }),
    };
    page.w.fetch = async (to: string) => {
      const body =
        to === "/api/gaming/config" ? { supabaseUrl: "http://supabase.invalid", supabaseAnonKey: "anon-double" }
        : to === "/api/gaming/auth-methods" ? { email: true, phone: false }
        : null;
      return { ok: body !== null, status: body ? 200 : 404, json: async () => body };
    };
    for (const file of ["urbanoI18n.js", "urbanoAuth.js", "canjesAdmin.js", "adminPortal.js"]) page.run(read(file));
    await until(() => page.$("gate-title").textContent === "Iniciá sesión para continuar" && page.$("btn-signin").style.visibility === "", "the signed-out gate");
    await pause(); // the client's own first announcement has arrived too

    const button = page.$("btn-gate-signin") as HTMLButtonElement;
    expect(button.closest("[hidden]")).toBeNull();
    expect(button.textContent).toBe("Iniciar sesión");
    expect(page.$("btn-gate-retry").hidden).toBe(true);
    expect(page.$("gate-detail").textContent).not.toContain("Sign in");
    expect(page.$("btn-signin").textContent).toBe("Iniciar sesión");

    const panel = () => page.doc.querySelector("[data-urbano-signin-panel]") as HTMLElement;
    expect(panel().style.display).toBe("none");
    button.click();
    await pause();
    expect(panel().style.display).toBe("block"); // the same click does not count as a click outside the window
    expect(panel().querySelector("h2")!.textContent).toBe("Iniciar sesión");
    expect(panel().textContent).toContain("Contraseña");
  });

  it.each(["admin.html", "canje-admin.html", "predictions-admin.html"])("%s loads the language module before the shared sign-in", (file) => {
    const html = read(file);
    const i18nAt = html.search(/<script src="\/urbanoI18n\.js(?:\?v=[A-Za-z0-9-]+)?"><\/script>/);
    expect(i18nAt).toBeGreaterThan(-1);
    expect(i18nAt).toBeLessThan(html.indexOf('<script src="/urbanoAuth.js"></script>'));
    expect(html).toContain('<html lang="es">');
    expect(html).not.toMatch(/>\s*Sign in\s*</);
  });
});

describe("H57: the steps of the Score tab", () => {
  it("are numbered in order once a match is chosen: the result is step 3, after the businesses", async () => {
    const page = pageOf("admin.html", "http://localhost/admin.html");
    page.w.UrbanoAuth = {
      attachSignInButton: () => {},
      onIdentityReset: () => {},
      onIdentityChange: () => {},
      getState: async () => ({ status: "authenticated", authUserId: "u1" }),
      getAccessToken: async () => "t",
    };
    const score = "/api/gaming/admin-portal/score";
    const answers: Record<string, unknown> = {
      "/api/gaming/admin-portal/access": { access: true, classes: ["OPERATIONAL"] },
      "/api/gaming/host/review?view=PENDING": { applications: [] },
      "/api/gaming/canjes/admin": { venues: [], matches: [] },
      [`${score}/matches`]: {
        matches: [{ matchId: "m1", homeTeamId: "h", awayTeamId: "a", competition: "Liga", kickoffAt: "2026-01-01T00:00:00.000Z", cancelledAt: null }],
        teams: [{ teamId: "h", name: "Motagua" }, { teamId: "a", name: "Olimpia" }],
      },
      [`${score}/teams/h/players`]: { players: [] },
      [`${score}/teams/a/players`]: { players: [] },
      [`${score}/matches/m1/result`]: { saveBase: "b1", draft: null, currentFinalized: null },
      [`${score}/activations`]: { activations: [] },
    };
    page.w.fetch = async (to: string) => ({ status: to in answers ? 200 : 404, json: async () => JSON.parse(JSON.stringify(answers[to] ?? null)) });
    page.run(read("canjesAdmin.js"));
    page.run(read("adminPortal.js"));
    await until(() => page.doc.querySelector('#match-select option[value="m1"]') !== null, "the match list");
    page.$("match-select").value = "m1";
    page.$("match-select").dispatchEvent(new page.dom.window.Event("change", { bubbles: true }));
    await until(() => page.$("result-state").textContent === "Todavía no hay resultado.", "the saved result");
    expect(Array.from(page.doc.querySelectorAll("#score h2"), (h) => h.textContent)).toEqual([
      "1. Partido",
      "2. Comercios donde se juega",
      "3. Resultado y goleadores",
      "4. Ganadores",
    ]);
  });
});

describe("H50: the voting station, choosing another contest", () => {
  const CATEGORIES = ["CAT_AAAAAAAAAA", "CAT_BBBBBBBBBB"];
  const OTHER = "d1d1d1d1-2222-4333-8444-555555555555";
  const CONTESTS_HERE: Record<string, { name: string; first: number; day: string }> = {
    [CONTEST]: { name: "Concurso uno", first: 810, day: "2027-11-06" },
    [OTHER]: { name: "Concurso dos", first: 830, day: "2027-11-13" },
  };
  const FIELDS = [
    { input: "sRegOpen", instant: "registrationOpensAt", time: "10:00" },
    { input: "sRegClose", instant: "contestantCutoffAt", time: "14:00" },
    { input: "sVoteOpen", instant: "votingOpensAt", time: "15:00" },
    { input: "sVoteClose", instant: "votingClosesAt", time: "20:00" },
  ];
  const instanceOf = (id: string, i: number) => uuid(CONTESTS_HERE[id].first + i);
  const keysOfContest = (id: string) => ({
    contestId: id, ownerUserId: "stub-user", mode: "REHEARSAL", order: CATEGORIES, names: { [CATEGORIES[0]]: "Uno", [CATEGORIES[1]]: "Dos" },
    name: CONTESTS_HERE[id].name, timeZone: "America/New_York", createdAt: "2026-11-21T10:00:00.000Z",
    categories: Object.fromEntries(CATEGORIES.map((k, i) => [k, { instanceId: instanceOf(id, i), sessionId: uuid(CONTESTS_HERE[id].first + 10 + i), hostToken: "host-token" }])),
  });
  const definition = (id: string) => ({
    contestId: id, legacy: false, name: CONTESTS_HERE[id].name, timeZone: "America/New_York", purpose: "REHEARSAL", frozen: false, complete: true, missing: [], registrationOpened: false, retentionDueAt: null,
    schedule: { status: "CONFIRMED", instants: Object.fromEntries(FIELDS.map((f) => [f.instant, { local: `${CONTESTS_HERE[id].day}T${f.time}`, date: CONTESTS_HERE[id].day, time: f.time }])) },
    categories: CATEGORIES.map((k, i) => ({ categoryKey: k, displayName: i ? "Dos" : "Uno", position: i + 1, kind: "INDIVIDUAL", prompt: null, instanceId: instanceOf(id, i) })),
  });

  async function station(holdOther?: Promise<void>) {
    const respond = async (call: Call): Promise<Reply> => {
      const asked = call.url.match(/\/rounds\/([0-9a-f-]{36})\/operator\/(overview|config)$/);
      const id = asked ? Object.keys(CONTESTS_HERE).find((c) => CATEGORIES.some((_k, i) => instanceOf(c, i) === asked[1])) : undefined;
      if (!asked || !id) return { status: 404, json: { code: "NOT_FOUND" } };
      if (asked[2] === "overview") {
        const categoryKey = CATEGORIES[instanceOf(id, 0) === asked[1] ? 0 : 1];
        return { status: 200, json: { contestId: id, categoryKey, roundRole: "PRELIMINARY", isTest: true, sessionState: "LOBBY_OPEN", interactionState: null, opened: false, closed: false, published: false, serverNow: "2027-11-01T00:00:00.000Z", deadlineAt: null, review: null, entries: [] } };
      }
      if (id === OTHER && holdOther) await holdOther;
      return { status: 200, json: { contest: definition(id) } };
    };
    const page = await loadPage({
      html: PAGES.operator,
      query: "",
      respond,
      auth: { status: "authenticated", email: "operador@ensayo.invalid" },
      local: { "cv:operator:contest:v1": JSON.stringify(keysOfContest(CONTEST)), "cv:operator:workspaces:v1": JSON.stringify([keysOfContest(CONTEST), keysOfContest(OTHER)]) },
    });
    opened.push(page.win);
    return page;
  }

  const choose = async (p: Page, id: string) => {
    const select = p.$("#contestSelector") as HTMLSelectElement;
    select.value = id;
    select.dispatchEvent(new p.win.Event("change", { bubbles: true }));
    await p.settle(200);
  };
  const shown = (p: Page) => FIELDS.map((f) => (p.$("#" + f.input) as HTMLInputElement).value);
  const saved = (id: string) => FIELDS.map((f) => `${CONTESTS_HERE[id].day}T${f.time}`);

  it("shows the four times that are saved for it, in each direction", async () => {
    const p = await station();
    await choose(p, OTHER);
    expect(shown(p)).toEqual(saved(OTHER));
    expect((p.$("#sConfirmed") as HTMLInputElement).checked).toBe(true);
    await choose(p, CONTEST);
    expect(shown(p)).toEqual(saved(CONTEST));
    // H58, the other side: with a time to tell, the clock is there.
    expect(p.win.getComputedStyle(p.$("#clockChip")!).display).not.toBe("none");
  });

  it("keeps what the operator already typed when the saved schedule arrives after it", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const p = await station(held);
    await choose(p, OTHER);
    expect(shown(p)).toEqual(["", "", "", ""]); // still being read
    await p.type(p.$("#sRegOpen"), "2027-12-01T08:00");
    release();
    await p.settle(200);
    expect(shown(p)).toEqual(["2027-12-01T08:00", "", "", ""]);
  });
});

describe("H55 and H58: the voting station, signed out", () => {
  const nothingThere = () => ({ status: 404, json: { code: "NOT_FOUND" } });

  it("asking for another code too soon says why, not that something typed is wrong", async () => {
    const reason = "Demasiadas solicitudes. Esperá 30 segundos e intentá de nuevo.";
    const p = await loadPage({
      html: PAGES.operator,
      query: "",
      respond: nothingThere,
      prepare: (w) => {
        w.UrbanoAuth.requestOtp = async () => ({ status: "error", kind: "rate_limited", retryAfterSeconds: 30, message: reason });
      },
    });
    opened.push(p.win);
    await p.type(p.$("#email"), "operador@ensayo.invalid");
    await p.clickSel("#sendEmail");
    expect(p.text("#errorMsg")).toBe(reason);
    expect(p.$("#authCode")).toBeNull();
  });

  // This page has no language module, so the shared component answers in English here, and the stand-ins do the same.
  it("says in Spanish why a code could not be sent", async () => {
    const p = await loadPage({
      html: PAGES.operator,
      query: "",
      respond: nothingThere,
      prepare: (w) => {
        w.UrbanoAuth.requestOtp = async () => ({ status: "error", kind: "network", message: "Couldn't reach the server. Check your connection and try again." });
      },
    });
    opened.push(p.win);
    await p.type(p.$("#email"), "operador@ensayo.invalid");
    await p.clickSel("#sendEmail");
    expect(p.text("#errorMsg")).toBe("No pudimos conectarnos con el servidor. Revisá tu conexión e intentá de nuevo.");
  });

  it.each([
    ["too many tries", { kind: "rate_limited", retryAfterSeconds: 45, message: "Too many requests. Please wait 45 seconds and try again." }, "Demasiadas solicitudes. Esperá 45 segundos e intentá de nuevo."],
    ["too many tries with no time given", { kind: "rate_limited", message: "Too many sign-in requests right now." }, "Hay demasiadas solicitudes de acceso. Intentá más tarde; no hace falta cambiar tus datos."],
    ["no connection", { kind: "network", message: "Couldn't reach the server. Check your connection and try again." }, "No pudimos conectarnos con el servidor. Revisá tu conexión e intentá de nuevo."],
    ["something unclassified", { kind: "unknown", message: "Something went wrong. Please try again." }, "No pudimos comprobar el código. Intentá de nuevo."],
    // the control: the code is called wrong only when that is what happened
    ["the code itself", { kind: "code_invalid", message: "That code isn't valid or has expired." }, "El código no es correcto o ya venció."],
  ])("a code check that fails because of %s says so", async (_why, failure, said) => {
    const p = await loadPage({ html: PAGES.operator, query: "", respond: nothingThere });
    opened.push(p.win);
    await p.type(p.$("#email"), "operador@ensayo.invalid");
    await p.clickSel("#sendEmail");
    p.answerVerify({ status: "error", ...failure });
    await p.type(p.$("#authCode"), "12345678");
    await p.clickSel("#verifyEmail");
    expect(p.text("#errorMsg")).toBe(said);
  });

  it("draws no empty bubble where there is no time to tell", async () => {
    const p = await loadPage({ html: PAGES.operator, query: "", respond: nothingThere });
    opened.push(p.win);
    const clock = p.$("#clockChip")!;
    expect(clock.textContent).toBe("");
    expect(p.win.getComputedStyle(clock).display).toBe("none");
  });
});

/** jsdom does not open dialogs, and the menu is one. */
function dialogs(win: Record<string, any>) {
  win.HTMLDialogElement.prototype.showModal = function (this: any) { this.setAttribute("open", ""); };
  win.HTMLDialogElement.prototype.close = function (this: any) { this.removeAttribute("open"); };
}

describe("pages that only log in: their menu offers no account to create", () => {
  const offered = (doc: any) => (Array.from(doc.querySelectorAll(".ug-drawer .ug-account button")) as any[]).filter((b) => !b.hidden).map((b) => b.textContent);

  /** The menu alone, on a marked page whose header control says what is known about the person. */
  function markedMenu(state: string) {
    const dom = new JSDOM(`<!doctype html><header class="shell-header"><div class="header-tools"><button id="btn-signin" data-urbano-state="${state}"></button></div></header>`, {
      url: "http://localhost/admin.html",
      runScripts: "outside-only",
    });
    opened.push(dom.window);
    const win = dom.window as unknown as Record<string, any>;
    const doc = dom.window.document;
    doc.documentElement.setAttribute("data-urbano-login-only", "");
    dialogs(win);
    win.__auth = { getAccessToken: async () => null, onIdentityReset: () => Promise.resolve(), onAuthStateChange: () => Promise.resolve() };
    win.eval("const UrbanoAuth = window.__auth;\n" + read("urbanoMenu.js"));
    (doc.querySelector(".shell-header .ug-burger") as HTMLElement).click();
    return {
      offered: () => offered(doc),
      profile: doc.querySelector('.ug-drawer a[href="/profile.html"]') as HTMLAnchorElement,
      box: doc.querySelector(".ug-drawer .ug-account") as HTMLElement,
    };
  }

  it("signed out, it offers to log in and nothing else", () => {
    const menu = markedMenu("unauthenticated");
    expect(menu.offered()).toEqual(["Iniciar sesión"]);
    expect(menu.profile.hidden).toBe(true);
  });

  it("with an unfinished account, it offers nothing to finish and keeps the way to the profile", () => {
    const menu = markedMenu("profile_incomplete");
    expect(menu.offered()).toEqual([]);
    expect(menu.box.hidden).toBe(true);
    expect(menu.profile.hidden).toBe(false);
  });

  /** A shipped page with the real language and sign-in modules, and nobody signed in. */
  function signedOut(file: string) {
    const page = pageOf(file, "http://localhost/" + file);
    page.w.supabase = {
      createClient: () => ({
        auth: {
          getSession: async () => ({ data: { session: null }, error: null }),
          onAuthStateChange: (listener: (event: string, session: null) => void) => {
            setTimeout(() => listener("INITIAL_SESSION", null), 0);
            return { data: { subscription: { unsubscribe() {} } } };
          },
        },
      }),
    };
    page.w.fetch = async (to: string) => {
      const body =
        to === "/api/gaming/config" ? { supabaseUrl: "http://supabase.invalid", supabaseAnonKey: "anon-double" }
        : to === "/api/gaming/auth-methods" ? { email: true, phone: false }
        : null;
      return { ok: body !== null, status: body ? 200 : 404, json: async () => body };
    };
    for (const each of ["urbanoI18n.js", "urbanoAuth.js"]) page.run(read(each));
    return page;
  }
  const shownControl = (page: ReturnType<typeof pageOf>) => until(() => page.$("btn-signin").style.visibility === "", "the sign-in control");

  it.each([
    { file: "admin.html", scripts: ["canjesAdmin.js", "adminPortal.js"] },
    { file: "canje-admin.html", scripts: ["canjeAdmin.js"] },
  ])("$file, as it ships: signed out, its menu offers «Iniciar sesión» and no «Crear cuenta»", async ({ file, scripts }) => {
    const page = signedOut(file);
    dialogs(page.w);
    for (const each of [...scripts, "siteShell.js", "urbanoMenu.js"]) page.run(read(each));
    await shownControl(page);
    await pause();
    (page.doc.querySelector(".shell-header .ug-burger") as HTMLElement).click();
    await until(() => !(page.doc.querySelector(".ug-drawer .ug-account") as HTMLElement).hidden, "the ways in");
    expect(page.doc.documentElement.hasAttribute("data-urbano-login-only")).toBe(true);
    expect(offered(page.doc)).toEqual(["Iniciar sesión"]);
  });

  it("a page with the ordinary sign-in window is not marked", async () => {
    const page = signedOut("canje-admin.html");
    page.run('UrbanoAuth.attachSignInButton(document.getElementById("btn-signin"), document.getElementById("auth-status"));');
    expect(page.doc.querySelector("[data-urbano-signin-panel]")).not.toBeNull();
    expect(page.doc.documentElement.hasAttribute("data-urbano-login-only")).toBe(false);
    await shownControl(page);
  });
});

describe("the staff screens speak with vos", () => {
  // The tú forms these screens had, and their close neighbours. Only what is listed here is caught.
  const TU = /(?<![\p{L}])(Usa|Escribe|Elige|Revisa|Vuelve|Intenta|Avisa|[Cc]onsulta con|Toca|recarga la|Pega el|mantén|pégalos|escríbela|Crea el|Créalo|Pídelo|Pídeselo|Confirma que|Inténtalo|termínala|Compruébalo|[Cc]omprueba|[Ee]ntrégalo|entrégaselo|regístralo|pide a|Mira cómo|aprueba cuando|actualiza la|guarda los|cambia sus|Escanea|escribe su|[Pp]uedes|necesitas|quién eres|No confirmes|No lo entregues|vuelvas|agregues)(?![\p{L}])/u;

  it.each([
    "public/adminPortal.js", "public/admin.html", "public/canjes.js", "public/canjes.html", "public/canjeStation.js", "public/canjeAdmin.js",
    "public/canjesAdmin.js", "public/organizersAdmin.js", "public/canje-the-pub.html", "public/canje-admin.html",
    "lib/gaming/redemption-station/http.ts", "lib/gaming/canjes/types.ts", "lib/gaming/canjes/service.ts", "lib/gaming/canjes/http.ts",
    "app/api/gaming/canjes/admin/route.ts",
  ])("%s", (file) => {
    expect(readFileSync(path.join(process.cwd(), file), "utf8").split("\n").filter((line) => TU.test(line))).toEqual([]);
  });

  it("so does the Duel category that did not", () => {
    expect(findCategory("refranes")?.label).toBe("Completá el refrán");
  });
});

describe("the header bar of the portal and of the venue page reaches both edges", () => {
  // jsdom lays nothing out: what is checked is that the rules which widen the bar are there, and take hold of the elements as
  // siteShell.js leaves them.
  it.each(["admin.html", "canjes.html"])("%s", (file) => {
    const dom = new JSDOM(read(file).replace(/<script[\s\S]*?<\/script>/g, ""), { url: "http://localhost/" + file, runScripts: "outside-only" });
    opened.push(dom.window);
    (dom.window as unknown as Record<string, any>).eval(read("siteShell.js"));
    const doc = dom.window.document;
    const css = Array.from(doc.querySelectorAll("style"), (style) => style.textContent).join("\n");
    const bar = css.match(/(body\.ug-site > \.shell-header\.ug-site-header) \{ max-width: none; padding-inline: max\(var\(--ug-page-gutter\)/);
    const mark = css.match(/(body\.ug-site > \.ug-site-header > \.ug-admin-indicator) \{ right: calc\(max\(var\(--ug-page-gutter\)/);
    expect(bar !== null && doc.querySelector(".ug-site-header")!.matches(bar[1])).toBe(true);
    expect(mark !== null && doc.querySelector(".ug-site-header > .ug-admin-indicator")!.matches(mark[1])).toBe(true);
  });
});
