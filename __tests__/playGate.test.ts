import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { accountToken, fakeUrbanoAuth } from "./helpers/players";

/** The account block of the games (public/playGate.js), run as a page runs it. */

const SCRIPT = readFileSync(path.join(process.cwd(), "public/playGate.js"), "utf8");
const I18N = readFileSync(path.join(process.cwd(), "public/urbanoI18n.js"), "utf8");
const windows: Array<{ close(): void }> = [];
afterEach(() => {
  while (windows.length) windows.pop()!.close();
  vi.useRealTimers();
});

/** `lang` loads the site's language module first, as the pages do; without it, the page is one that does not have it. */
function page(account: string | null | "no sign-in module" = "Ana", change?: (auth: ReturnType<typeof fakeUrbanoAuth>) => void, lang?: "es" | "en") {
  const dom = new JSDOM("<body><main></main></body>", { url: "https://gaming.test/", runScripts: "outside-only" });
  windows.push(dom.window);
  const win = dom.window as any;
  const auth = account === "no sign-in module" ? null : fakeUrbanoAuth(win, account);
  if (auth) change?.(auth);
  if (lang) {
    win.eval(I18N);
    win.UrbanoI18n.setLang(lang);
  }
  win.eval(SCRIPT);
  const doc: Document = win.document;
  const action = doc.createElement("button");
  const block = (): HTMLElement => {
    const box = win.PlayGate.block(action) as HTMLElement;
    doc.querySelector("main")!.replaceChildren(box, action);
    return box;
  };
  return { win, doc, auth: auth!, action, block, gate: win.PlayGate };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const said = (box: HTMLElement) => box.textContent!.replace(/\s+/g, " ").trim();

describe("the account block", () => {
  it("waits for the account before offering anything, then says who plays", async () => {
    const { block, action, gate } = page("Ana");
    const box = block();
    expect(said(box)).toBe("Comprobando tu cuenta…");
    expect(action.hidden).toBe(true);
    expect(gate.signedIn()).toBe(false);
    await settled();
    expect(said(box)).toBe("Jugás como Ana");
    expect(action.hidden).toBe(false);
    expect(gate.signedIn()).toBe(true);
    expect(await gate.token()).toBe(accountToken("Ana"));
  });

  it("writes a name as text, never as markup", async () => {
    const { block } = page('<img src=x onerror="1">');
    const box = block();
    await settled();
    expect(box.querySelector("img")).toBeNull();
    expect(box.querySelector("strong")!.textContent).toBe('<img src=x onerror="1">');
  });

  it("signed out, offers the sign-in and follows the person who signs in, and out again", async () => {
    const { block, action, auth, gate } = page(null);
    const box = block();
    await settled();
    expect(said(box)).toBe("Para jugar necesitás tu cuenta URBANO.Iniciar sesión o crear cuenta");
    expect(action.hidden).toBe(true);
    box.querySelector("button")!.click();
    expect(auth.asked).toBe(1);
    expect(await gate.token()).toBeNull();

    auth.signInAs("Ana");
    expect(said(box)).toBe("Jugás como Ana");
    expect(action.hidden).toBe(false);
    auth.signInAs(null);
    expect(action.hidden).toBe(true);
    expect(gate.signedIn()).toBe(false);
  });

  it("asks an unfinished account to finish", async () => {
    const { block, action } = page(null, (auth) => {
      auth.getState = async () => ({ status: "profile_incomplete" }) as any;
    });
    const box = block();
    await settled();
    expect(box.querySelector("button")!.textContent).toBe("Terminar de crear mi cuenta");
    expect(action.hidden).toBe(true);
  });

  it("says when the account could not be read, and reads it again on request", async () => {
    let answered = false;
    const { block, action } = page("Ana", (auth) => {
      const real = auth.getState;
      auth.getState = async () => {
        if (!answered) throw new Error("offline");
        return real();
      };
    });
    const box = block();
    await settled();
    expect(said(box)).toBe("No pudimos comprobar tu cuenta. Revisá tu conexión.Reintentar");
    expect(action.hidden).toBe(true);
    answered = true;
    box.querySelector("button")!.click();
    await settled();
    expect(said(box)).toBe("Jugás como Ana");
  });

  it("offers nothing to play on a page without the sign-in module", async () => {
    const { block, action, gate } = page("no sign-in module");
    const box = block();
    await settled();
    expect(said(box)).toContain("No pudimos comprobar tu cuenta.");
    expect(action.hidden).toBe(true);
    expect(await gate.token()).toBeNull();
  });

  it("keeps the newest screen's block up to date, and builds the sign-in window once", async () => {
    let attached = 0;
    const { block, doc, auth } = page(null, (a) => {
      a.attachSignInButton = () => void (attached += 1);
    });
    const first = block();
    await settled();
    const second = block(); // the screen was drawn again
    expect(first.isConnected).toBe(false);
    auth.signInAs("Luis");
    expect(said(second)).toBe("Jugás como Luis");
    expect(attached).toBe(1);
    expect(doc.querySelectorAll(".pg-holder")).toHaveLength(1);
  });

  it("does not wait forever for a sign-in that never answers", async () => {
    const { block, gate, win } = page("Ana", (auth) => {
      auth.getAccessToken = () => new Promise<string>(() => {});
    });
    block();
    await settled();
    let fire: (() => void) | undefined;
    win.setTimeout = (run: () => void) => {
      fire = run;
      return 0;
    };
    const token = gate.token();
    fire!();
    expect(await token).toBeNull();
  });
});

describe("the account block in English", () => {
  it("says everything in the language chosen on the site", async () => {
    const { block } = page("Ana", undefined, "en");
    const box = block();
    expect(said(box)).toBe("Checking your account…");
    await settled();
    expect(said(box)).toBe("Playing as Ana");

    const out = page(null, undefined, "en");
    const signedOut = out.block();
    await settled();
    expect(said(signedOut)).toBe("You need your URBANO account to play.Sign in or create an account");

    const unfinished = page(null, (auth) => void (auth.getState = async () => ({ status: "profile_incomplete" }) as any), "en");
    const halfway = unfinished.block();
    await settled();
    expect(halfway.querySelector("button")!.textContent).toBe("Finish creating my account");

    const offline = page("Ana", (auth) => void (auth.getState = async () => Promise.reject(new Error("offline"))), "en");
    const unread = offline.block();
    await settled();
    expect(said(unread)).toBe("We couldn't check your account. Check your connection.Try again");
  });

  it("draws the block on screen again when the language changes, and keeps what it knows", async () => {
    const { block, action, auth, win } = page(null, undefined, "es");
    const box = block();
    await settled();
    expect(said(box)).toContain("Para jugar necesitás tu cuenta URBANO.");

    win.UrbanoI18n.setLang("en");
    expect(said(box)).toBe("You need your URBANO account to play.Sign in or create an account");
    expect(action.hidden).toBe(true); // a change of language never opens the way to play
    box.querySelector("button")!.click();
    expect(auth.asked).toBe(1);

    auth.signInAs("Ana");
    win.UrbanoI18n.setLang("es");
    expect(said(box)).toBe("Jugás como Ana");
    expect(action.hidden).toBe(false);

    action.hidden = true; // hidden by the page for a reason of its own
    win.UrbanoI18n.setLang("en");
    expect(said(box)).toBe("Playing as Ana");
    expect(action.hidden).toBe(true);
  });
});
