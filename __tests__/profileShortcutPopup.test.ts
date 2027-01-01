import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * public/siteShell.js on the pages with no sign-in control (rooms, tables, the host screen, the VS games): the account button opens
 * a small popup where the person is, and the profile opens in another tab, so the game is not left (Founder, 2026-12-27).
 * The real page files and the real header scripts run; only the account module and the dialog are stand-ins.
 */
const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const SHELL = read("siteShell.js");
const MENU = read("urbanoMenu.js");
const SESSION = read("sessionSpanish.js");
const tick = () => new Promise((r) => setTimeout(r, 20));

const SESSION_PAGES = ["participant.html", "host.html"];
const GAME_PAGES = [...SESSION_PAGES, "ajedrez.html", "duelo.html", "linea.html", "radar.html", "cruza.html"];
// The screens whose menu is sessionSpanish.js's own: the two room screens and the two older Poker pages.
const ROOM_SCREENS = [...SESSION_PAGES, "poker-host.html", "poker-table.html"];

type State = { status: string; displayName?: string };

async function load(page: string, opts: { state?: State | (() => Promise<State>); accounts?: boolean; dialogs?: boolean; lang?: "en"; owner?: boolean } = {}) {
  const dom = new JSDOM(read(page), { url: "http://127.0.0.1/" + page, runScripts: "outside-only" });
  const window = dom.window as any;
  window.HTMLDialogElement.prototype.showModal = opts.dialogs === false ? undefined : function (this: any) { this.setAttribute("open", ""); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  window.matchMedia = (media: string) => ({ media, matches: true, addEventListener() {}, removeEventListener() {} });
  // "owner": the server says this account may enter the administration portal.
  window.fetch = async () => ({ ok: !!opts.owner, status: opts.owner ? 200 : 401, json: async () => ({}) });
  const resets: Array<() => void> = [];
  let asked = 0;
  const state = opts.state ?? { status: "authenticated", displayName: "Ana_prueba" };
  window.__auth = {
    getState: () => { asked += 1; return typeof state === "function" ? state() : Promise.resolve(state); },
    getAccessToken: async () => (opts.owner ? "token" : null),
    onIdentityReset: (cb: () => void) => { resets.push(cb); return Promise.resolve(); },
    onAuthStateChange: () => Promise.resolve(),
  };
  const prefix = opts.accounts === false ? "" : "const UrbanoAuth = window.__auth;\n";
  if (ROOM_SCREENS.includes(page)) window.eval(SESSION);
  window.eval(prefix + SHELL);
  window.eval(prefix + MENU);
  if (opts.lang) window.document.documentElement.lang = opts.lang;
  await tick();
  const q = (selector: string) => window.document.querySelector(selector);
  const press = async (element: any, init: Record<string, boolean> = {}) => {
    const followed = element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    await tick();
    return followed;
  };
  // jsdom cannot follow a link: this says whether anything on the page cancelled the press, and cancels it itself afterwards.
  const follows = async (link: any) => {
    let cancelled: boolean | undefined;
    const last = (event: any) => { cancelled = event.defaultPrevented; event.preventDefault(); };
    window.addEventListener("click", last);
    await press(link);
    window.removeEventListener("click", last);
    return cancelled === false;
  };
  const popup = () => q("dialog.ug-account-menu");
  const shownName = () => {
    const name = popup()?.querySelector(".pk-choice-name");
    return name && !name.parentElement.hidden ? name.textContent : null;
  };
  return { window, q, press, follows, popup, shownName, asked: () => asked, reset: () => resets.forEach((cb) => cb()) };
}

describe("the account button of a game page", () => {
  // The username in the popup comes from the account module, so each of these pages has to load it.
  it.each(GAME_PAGES)("%s: loads the account module the popup reads the username from", (page) => {
    expect(read(page)).toMatch(/<script src="\/urbanoAuth\.js/);
  });

  it.each(GAME_PAGES)("%s: opens a popup with the username instead of leaving the page, and the profile opens in another tab", async (page) => {
    const view = await load(page);
    const button = view.q(".ug-site-header .ug-profile-shortcut");
    expect(button).not.toBeNull();
    expect(view.popup()).toBeNull(); // nothing is built or asked for until it is pressed
    expect(view.asked()).toBe(0);

    expect(await view.press(button)).toBe(false); // the link is not followed
    expect(view.popup().hasAttribute("open")).toBe(true);
    expect(view.shownName()).toBe("Ana_prueba");
    const link = view.popup().querySelector("a");
    expect([link.getAttribute("href"), link.target, link.rel]).toEqual(["/profile.html", "_blank", "noopener"]);
    expect(link.textContent).toContain("Ver mi perfil");
    expect(view.popup().textContent).toContain("Se abre en otra pestaña");
    expect(view.popup().querySelectorAll("button")).toHaveLength(0); // no "sign out" in the middle of a game
    expect(view.popup().querySelectorAll("a")).toHaveLength(1);
    expect([button.getAttribute("aria-haspopup"), button.getAttribute("aria-label")]).toEqual(["dialog", "Mi cuenta"]);
    view.window.close();
  });

  it.each(GAME_PAGES)("%s: the menu drawer's profile link opens in another tab too, and only that link", async (page) => {
    const view = await load(page);
    const drawer = view.q("dialog.ug-drawer");
    const profile = drawer.querySelector('a[href="/profile.html"]');
    expect(await view.follows(profile)).toBe(true); // followed, in the other tab
    expect([profile.target, profile.rel]).toEqual(["_blank", "noopener"]);
    const others = [...drawer.querySelectorAll('a:not([href="/profile.html"])')] as any[];
    expect(others.length).toBeGreaterThan(0);
    for (const other of others) {
      other.addEventListener("click", (event: any) => event.preventDefault()); // jsdom cannot follow it
      await view.press(other);
      expect(other.getAttribute("target")).toBeNull();
    }
    view.window.close();
  });

  it("closes on a press outside it and on following the link, and asks again each time it is opened", async () => {
    const view = await load("ajedrez.html");
    const button = view.q(".ug-profile-shortcut");
    await view.press(button);
    await view.press(view.popup().querySelector("p")); // inside: stays
    expect(view.popup().hasAttribute("open")).toBe(true);
    await view.press(view.popup()); // the dimmed page reports the dialog itself
    expect(view.popup().hasAttribute("open")).toBe(false);
    await view.press(button);
    expect(await view.follows(view.popup().querySelector("a"))).toBe(true); // followed, in the other tab
    expect(view.popup().hasAttribute("open")).toBe(false);
    expect(view.asked()).toBe(2);
    expect(view.window.document.querySelectorAll("dialog.ug-account-menu")).toHaveLength(1);
    view.window.close();
  });

  it("offers to sign in when nobody is signed in, with no name", async () => {
    const view = await load("linea.html", { state: { status: "unauthenticated" } });
    await view.press(view.q(".ug-profile-shortcut"));
    expect(view.popup().hasAttribute("open")).toBe(true);
    expect(view.shownName()).toBeNull();
    expect(view.popup().querySelector("a").textContent).toContain("Iniciar sesión");
    expect(view.popup().querySelector("a").target).toBe("_blank");
    view.window.close();
  });

  it.each([
    ["an account still to be finished", { state: { status: "profile_incomplete" } }],
    ["a lookup that fails", { state: () => Promise.reject(new Error("offline")) }],
    ["a page without the account module", { accounts: false }],
  ])("keeps the way to the profile with %s", async (_label, opts) => {
    const view = await load("radar.html", opts);
    await view.press(view.q(".ug-profile-shortcut"));
    expect(view.popup().hasAttribute("open")).toBe(true);
    expect(view.shownName()).toBeNull();
    expect(view.popup().querySelector("a").textContent).toContain("Ver mi perfil");
    view.window.close();
  });

  it("writes the username as text", async () => {
    const view = await load("duelo.html", { state: { status: "authenticated", displayName: '<img src=x onerror="window.__ran=1">' } });
    await view.press(view.q(".ug-profile-shortcut"));
    expect(view.shownName()).toBe('<img src=x onerror="window.__ran=1">');
    expect(view.popup().querySelector("img")).toBeNull();
    view.window.close();
  });

  // sessionSpanish.js translates the English words of a room as they are drawn; a username that is also a word stays as written.
  it("does not translate a username on the room screen", async () => {
    const view = await load("participant.html", { state: { status: "authenticated", displayName: "Player" } });
    expect(view.window.document.documentElement.lang).toBe("es");
    await view.press(view.q(".ug-profile-shortcut"));
    await tick();
    expect(view.shownName()).toBe("Player");
    view.window.close();
  });

  it("speaks English on an English page", async () => {
    const view = await load("ajedrez.html", { lang: "en" });
    await view.press(view.q(".ug-profile-shortcut"));
    expect(view.popup().getAttribute("aria-label")).toBe("My account");
    expect(view.popup().querySelector("a").textContent).toContain("View my profile");
    expect(view.popup().textContent).toContain("Opens in another tab");
    view.window.close();
  });

  it("never leaves the previous person's name: a change of person closes it and drops an answer still on its way", async () => {
    let answer: (state: State) => void = () => {};
    const view = await load("ajedrez.html", { state: () => new Promise<State>((resolve) => { answer = resolve; }) });
    await view.press(view.q(".ug-profile-shortcut"));
    expect(view.popup().hasAttribute("open")).toBe(true); // on screen before any answer
    view.reset();
    expect(view.popup().hasAttribute("open")).toBe(false);
    answer({ status: "authenticated", displayName: "Persona_anterior" });
    await tick();
    expect(view.popup().textContent).not.toContain("Persona_anterior");
    view.window.close();
  });

  it("only the last press paints: a slow earlier answer does not replace a newer one", async () => {
    const answers: Array<(state: State) => void> = [];
    const view = await load("ajedrez.html", { state: () => new Promise<State>((resolve) => { answers.push(resolve); }) });
    const button = view.q(".ug-profile-shortcut");
    await view.press(button);
    await view.press(view.popup());
    await view.press(button);
    answers[1]({ status: "authenticated", displayName: "Nueva" });
    answers[0]({ status: "authenticated", displayName: "Vieja" });
    await tick();
    expect(view.shownName()).toBe("Nueva");
    view.window.close();
  });

  it("forgets the name it showed: the next opening starts empty, for whoever is signed in by then", async () => {
    let current: () => Promise<State> = () => Promise.resolve({ status: "authenticated", displayName: "Primera" });
    const view = await load("ajedrez.html", { state: () => current() });
    const button = view.q(".ug-profile-shortcut");
    await view.press(button);
    expect(view.shownName()).toBe("Primera");
    view.reset();
    current = () => new Promise<State>(() => {}); // no answer yet
    await view.press(button);
    expect(view.popup().hasAttribute("open")).toBe(true);
    expect(view.shownName()).toBeNull();
    view.window.close();
  });

  it("is drawn under the button that was pressed", async () => {
    const view = await load("ajedrez.html");
    const button = view.q(".ug-profile-shortcut");
    button.getBoundingClientRect = () => ({ bottom: 58, right: 374 });
    Object.defineProperty(view.window.document.documentElement, "clientWidth", { value: 390, configurable: true });
    await view.press(button);
    expect([view.popup().style.top, view.popup().style.right]).toEqual(["66px", "16px"]);
    expect(view.popup().id).toBe("ug-account-popup"); // duelo.js and race.html close it by this name
    view.window.close();
  });

  it("leaves a press with Ctrl or Cmd to the browser, which opens the profile in another tab", async () => {
    const view = await load("ajedrez.html");
    const button = view.q(".ug-profile-shortcut");
    for (const key of ["ctrlKey", "metaKey", "shiftKey"]) expect(await view.press(button, { [key]: true })).toBe(true);
    expect(view.popup()).toBeNull();
    expect([button.target, button.rel]).toEqual(["_blank", "noopener"]);
    view.window.close();
  });

  it("opens the profile in another tab where the browser has no dialogs", async () => {
    const view = await load("ajedrez.html", { dialogs: false });
    const button = view.q(".ug-profile-shortcut");
    expect(await view.press(button)).toBe(true);
    expect([button.getAttribute("href"), button.target, button.rel]).toEqual(["/profile.html", "_blank", "noopener"]);
    expect(view.popup()).toBeNull();
    view.window.close();
  });

  // The party-game rooms already had a popup (public/urbanoMenu.js); what replaced the room was the profile link inside it.
  it.each(["sala.html", "level33.html"])("%s: the profile links of the popup and the drawer open in another tab, and nothing else does", async (page) => {
    const view = await load(page);
    expect(view.q(".ug-profile-shortcut")).toBeNull(); // the page keeps its own control
    const menu = view.q("dialog.ug-account-menu");
    const links = [menu.querySelector('a[href="/profile.html"]'), view.q('dialog.ug-drawer a[href="/profile.html"]'), view.q("#account-link")];
    for (const link of links) {
      link.addEventListener("click", (event: any) => event.preventDefault()); // jsdom cannot follow it
      await view.press(link);
      expect([link.target, link.rel]).toEqual(["_blank", "noopener"]);
    }
    for (const other of view.window.document.querySelectorAll('dialog a:not([href="/profile.html"])') as any) {
      other.addEventListener("click", (event: any) => event.preventDefault());
      await view.press(other);
      expect(other.getAttribute("target")).toBeNull();
    }
    view.window.close();
  });

  it("leaves the past event page and the other pages with their own account control as they were", async () => {
    const past = await load("halloween-2026.html");
    const link = past.q(".ug-profile-shortcut");
    expect(link.getAttribute("target")).toBeNull();
    expect(link.getAttribute("aria-haspopup")).toBeNull();
    past.window.close();

    for (const page of ["score.html", "trivia.html"]) {
      const view = await load(page);
      expect(view.q(".ug-profile-shortcut")).toBeNull();
      const profile = view.q('dialog.ug-drawer a[href="/profile.html"]');
      expect(await view.follows(profile)).toBe(true);
      expect(profile.getAttribute("target")).toBeNull();
      view.window.close();
    }
  });
});

// Screen audit of 2026-12-30 (H5/H65): the menu of these screens offered «Ver mi perfil» to somebody with no session.
describe("the menu of a room screen, by who is there", () => {
  const OUT = { status: "unauthenticated" };
  /** The words of the menu's links and buttons that are on screen, in order. */
  const offered = (view: Awaited<ReturnType<typeof load>>) =>
    [...view.q("dialog.ug-drawer").querySelectorAll(".ug-link:not([data-home]):not([data-experiences])")].filter((node: any) => !node.closest("[hidden]")).map((node: any) => node.textContent);
  const openMenu = (view: Awaited<ReturnType<typeof load>>) => view.press(view.q(".ug-site-header .menu-btn"));

  it.each(ROOM_SCREENS)("%s: loads the account module the menu asks", (page) => {
    expect(read(page)).toMatch(/<script src="\/urbanoAuth\.js/);
  });

  it.each(ROOM_SCREENS)("%s: signed out it offers signing in and creating the account, in place of the profile", async (page) => {
    const view = await load(page, { state: OUT });
    await openMenu(view);
    expect(view.q("dialog.ug-drawer").hasAttribute("open")).toBe(true);
    expect(offered(view)).toEqual(["Premios", "Iniciar sesión", "Crear cuenta"]);
    view.window.close();
  });

  it.each(ROOM_SCREENS)("%s: an account still to be finished is offered just that", async (page) => {
    const view = await load(page, { state: { status: "profile_incomplete" } });
    await openMenu(view);
    expect(offered(view)).toEqual(["Premios", "Terminá de crear tu cuenta"]);
    view.window.close();
  });

  // Negative control for the two above, and the cases where nothing is known: the profile stays, with no way in beside it.
  it.each([
    ["signed in", { state: { status: "authenticated", displayName: "Ana" } }],
    ["a lookup that fails", { state: () => Promise.reject(new Error("offline")) }],
    ["a page without the account module", { accounts: false }],
  ])("keeps the profile and offers no way in when %s", async (_label, opts) => {
    const view = await load("participant.html", opts);
    await openMenu(view);
    expect(offered(view)).toEqual(["Premios", "Ver mi perfil"]);
    view.window.close();
  });

  it("opens the sign-in window on the page, each button on its own journey, and closes the menu", async () => {
    const view = await load("participant.html", { state: OUT });
    const asked: unknown[] = [];
    view.window.__auth.openSignIn = (options: unknown) => { asked.push(JSON.parse(JSON.stringify(options ?? null))); return true; };
    const profile = view.q('dialog.ug-drawer a[href="/profile.html"]');
    let followed = 0;
    profile.addEventListener("click", (event: any) => { followed += 1; event.preventDefault(); });
    for (const words of ["Iniciar sesión", "Crear cuenta"]) {
      await openMenu(view);
      await view.press([...view.window.document.querySelectorAll("dialog.ug-drawer .ug-account button")].find((b: any) => b.textContent === words));
      expect(view.q("dialog.ug-drawer").hasAttribute("open")).toBe(false);
    }
    expect(asked).toEqual([{ mode: "login" }, { mode: "register" }]);
    expect(followed).toBe(0);
    view.window.close();
  });

  it("goes to the profile, in another tab, from a page that has no sign-in window of its own", async () => {
    const view = await load("poker-table.html", { state: OUT });
    view.window.__auth.openSignIn = () => false; // urbanoAuth.js answers this where no sign-in button was attached
    const profile = view.q('dialog.ug-drawer a[href="/profile.html"]');
    let followed: string[] = [];
    profile.addEventListener("click", (event: any) => { followed.push(profile.target); event.preventDefault(); });
    await openMenu(view);
    await view.press(view.q("dialog.ug-drawer .ug-account button"));
    expect(followed).toEqual(["_blank"]);
    view.window.close();
  });

  it("speaks English when the menu is put in English, and asks again each time it is opened", async () => {
    let state = OUT;
    const view = await load("host.html", { state: () => Promise.resolve(state) });
    await openMenu(view);
    await view.press(view.q('dialog.ug-drawer [data-session-lang="en"]'));
    expect(offered(view)).toEqual(["Rewards", "Log in", "Create account"]);
    state = { status: "authenticated" };
    await openMenu(view);
    expect(offered(view)).toEqual(["Rewards", "My profile"]);
    view.window.close();
  });

  // These screens draw their menu from their own dialog: it takes the shape of the other pages' menu, which is the Home's (H5).
  const places = (view: Awaited<ReturnType<typeof load>>) => [...view.q("dialog.ug-drawer").querySelectorAll(".ug-nav a")].filter((node: any) => !node.hidden) as any[];
  const words = (nodes: any[]) => nodes.map((node) => node.textContent);

  it.each(ROOM_SCREENS)("%s: the brand on top, then the places, and the account and the language at the foot", async (page) => {
    const view = await load(page, { state: OUT });
    await openMenu(view);
    const drawer = view.q("dialog.ug-drawer");
    const inner = drawer.querySelector(".ug-drawer-inner");
    expect([...inner.children].map((node: any) => node.className)).toEqual(["ug-top", "ug-nav", "ug-foot"]);
    expect(inner.querySelector(".ug-top [data-close]")).not.toBeNull();
    expect(words(places(view))).toEqual(["Inicio", "Experiencias", "Premios"]);
    expect(places(view).every((node) => node.classList.contains("ug-link") && node.querySelector("svg"))).toBe(true);
    // The page's own menu styles are for a page without the shell: with it, they would shrink the menu to a narrow column.
    expect(view.window.getComputedStyle(inner).maxWidth).not.toBe("560px");
    drawer.classList.remove("ug-drawer");
    expect(view.window.getComputedStyle(inner).maxWidth).toBe("560px");
    view.window.close();
  });

  it.each(SESSION_PAGES)("%s: signed in, the profile is at the foot, with the way to the portal for its owner", async (page) => {
    const view = await load(page, { owner: true });
    await openMenu(view);
    const drawer = view.q("dialog.ug-drawer");
    const foot = () => [...drawer.querySelectorAll(".ug-account a")].filter((node: any) => !node.closest("[hidden]")) as any[];
    expect(words(foot())).toEqual(["Ver mi perfil", "Acceso admin"]);
    expect(foot()[0].classList.contains("ug-wide")).toBe(true);
    expect(words(places(view))).toEqual(["Inicio", "Experiencias", "Premios"]);
    // In the other language only the words change: each place keeps its arrow.
    await view.press(drawer.querySelector('[data-session-lang="en"]'));
    expect(words(places(view))).toEqual(["Home", "Experiences", "Rewards"]);
    expect(places(view).every((node) => node.querySelector("svg"))).toBe(true);
    expect(words(foot())).toEqual(["My profile", "Admin access"]);
    expect(drawer.querySelector(".ug-langs p").textContent).toBe("Language");
    view.window.close();
  });

  it("an account still to be finished: that one button takes the whole row", async () => {
    const view = await load("host.html", { state: { status: "profile_incomplete" } });
    await openMenu(view);
    const shown = [...view.q("dialog.ug-drawer").querySelectorAll(".ug-account button")].filter((node: any) => !node.closest("[hidden]")) as any[];
    expect(words(shown)).toEqual(["Terminá de crear tu cuenta"]);
    expect(shown[0].classList.contains("ug-wide")).toBe(true);
    view.window.close();
  });
});
