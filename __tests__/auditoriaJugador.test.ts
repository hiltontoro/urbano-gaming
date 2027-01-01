import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.setConfig({ testTimeout: 20_000 }); // each case loads a whole page with its scripts, on a machine that may be busy

/**
 * Screen audit of 2026-12-30: the player's join screen (public/participant.html).
 *
 *   H28          at a Poker table without a session, «Sign in» did nothing: the page's only account window lived inside a hidden box.
 *   H30, H61     that window was in English on a Spanish page: the page did not load /urbanoI18n.js.
 *   H31          «(you)» and the waiting line after joining stayed in English.
 *   H34          the «you need your account» box stayed after signing in.
 *   H23/H37/H60  signed out the screen asked to «pick a name», and signed in it showed a name that could not be changed.
 *
 * The page is loaded whole, with the real account window, language modules and table module, each where the page itself loads it.
 * Only the network and the sign-in provider are made up.
 */

const read = (file: string) => readFileSync(path.join(process.cwd(), "public", file), "utf8");
const PAGE = read("participant.html");
// The scripts these cases need. The others stay as tags, which jsdom does not fetch.
const SCRIPTS = ["urbanoI18n.js", "urbanoAuth.js", "sessionSync.js", "pokerParticipant.js", "sessionSpanish.js"];
const scriptTag = (file: string) => new RegExp(`<script src="/${file.replace(".", "\\.")}(\\?[^"]*)?"></script>`);

/** The text with `from` replaced. A `from` that is not there is a mistake in this file, never a passing case. */
function swap(text: string, from: string | RegExp, to: string) {
  const swapped = text.replace(from, () => to);
  if (swapped === text) throw new Error(`participant.html has no ${from}`);
  return swapped;
}

/** The page with those scripts written into it, so that they run when, and in the order, the page loads them. */
function withScripts(page: string, scripts = SCRIPTS) {
  return scripts.reduce((html, file) => swap(html, scriptTag(file), `<script>${read(file).replace(/<\/script/gi, "<\\/script")}</script>`), page);
}

// The page as it was: the account window built inside a box at the end of the page that stays hidden, and left there.
const OLD_BOX =
  '<aside id="trivia-account-entry" hidden><p>Para jugar Trivia necesitás tu cuenta URBANO.</p>' +
  '<button type="button" id="trivia-signin">Iniciar sesión / Crear cuenta</button><span id="trivia-signin-status" role="status"></span></aside>';
function pageAsItWas() {
  let html = swap(PAGE, /<div class="card join-account" id="trivia-account-entry" hidden>[\s\S]*?<\/div>/, "");
  html = swap(html, '<script src="/urbanoAuth.js"></script>', `${OLD_BOX}\n<script src="/urbanoAuth.js"></script>`);
  html = swap(html, 'document.getElementById("trivia-account-entry").hidden = signedIn;', "");
  return swap(html, "document.body.appendChild(part);", "");
}

const SESSION = { access_token: "synthetic-token", user: { id: "auth-maya", email: "maya@example.test" } };

const open: Array<{ close(): void }> = [];
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 20)); // what is still on its way finishes before its window goes
  while (open.length) open.pop()!.close();
});

async function until(what: string, check: () => unknown) {
  for (let tries = 0; tries < 300; tries += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never happened: ${what}`);
}

type Options = { html?: string; signedIn?: boolean; room?: "POKER_TABLE" | "SESSION"; join?: [number, object]; member?: object | null };

const MAYA = { gamingMemberId: "gm-maya", displayName: "Maya" };

function load({ html = withScripts(PAGE), signedIn = false, room = "POKER_TABLE", join: joinReply = [404, {}], member = MAYA }: Options = {}) {
  const posts: Array<{ url: string; body: unknown }> = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => {
    if (!/Not implemented/.test(String(error?.message))) console.error(error);
  });
  const dom = new JSDOM(html, {
    url: "http://localhost/participant.html",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const w = window as any;
      let current: typeof SESSION | null = signedIn ? SESSION : null;
      const listeners: Array<(event: string, session: unknown) => void> = [];
      const change = (next: typeof SESSION | null, event: string) => {
        current = next;
        listeners.forEach((listener) => listener(event, current));
      };
      w.scrollTo = () => {};
      w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
      w.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
      w.supabase = { createClient: () => ({ auth: {
        // Like the real client, a new listener is told about the session that is already there.
        onAuthStateChange: (listener: any) => {
          listeners.push(listener);
          w.setTimeout(() => listener("INITIAL_SESSION", current), 0);
          return { data: { subscription: { unsubscribe() {} } } };
        },
        getSession: async () => ({ data: { session: current }, error: null }),
        signInWithPassword: async () => {
          change(SESSION, "SIGNED_IN");
          return { data: { session: current }, error: null };
        },
        signOut: async () => {
          change(null, "SIGNED_OUT");
          return { error: null };
        },
      } }) };
      const reply = (status: number, json: unknown) => ({ ok: status < 300, status, json: async () => json });
      w.fetch = async (url: string, init: any = {}) => {
        if (url === "/api/gaming/config") return reply(200, { supabaseUrl: "http://127.0.0.1:1", supabaseAnonKey: "synthetic-anon" });
        if (url === "/api/gaming/auth-methods") return reply(200, { email: true, phone: false });
        if (url === "/api/gaming/member") return reply(200, { gamingMember: member });
        if (init.method === "POST") posts.push({ url, body: JSON.parse(init.body) });
        if (url === "/api/rooms/ABC234") return reply(200, { roomCode: "ABC234", runtimeType: room, runtimeId: "r1" });
        if (url === "/api/gaming/poker/tables/ABC234/seats") return reply(200, { maxSeats: 5, seats: [] });
        if (url === "/api/sessions/ABC234/join") return reply(joinReply[0], joinReply[1]);
        return reply(404, { error: "not in this test" });
      };
    },
  });
  open.push(dom.window);
  const w = dom.window as any;
  const q = (selector: string) => w.document.querySelector(selector) as any;
  const panel = () => q("[data-urbano-signin-panel]");
  const box = () => q("#trivia-account-entry");
  const button = () => q("#trivia-signin");
  /** What keeps an element off the screen: the first of itself and its ancestors that is hidden. Null when it can be seen. */
  const hiddenBy = (element: any) => {
    for (let node = element; node; node = node.parentElement) {
      if (node.hasAttribute("hidden") || w.getComputedStyle(node).display === "none") return node;
    }
    return null;
  };
  /** The fields the join screen is asking for. */
  const asked = () => (Array.from(w.document.querySelectorAll("#join-panel input")) as any[]).filter((input) => !hiddenBy(input)).map((input) => input.id);
  const join = async (code: string) => {
    q("#p-roomCode").value = code;
    await w.joinSession();
  };
  const openWindow = async (opener: any = button()) => {
    opener.click();
    await until("the account window opens", () => panel().style.display === "block");
  };
  /** Signs in the way a person does, in the open window. */
  const signIn = () => {
    q("[data-urbano-signin-panel] [data-contact]").value = "maya@example.test";
    q("[data-urbano-signin-panel] [data-password]").value = "synthetic-pass-1";
    q("[data-urbano-signin-panel] [data-password-submit]").click();
  };
  return { w, q, panel, box, button, hiddenBy, asked, join, openWindow, signIn, posts };
}

type Page = ReturnType<typeof load>;
// The account window has heard that nobody is signed in: from here on it does not redraw itself under the test.
const heard = (page: Page) => until("the account is read", () => page.button().getAttribute("data-urbano-state") === "unauthenticated");
const signedOut = async (page: Page) => {
  await heard(page);
  await until("the box is offered", () => !page.box().hidden);
};

describe("H28: signing in from the Poker seat choice", () => {
  const PICKER_BUTTON = "#poker-seat-picker [data-sign-in]";
  async function tapSignIn(page: Page) {
    await heard(page);
    await page.join("ABC234");
    await until("the seat choice offers to sign in", () => page.q(PICKER_BUTTON) && !page.q(PICKER_BUTTON).hidden);
    expect(page.panel().style.display).toBe("none");
    await page.openWindow(page.q(PICKER_BUTTON));
  }

  it("opens a window that can be seen, and signing in there names who will sit", async () => {
    const page = load();
    await tapSignIn(page);
    expect(page.hiddenBy(page.panel())).toBeNull();
    expect(page.hiddenBy(page.q("[data-urbano-signin-backdrop]"))).toBeNull();
    page.signIn();
    await until("the window closes and the seat choice is drawn again for the account",
      () => page.panel().style.display === "none" && page.q("#poker-seat-picker .pk-history-name")?.textContent === "Maya");
    expect(page.q(PICKER_BUTTON).hidden).toBe(true);
  });

  it("negative control: with the window left inside a hidden box, as before, the same tap shows nothing", async () => {
    const page = load({ html: withScripts(pageAsItWas()) });
    await tapSignIn(page);
    expect(page.hiddenBy(page.panel())?.id).toBe("trivia-account-entry");
  });
});

describe("H23, H37, H60 and H34: what the join screen asks", () => {
  it("signed out: says an account is needed and offers it, asks for no name, and drops the box once the person signs in", async () => {
    const page = load();
    await signedOut(page);
    expect(page.hiddenBy(page.button())).toBeNull();
    expect(page.asked()).toEqual(["p-roomCode"]);
    expect(page.q("#join-panel").textContent).not.toMatch(/pick a name|elegí un nombre/i);
    await page.openWindow();
    page.signIn();
    await until("the window closes and the box goes", () => page.panel().style.display === "none" && page.box().hidden);
    expect(page.asked()).toEqual(["p-roomCode"]);
    expect(page.q("#ja-name-block").hidden).toBe(true);
  });

  it("signed in: asks only for the room code, and joins under the account's name", async () => {
    const page = load({ signedIn: true, room: "SESSION", join: [409, { error: "Session is in ROUND_ACTIVE, not LOBBY_OPEN." }] });
    await until("the account's name is read", () => page.q("#p-displayName").value === "Maya");
    expect(page.box().hidden).toBe(true);
    expect(page.asked()).toEqual(["p-roomCode"]);
    await page.join("ABC234");
    expect(page.posts).toEqual([{ url: "/api/sessions/ABC234/join", body: { displayName: "Maya" } }]);
    expect(page.asked()).toEqual(["p-roomCode"]);
  });

  it("gives the name field back when a room asks somebody without an account for a name", async () => {
    const page = load({ room: "SESSION", join: [400, { error: "Display name cannot be empty." }] });
    await signedOut(page);
    await page.join("ABC234");
    expect(page.asked()).toEqual(["p-roomCode", "p-displayName"]);
  });

  it("a Trivia room's refusal is answered by signing in: the notice goes with the box", async () => {
    const page = load({ room: "SESSION", join: [401, { code: "TRIVIA_ACCOUNT_REQUIRED" }] });
    await signedOut(page);
    await page.join("ABC234");
    expect(page.q("#status-banner").style.display).toBe("block");
    await page.openWindow();
    page.signIn();
    await until("the notice goes", () => page.q("#status-banner").style.display === "none" && page.box().hidden);
  });
});

describe("a Quiz room asks for the account too (Founder, 2026-12-31)", () => {
  const SIGN_IN = "Iniciá sesión con tu cuenta URBANO y volvé a tocar Entrar.";
  const FINISH = "Terminá de crear tu cuenta URBANO y volvé a tocar Entrar.";
  const banner = (page: Page) => page.q("#status-banner");
  const says = (page: Page, words: string) => until(`the notice says «${words}»`, () => banner(page).textContent === words);
  // Trivia's (i) comes from its own script; it is what tells a Trivia screen apart from the others here.
  const withTriviaRules = () => withScripts(PAGE, [...SCRIPTS, "triviaReglas.js"]);
  const triviaInfo = (page: Page) => page.q("#questionProgressLabel + .on-page");

  it("signed out: its refusal is said in Spanish with no word about Trivia, the way in is on screen, and signing in clears it", async () => {
    const page = load({ html: withTriviaRules(), room: "SESSION", join: [401, { code: "QUIZ_ACCOUNT_REQUIRED" }] });
    await signedOut(page);
    await page.join("ABC234");
    await says(page, SIGN_IN);
    expect(banner(page).style.display).toBe("block");
    expect(page.hiddenBy(page.button())).toBeNull();
    expect(page.q("#join-panel").textContent).not.toMatch(/trivia/i);
    expect(triviaInfo(page)?.hidden ?? true).toBe(true);
    await page.openWindow();
    page.signIn();
    await until("the notice goes", () => banner(page).style.display === "none" && page.box().hidden);
  });

  it("control: a Trivia room's refusal reads the same and also puts up Trivia's rules", async () => {
    const page = load({ html: withTriviaRules(), room: "SESSION", join: [401, { code: "TRIVIA_ACCOUNT_REQUIRED" }] });
    await signedOut(page);
    await page.join("ABC234");
    await says(page, SIGN_IN);
    expect(triviaInfo(page)?.hidden).toBe(false);
  });

  it.each(["QUIZ_ACCOUNT_REQUIRED", "TRIVIA_ACCOUNT_REQUIRED"])("%s with an account still to be finished asks to finish it, not to sign in", async (code) => {
    const page = load({ signedIn: true, member: null, room: "SESSION", join: [401, { code }] });
    await until("the account is read", () => page.button().getAttribute("data-urbano-state") === "profile_incomplete");
    await page.join("ABC234");
    await says(page, FINISH);
    expect(page.button().textContent).toBe("Terminá de crear tu cuenta");
    expect(page.hiddenBy(page.button())).toBeNull();
  });
});

describe("H30, H61: the account window speaks the page's language", () => {
  const SPANISH = "Entrá con tu correo y tu contraseña.";
  const ENGLISH = "Sign in with your email and password.";

  it("loads the language module before the account module", () => {
    expect(PAGE.search(scriptTag("urbanoI18n.js"))).toBeGreaterThan(-1);
    expect(PAGE.search(scriptTag("urbanoI18n.js"))).toBeLessThan(PAGE.search(scriptTag("urbanoAuth.js")));
  });

  it("is in Spanish", async () => {
    const page = load();
    await signedOut(page);
    await page.openWindow();
    expect(page.panel().textContent).toContain(SPANISH);
  });

  it("follows the page's own language menu", async () => {
    const page = load();
    await signedOut(page);
    page.q('[data-session-lang="en"]').click();
    expect(page.button().textContent).toBe("Log in / Create account");
    await page.openWindow();
    expect(page.panel().textContent).toContain(ENGLISH);
  });

  it("negative control: without the language module the same window is in English", async () => {
    const page = load({ html: withScripts(swap(PAGE, scriptTag("urbanoI18n.js"), ""), SCRIPTS.slice(1)) });
    await signedOut(page);
    await page.openWindow();
    expect(page.panel().textContent).toContain(ENGLISH);
  });
});

describe("H31: the marks a player reads are in Spanish", () => {
  it("translates «(you)» beside a name and the waiting line, and leaves the names as typed", () => {
    // The markup the page builds: the standings row (a name that is also a word of the page's) and the line after joining.
    const dom = new JSDOM(
      '<!doctype html><body><div id="standingsList"><div class="standing-name">Join <span class="you">(you)</span></div></div>' +
        "<div class=\"waiting\">You're in as <strong>Maya</strong>. Waiting for the host to lock the lobby…</div></body>",
      { url: "http://localhost/participant.html", runScripts: "outside-only" },
    );
    open.push(dom.window);
    (dom.window as any).eval(read("sessionSpanish.js"));
    const text = (selector: string) => dom.window.document.querySelector(selector)!.textContent;
    expect(text(".standing-name")).toBe("Join (vos)");
    expect(text(".waiting")).toBe("Entraste como Maya. Esperando que el anfitrión cierre el lobby…");
  });
});

describe("the join screen has a way back to the start", () => {
  const back = (page: Page) => page.q("#join-panel a.join-back");

  it("is on the entry screen and follows the page's language", async () => {
    const page = load();
    await signedOut(page);
    expect(page.hiddenBy(back(page))).toBeNull();
    expect(back(page).getAttribute("href")).toBe("/");
    expect(back(page).textContent).toBe("← Volver al inicio");
    page.q('[data-session-lang="en"]').click();
    expect(back(page).textContent).toBe("← Back to home");
  });

  it("is not offered from inside a room", async () => {
    const seat = { sessionId: "s1", sessionState: "LOBBY_OPEN", participantId: "p1", participantToken: "synthetic", displayName: "Maya", gamingMemberId: "gm-maya" };
    const page = load({ signedIn: true, room: "SESSION", join: [201, seat] });
    await until("the account's name is read", () => page.q("#p-displayName").value === "Maya");
    await page.join("ABC234");
    expect(page.hiddenBy(page.q("#game-panels"))).toBeNull();
    expect(page.hiddenBy(back(page))?.id).toBe("join-panel");
  });
});
