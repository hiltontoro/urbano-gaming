import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** public/urbanoMenu.js: the shared header pieces. The server, not this file, decides who may use the portal; here only what is drawn. */
const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const SOURCE = read("urbanoMenu.js");
const tick = () => new Promise((r) => setTimeout(r, 20));

async function load(opts: { pathname?: string; token?: string | null; status?: number; ownMenu?: boolean; account?: "header" | "home"; phone?: boolean; dialogs?: boolean }) {
  // The two places a page keeps its sign-in control: in the header's account group, or (the Home) in its own anchor.
  const group = opts.account === "header"
    ? '<div class="account-group"><a id="account-link" href="/profile.html" hidden></a><button id="btn-signin">Iniciar sesión / Crear cuenta</button></div>'
    : "";
  const anchor = opts.account === "home" ? '<div class="auth-anchor"><button id="btn-signin" hidden>Iniciar sesión / Crear cuenta</button></div>' : "";
  const dom = new JSDOM(
    `<!doctype html><header class="shell-header">${opts.ownMenu ? '<button class="menu-btn"></button>' : ""}<div class="header-tools">${group}</div>${anchor}</header>`,
    { url: "https://gaming.example" + (opts.pathname ?? "/poker.html"), runScripts: "outside-only" },
  );
  const window = dom.window as any;
  window.HTMLDialogElement.prototype.showModal = opts.dialogs === false ? undefined : function (this: any) { this.setAttribute("open", ""); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  window.matchMedia = (media: string) => ({ media, matches: opts.phone !== false });
  const calls: string[] = [];
  let reset = () => {};
  window.fetch = async (url: string) => { calls.push(url); return { status: opts.status ?? 200 }; };
  window.__auth = {
    getAccessToken: async () => opts.token ?? null,
    onIdentityReset: (cb: () => void) => { reset = cb; return Promise.resolve(); },
    onAuthStateChange: () => Promise.resolve(),
  };
  window.eval("const UrbanoAuth = window.__auth;\n" + SOURCE);
  await tick();
  const q = (selector: string) => window.document.querySelector(selector);
  return { window, q, calls, reset: () => reset() };
}

describe("shared menu", () => {
  // Founder, 2026-12-14: the same header on a phone and on a computer.
  it("draws the menu button, the account icon and the hidden language selector without waiting for a narrow screen", async () => {
    const css = (await load({ account: "header" })).q("style[data-urbano-menu-style]").textContent as string;
    const narrowOnly = css.split("\n").filter((line) => line.startsWith("@media (max-width:899px)"));
    expect(narrowOnly).toEqual(["@media (max-width:899px){.shell-header{padding-bottom:8px}}"]);
    expect(css).toMatch(/^\.ug-burger\{display:inline-flex;/m);
    expect(css).toMatch(/^\.ug-has-drawer \.header-tools \.lang-switch\{display:none\}$/m);
    expect(css).toMatch(/^\.shell-header\.ug-account-icons\{[^}]*display:grid;/m);
  });

  it("shows the URBANO logo in place of the square mark and the word, inside the same link", async () => {
    const window = new JSDOM(`<!doctype html><header class="shell-header"><div class="brand"><a class="brand-link" href="https://urbanohn.com/" aria-label="URBANO"><span class="brand-mark-wrap"><img class="brand-mark" src="/urbano-mark.svg" alt=""></span> <span class="brand-word">URBANO</span></a><a class="brand-badge" href="/">Gaming</a></div></header>`, { url: "https://gaming.example/score.html", runScripts: "outside-only" }).window as any;
    window.eval(SOURCE);
    const link = window.document.querySelector(".brand-link");
    expect(link.getAttribute("href")).toBe("https://urbanohn.com/");
    expect(Array.from(link.children).map((e: any) => [e.getAttribute("src"), e.getAttribute("alt")])).toEqual([["/assets/brand/urbano-horizontal.png", "URBANO"]]);
    expect(link.textContent).toBe("");
    expect(window.document.querySelector(".brand-badge").textContent).toBe("Gaming");
    expect(existsSync(path.join(process.cwd(), "public/assets/brand/urbano-horizontal.png"))).toBe(true);
  });

  // The logo is on every page. It was 4824 px wide and 895 KB; it is never drawn wider than 192 CSS px.
  it("keeps the logo file light and still sharp on a 3x phone screen", () => {
    const png = readFileSync(path.join(process.cwd(), "public/assets/brand/urbano-horizontal.png"));
    expect(png.length).toBeLessThan(60_000);
    expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(576); // the width field of the PNG header
  });

  it("adds a menu only where the page has none", async () => {
    expect((await load({})).q(".ug-burger")).not.toBeNull();
    expect((await load({ ownMenu: true })).q(".ug-burger")).toBeNull();
  });

  it("shows Admin only when the server answers 200, and drops it when the person changes", async () => {
    const owner = await load({ token: "t" });
    expect(owner.calls).toEqual(["/api/gaming/admin-portal/access"]);
    expect(owner.q(".ug-admin-pill").hidden).toBe(false);
    owner.reset();
    expect(owner.q(".ug-admin-pill").hidden).toBe(true);

    for (const status of [401, 403, 503]) {
      expect((await load({ token: "t", status })).q(".ug-admin-pill").hidden).toBe(true);
    }
    const guest = await load({ token: null });
    expect(guest.calls).toEqual([]);
    expect(guest.q(".ug-admin-pill").hidden).toBe(true);
  });

  describe("the account icon, at every width", () => {
    const signedIn = (page: Awaited<ReturnType<typeof load>>) => {
      const link = page.q("#account-link");
      const control = page.q("#btn-signin");
      link.textContent = "Hola, Ana";
      link.hidden = false;
      control.setAttribute("data-urbano-state", "authenticated");
      control.insertAdjacentHTML("afterend", '<a data-urbano-signout href="#">Cerrar sesión</a>');
      const presses: number[] = [];
      page.q("[data-urbano-signout]").addEventListener("click", () => presses.push(1));
      return { link, control, presses };
    };
    // false when something called preventDefault, so the press did not follow the link
    const press = (page: Awaited<ReturnType<typeof load>>, element: any) =>
      element.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true }));

    it("is drawn where this header has an account control, and not on the Home or a header without one", async () => {
      const page = await load({ account: "header" });
      expect(page.q(".shell-header").classList.contains("ug-account-icons")).toBe(true);
      expect(page.q(".ug-account-menu")).not.toBeNull();
      const css = page.q("style[data-urbano-menu-style]").textContent as string;
      // /urbanoAuth.js hides the control with an inline style, so the only rule allowed to force anything is the sign-out one.
      expect(css.match(/!important/g)).toHaveLength(1);
      expect(css).toContain("[data-urbano-signout]{display:none !important}");

      for (const other of [{ account: "home" as const, ownMenu: true }, {}]) {
        const without = await load(other);
        expect(without.q(".shell-header").classList.contains("ug-account-icons")).toBe(false);
        expect(without.q(".ug-account-menu")).toBeNull();
      }
    });

    it("signed in, a press opens the account choices instead of leaving, and Sign out is the header's own", async () => {
      const page = await load({ account: "header" });
      const { link, presses } = signedIn(page);
      expect(press(page, link)).toBe(false);
      expect(page.q(".ug-account-menu").hasAttribute("open")).toBe(true);
      expect(page.q("#ug-account-hello").textContent).toBe("Hola, Ana");
      expect(page.q('.ug-account-menu a[href="/profile.html"]')).not.toBeNull();

      page.q(".ug-account-menu button").click();
      expect(presses).toHaveLength(1);
      expect(page.q(".ug-account-menu").hasAttribute("open")).toBe(false);
    });

    it("signed out it does not get in the way; signed in on a computer it opens the choices too (one header at every width)", async () => {
      const phone = await load({ account: "header" });
      phone.q("#btn-signin").setAttribute("data-urbano-state", "unauthenticated");
      expect(press(phone, phone.q("#btn-signin"))).toBe(true);
      expect(phone.q(".ug-account-menu").hasAttribute("open")).toBe(false);

      const computer = await load({ account: "header", phone: false });
      const { link } = signedIn(computer);
      expect(press(computer, link)).toBe(false);
      expect(computer.q(".ug-account-menu").hasAttribute("open")).toBe(true);
    });

    it("leaves the header as it was in a browser without dialogs, which gets no menu button to make room for", async () => {
      const page = await load({ account: "header", dialogs: false });
      expect(page.q(".shell-header").classList.contains("ug-account-icons")).toBe(false);
      expect(page.q(".ug-account-menu")).toBeNull();
      expect(page.q(".ug-burger")).toBeNull();
    });

    it("on the portal too: its own Sign out is what the choices press, and no Admin button is asked for", async () => {
      const page = await load({ account: "header", pathname: "/admin.html", token: "t" });
      let pressed = 0;
      const own = page.window.document.createElement("button");
      own.id = "btn-signout";
      own.addEventListener("click", () => { pressed += 1; });
      page.q(".account-group").appendChild(own);
      [...page.window.document.querySelectorAll(".ug-account-menu button")].forEach((b: any) => b.click());
      expect(pressed).toBe(1);
      expect(page.q(".ug-admin-pill")).toBeNull();
      expect(page.calls).toEqual([]);
    });

    it("closes the choices the moment the person changes, so nobody is greeted by another's name or signs them out", async () => {
      const page = await load({ account: "header" });
      const { link } = signedIn(page);
      press(page, link);
      expect(page.q(".ug-account-menu").hasAttribute("open")).toBe(true);
      page.reset();
      expect(page.q(".ug-account-menu").hasAttribute("open")).toBe(false);
    });

    it("says that the link opens a dialog, on a phone and on a computer", async () => {
      expect((await load({ account: "header" })).q("#account-link").getAttribute("aria-haspopup")).toBe("dialog");
      expect((await load({ account: "header", phone: false })).q("#account-link").getAttribute("aria-haspopup")).toBe("dialog");
    });

    it("offers the portal in the account choices to the owner only", async () => {
      const owner = await load({ account: "header", token: "t" });
      expect(owner.q('.ug-account-menu a[href="/admin.html"]').hidden).toBe(false);
      const member = await load({ account: "header", token: "t", status: 403 });
      expect(member.q('.ug-account-menu a[href="/admin.html"]').hidden).toBe(true);
    });
  });

  it("is loaded by every page with the shared header, except the frozen Halloween one", () => {
    for (const page of ["index", "leaderboards", "legal", "poker", "profile", "rewards", "sala", "score", "soccer-predictions", "trivia", "voting", "admin", "become-a-host", "host-applications-admin", "community-voting-round", "community-voting-round-operator"]) {
      expect(read(page + ".html")).toMatch(/<script src="\/urbanoMenu\.js(?:\?[^"]*)?"><\/script>/);    }
  });
});

// The screen audit of 2026-12-30 (H5): the menu changed from page to page. It is now the Home's, on every page with the shared header.
describe("the menu of the other pages is the Home's", () => {
  const home = new JSDOM(read("index.html").replace(/<script[\s\S]*?<\/script>/g, "")).window.document.querySelector("#menu")!;
  const words = (selector: string) => Array.from(home.querySelectorAll(selector)).map((e) => e.textContent!.trim());
  const CONTROL = (state: string, extra = "") =>
    `<div class="header-tools"><div class="lang-switch"></div><button id="btn-signin" data-urbano-state="${state}">${state === "authenticated" ? "Hola, Ana" : "Iniciar sesión"}</button>${extra}</div>`;

  async function menu(o: { header?: string; auth?: Record<string, any> | null; pathname?: string; loginOnly?: boolean }) {
    const dom = new JSDOM(`<!doctype html><header class="shell-header">${o.header ?? ""}</header>`, { url: "https://gaming.example" + (o.pathname ?? "/rewards.html"), runScripts: "outside-only" });
    const window = dom.window as any;
    window.HTMLDialogElement.prototype.showModal = function (this: any) { this.setAttribute("open", ""); };
    window.HTMLDialogElement.prototype.close = function (this: any) { this.removeAttribute("open"); };
    window.matchMedia = () => ({ matches: true });
    const auth = o.auth === undefined ? { state: "unauthenticated" } : o.auth;
    window.fetch = async () => ({ status: auth?.owner ? 200 : 403 });
    if (auth) {
      window.__auth = {
        getAccessToken: async () => (auth.state === "authenticated" ? "t" : null),
        onIdentityReset: (cb: () => void) => { auth.reset = cb; return Promise.resolve(); },
        onAuthStateChange: () => Promise.resolve(),
        getState: async () => ({ status: auth.state, displayName: auth.name }),
        openSignIn: () => true,
        signOut: async () => { auth.signedOut = (auth.signedOut ?? 0) + 1; return auth.fails ? { status: "error", message: "No se pudo cerrar la sesión." } : {}; },
      };
    }
    if (o.loginOnly) window.document.documentElement.setAttribute("data-urbano-login-only", ""); // the staff's pages
    window.eval(read("urbanoI18n.js"));
    window.eval((auth ? "var UrbanoAuth = window.__auth;\n" : "") + SOURCE);
    await tick();
    window.document.querySelector(".ug-burger").click();
    await tick();
    const drawer = window.document.querySelector(".ug-drawer");
    const shown = (selector: string) => (Array.from(drawer.querySelectorAll(selector)) as any[]).filter((e) => !e.closest("[hidden]") && e.textContent.trim()).map((e) => e.textContent.trim());
    const press = async (label: string) => { (Array.from(drawer.querySelectorAll("a,button")) as any[]).find((e) => e.textContent === label && !e.closest("[hidden]")).click(); await tick(); };
    return { window, drawer, auth: auth as Record<string, any>, shown, press };
  }

  it("signed out: the Home's brand, places, ways in and language, in that order", async () => {
    const page = await menu({ header: CONTROL("unauthenticated") });
    expect(page.drawer.querySelector(".ug-brand .ug-tag").textContent).toBe(home.querySelector(".menu-brand .tag")!.textContent);
    expect(page.drawer.querySelector(".ug-brand img").getAttribute("src")).toBe(home.querySelector(".menu-brand img")!.getAttribute("src"));
    expect(page.shown(".ug-nav a")).toEqual(words(".menu-nav a"));
    expect(page.shown(".ug-account button")).toEqual(words('[data-account-when="signed-out"]'));
    expect(page.shown(".ug-langs p")).toEqual(words(".menu-lang-label"));
    expect(page.shown("a,button,p")).toEqual(["Inicio", "Experiencias", "Premios", "Iniciar sesión", "Crear cuenta", "Idioma", "Español", "English"]);
    // The page you are on is marked and has no arrow; the others point onwards.
    const links = Array.from(page.drawer.querySelectorAll(".ug-nav a")) as any[];
    expect(links.filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.textContent)).toEqual(["Premios"]);
    expect(links.map((a) => !!a.querySelector("svg"))).toEqual([true, true, false, true]);
  });

  it("signed in: the greeting, the profile and the way out, and the portal for the owner only", async () => {
    let pressed = 0;
    const page = await menu({ header: CONTROL("authenticated", '<a data-urbano-signout href="#">Cerrar sesión</a>'), auth: { state: "authenticated", owner: true } });
    page.window.document.querySelector("[data-urbano-signout]").addEventListener("click", () => { pressed += 1; });
    expect(page.shown(".ug-foot a,.ug-account button,.ug-account p")).toEqual(["Hola, Ana", "Ver mi perfil", "Cerrar sesión", "Acceso admin"]);
    expect(page.shown(".ug-nav a")).toEqual(["Inicio", "Experiencias", "Premios"]);
    await page.press("Cerrar sesión");
    expect(pressed).toBe(1); // the header's own way out, with its error handling
    expect(page.drawer.hasAttribute("open")).toBe(false);

    const member = await menu({ header: CONTROL("authenticated"), auth: { state: "authenticated" } });
    expect(member.shown(".ug-account a")).toEqual(["Ver mi perfil"]);
  });

  it("on a game, which has no header button: the account module greets and signs out, and a failure is said", async () => {
    const page = await menu({ auth: { state: "authenticated", name: "<b>Beto</b>", fails: true }, pathname: "/radar.html" });
    expect(page.shown(".ug-account p")).toEqual(["Hola, <b>Beto</b>"]); // a name is text, never markup
    expect(page.drawer.querySelector(".ug-account b")).toBeNull();
    await page.press("Cerrar sesión");
    expect(page.auth.signedOut).toBe(1);
    expect(page.drawer.hasAttribute("open")).toBe(true);
    expect(page.shown(".ug-note")).toEqual(["No se pudo cerrar la sesión."]);
    page.auth.fails = false;
    await page.press("Cerrar sesión");
    expect(page.drawer.hasAttribute("open")).toBe(false);
  });

  it("a change of language with the menu open greets in that language (a game has no header button that would say it)", async () => {
    const page = await menu({ header: '<div class="header-tools"><div class="lang-switch"></div></div>', auth: { state: "authenticated", name: "Ana" }, pathname: "/radar.html" });
    expect(page.shown(".ug-account p")).toEqual(["Hola, Ana"]);
    page.drawer.querySelector('[data-lang="en"]').click();
    await tick();
    expect(page.shown(".ug-account p")).toEqual(["Hi, Ana"]);
  });

  it("where only logging in is offered, that one button takes the whole row", async () => {
    const only = await menu({ header: CONTROL("unauthenticated"), loginOnly: true });
    expect(only.shown(".ug-account button")).toEqual(["Iniciar sesión"]);
    expect(only.drawer.querySelector(".ug-account button:not([hidden])").classList.contains("ug-wide")).toBe(true);
    const both = await menu({ header: CONTROL("unauthenticated") });
    expect(both.drawer.querySelector(".ug-account button:not([hidden])").classList.contains("ug-wide")).toBe(false);
  });

  it("closes when the person changes: it may be greeting the previous one, with their way out", async () => {
    const page = await menu({ auth: { state: "authenticated", name: "Ana" } });
    expect(page.drawer.hasAttribute("open")).toBe(true);
    page.auth.reset();
    expect(page.drawer.hasAttribute("open")).toBe(false);
  });

  it("offers no account and no profile on a page without accounts (a big screen, the staff's station)", async () => {
    const page = await menu({ auth: null, pathname: "/pantalla.html" });
    expect(page.shown("a,button,p")).toEqual(["Inicio", "Experiencias", "Premios"]);
  });

  it("keeps the plain profile link while it cannot be known who is here", async () => {
    const page = await menu({ header: CONTROL("unavailable") });
    expect(page.shown(".ug-nav a")).toEqual(["Inicio", "Experiencias", "Premios", "Ver mi perfil"]);
    expect(page.shown(".ug-account button")).toEqual([]);
  });

  it("has the same rules in the linked stylesheet as in the script", async () => {
    const injected = (await load({})).q("style[data-urbano-menu-style]").textContent as string;
    expect(read("urbanoMenu.css").trim()).toBe(injected.trim());
  });
});
