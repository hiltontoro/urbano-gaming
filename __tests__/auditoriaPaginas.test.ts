import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import nextConfig from "../next.config.mjs";

/**
 * The screen audit of 2026-12-30, on the Home, the information pages and the shared header: what was fixed stays fixed.
 * No network, no database: the pages run as shipped against answers made here.
 */

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const markup = (file: string) => read(file).replace(/<script[\s\S]*?<\/script>/g, "");

const windows: JSDOM[] = [];
afterEach(() => {
  while (windows.length) windows.pop()!.window.close();
});

async function until(condition: () => boolean, what: string) {
  for (let i = 0; i < 400; i += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("timed out waiting for " + what);
}

function page(html: string, url: string) {
  const dom = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  windows.push(dom);
  const win = dom.window as any;
  return { win, doc: win.document as Document };
}

describe("old pages nothing links to (H27, H36)", () => {
  it.each([
    ["/poker-host.html", "/poker.html"],
    ["/poker-table.html", "/poker.html"],
    ["/trivia-playtest.html", "/trivia.html"],
    ["/quiz-playtest.html", "/"],
    ["/race.html", "/"],
  ])("%s lands on %s, for now", async (source, destination) => {
    expect(await nextConfig.redirects!()).toContainEqual({ source, destination, permanent: false });
  });
});

describe("Tickets says it is coming before it invites (H4)", () => {
  it("says so above its title, and on the Home's card", () => {
    const tickets = page(markup("public/tickets.html"), "https://gaming.test/tickets.html").doc;
    const soon = tickets.querySelector('[data-i18n="lp.tickets.soon"]')!;
    expect(soon.textContent).toBe("Próximamente");
    expect(soon.compareDocumentPosition(tickets.querySelector("h1")!) & 4).toBe(4); // the title comes after it
    const home = page(markup("public/index.html"), "https://gaming.test/").doc;
    expect(home.querySelector(".tickets-card .tickets-soon")!.textContent).toBe("Próximamente");
  });
});

describe("the URBANO logo does not take a game with it (H59)", () => {
  function logo(file: string, address: string) {
    const { win, doc } = page(markup(file), "https://gaming.test" + address);
    win.eval(read("public/siteShell.js"));
    return doc.querySelector("header.shell-header a.brand-link") as HTMLAnchorElement;
  }

  it.each([
    ["public/sala.html", "/sala.html"],
    ["public/level33.html", "/level33.html"],
    ["public/participant.html", "/participant.html"],
    ["public/host.html", "/host.html"],
    ["public/duelo.html", "/duelo/ABCD"],
    ["public/linea.html", "/cuatro/ABCD"],
    ["public/ajedrez.html", "/ajedrez"],
    ["public/sudoku.html", "/sudoku.html"],
    ["public/fifa-torneo.html", "/fifa-torneo.html"],
  ])("%s: urbanohn.com opens in another tab", (file, address) => {
    const link = logo(file, address);
    expect(link.getAttribute("href")).toBe("https://urbanohn.com/");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener");
  });

  it.each([
    ["public/score.html", "/score.html"],
    ["public/poker.html", "/poker.html"],
    ["public/level33-info.html", "/level33-info.html"],
    ["public/profile.html", "/profile.html"],
  ])("%s: an information page is left as it was", (file, address) => {
    expect(logo(file, address).getAttribute("target")).toBeNull();
  });
});

describe("one way back, with one name (H66)", () => {
  it.each(["profile", "rewards", "leaderboards", "legal"])("%s.html offers «Volver al inicio» once", (name) => {
    const { win, doc } = page(markup(`public/${name}.html`), `https://gaming.test/${name}.html`);
    win.eval(read("public/siteShell.js"));
    const links = Array.from(doc.querySelectorAll(".back-link, .lp-back"));
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["← Volver al inicio", "/"]]);
  });

  it("follows the language of the page", () => {
    const { win, doc } = page(markup("public/profile.html"), "https://gaming.test/profile.html");
    win.eval(read("public/urbanoI18n.js"));
    win.eval(read("public/siteShell.js"));
    win.UrbanoI18n.setLang("en");
    expect(doc.querySelector(".ug-back")!.textContent).toBe("← Back to home");
  });

  it.each(["sala", "level33", "duelo", "sudoku"])("%s.html, a game screen, gets none", (name) => {
    const { win, doc } = page(markup(`public/${name}.html`), `https://gaming.test/${name}.html`);
    win.eval(read("public/siteShell.js"));
    expect(doc.querySelector(".ug-back")).toBeNull();
  });
});

describe("the menu of the other pages offers the ways in (H5, H65)", () => {
  function menu(state: string) {
    const { win, doc } = page(
      `<!doctype html><header class="shell-header"><div class="header-tools"><button id="btn-signin" data-urbano-state="${state}"></button></div></header>`,
      "https://gaming.test/score.html",
    );
    win.HTMLDialogElement.prototype.showModal = function (this: any) {
      this.setAttribute("open", "");
    };
    win.HTMLDialogElement.prototype.close = function (this: any) {
      this.removeAttribute("open");
    };
    const asked: unknown[] = [];
    win.fetch = async () => ({ status: 403 });
    win.__auth = {
      openSignIn: (options: unknown) => {
        asked.push(JSON.parse(JSON.stringify(options ?? null)));
        return true;
      },
      getAccessToken: async () => null,
      onIdentityReset: () => Promise.resolve(),
      onAuthStateChange: () => Promise.resolve(),
    };
    win.eval("const UrbanoAuth = window.__auth;\n" + read("public/urbanoMenu.js"));
    (doc.querySelector(".shell-header .ug-burger") as HTMLElement).click();
    const drawer = doc.querySelector(".ug-drawer") as HTMLElement;
    const box = drawer.querySelector(".ug-account") as HTMLElement;
    const buttons = Array.from(box.querySelectorAll("button"));
    return {
      asked,
      drawer,
      offered: () => (box.hidden ? [] : buttons.filter((b) => !b.hidden).map((b) => b.textContent)),
      press: (words: string) => buttons.find((b) => b.textContent === words)!.click(),
      profile: drawer.querySelector('a[href="/profile.html"]') as HTMLAnchorElement,
    };
  }

  it("signed out: log in and create an account, in place of a profile that does not exist yet", () => {
    const signedOut = menu("unauthenticated");
    expect(signedOut.offered()).toEqual(["Iniciar sesión", "Crear cuenta"]);
    expect(signedOut.profile.hidden).toBe(true);
    signedOut.press("Crear cuenta");
    expect(signedOut.asked).toEqual([{ mode: "register" }]);
    expect(signedOut.drawer.hasAttribute("open")).toBe(false);
  });

  it("an unfinished account is offered its last step, and a signed-in one its profile and the way out, as on the Home", () => {
    expect(menu("profile_incomplete").offered()).toEqual(["Terminá de crear tu cuenta"]);
    const member = menu("authenticated");
    expect(member.offered()).toEqual(["Cerrar sesión"]);
    const links = Array.from(member.drawer.querySelectorAll('a[href="/profile.html"]')) as HTMLAnchorElement[];
    expect(links.filter((a) => !a.closest("[hidden]")).map((a) => a.textContent)).toEqual(["Ver mi perfil"]);
  });
});

describe("the legal page offers a button where it asks to sign in (H62)", () => {
  it("opens the sign-in window, then shows the record of whoever signed in, and takes it away with them", async () => {
    let signedIn = false;
    let opened = 0;
    let changed = () => {};
    let reset = () => {};
    const dom = new JSDOM(read("public/legal.html"), {
      url: "https://gaming.test/legal.html",
      runScripts: "dangerously",
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        const w = window as unknown as Record<string, any>;
        w.eval(read("public/urbanoI18n.js"));
        w.UrbanoAuth = {
          attachSignInButton: () => {},
          getAccessToken: async () => (signedIn ? "stub-token" : null),
          openSignIn: () => {
            opened += 1;
            return true;
          },
          onIdentityChange: async (callback: () => void) => {
            changed = callback;
          },
          onIdentityReset: async (callback: () => void) => {
            reset = callback;
          },
        };
        w.fetch = async (url: string) => ({
          status: 200,
          ok: true,
          json: async () => (String(url).endsWith("/acceptances") ? { acceptances: [] } : { published: false, documents: [] }),
        });
      },
    });
    windows.push(dom);
    const mine = () => dom.window.document.getElementById("legal-mine") as HTMLElement;

    await until(() => !!mine().querySelector("button"), "the sign-in button");
    expect(mine().querySelector("button")!.textContent).toBe("Iniciar sesión o crear cuenta");
    mine().querySelector("button")!.click();
    expect(opened).toBe(1);

    signedIn = true;
    changed();
    await until(() => (mine().textContent ?? "").includes("Todavía no registraste"), "the member's record");
    expect(mine().querySelector("button")).toBeNull();

    reset();
    expect(mine().hidden).toBe(true);
    expect(mine().textContent).toBe("");
  });
});

describe("the public copy (H11, H43, H49)", () => {
  it("speaks to people with voseo on the VS cards", () => {
    const { win } = page("<!doctype html>", "https://gaming.test/");
    win.eval(read("public/urbanoI18n.js"));
    const es = win.UrbanoI18n.dictionary().es as Record<string, string>;
    for (const name of ["quizDuel", "tictactoe", "cuatro", "radar"]) {
      expect(es[`home.play.${name}.desc`], name).toBeTruthy();
      // \b would cut «Poné» after the n: the letters around are checked as letters.
      expect(es[`home.play.${name}.desc`], name).not.toMatch(/(?<!\p{L})(Elige|Pon|Deja|Esconde)(?!\p{L})/u);
    }
  });

  it("describes today's sign-in and translates the past event on the voting page", () => {
    const { win, doc } = page(markup("public/voting.html"), "https://gaming.test/voting.html");
    win.eval(read("public/urbanoI18n.js"));
    const words = (key: string) => doc.querySelector(`[data-i18n="${key}"]`)!.textContent;
    expect(words("lp.voting.step1.body")).toMatch(/correo y tu contraseña/);
    win.UrbanoI18n.setLang("en");
    expect(words("lp.voting.step1.body")).toMatch(/email and password/);
    expect(words("lp.voting.event.title")).toBe("Halloween 2026 · Event over");
    expect(words("lp.voting.winners.title")).toBe("The winning costumes · Halloween 2026");
  });
});

describe("a match time is written once and short (H47)", () => {
  it("day, date and hour; no seconds, and no year while it is this one", () => {
    const source = read("public/soccer-predictions.html").match(/function formatMatchTime\(iso\) \{[\s\S]*?\n\}/)![0];
    const formatMatchTime = new Function("UrbanoI18n", "formatInstant", source + "\nreturn formatMatchTime;")(
      { locale: () => "es-HN", getLang: () => "es" },
      (iso: string) => iso,
    ) as (iso: string) => string;
    const year = new Date().getFullYear();
    const written = formatMatchTime(new Date(year, 5, 10, 14, 0, 0).toISOString());
    expect(written).toMatch(/10 jun/);
    expect(written).toMatch(/2:00/);
    expect(written).not.toMatch(/\d:\d\d:\d\d/);
    expect(written).not.toContain(String(year));
    expect(formatMatchTime(new Date(year - 1, 5, 10, 14, 0, 0).toISOString())).toContain(String(year - 1));
  });
});
