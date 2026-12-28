import { readFileSync } from "node:fs";
import path from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dayAt } from "../lib/palabra/day";
import { InMemoryPalabraRepository } from "../lib/palabra/db/inMemoryRepository";
import { plain } from "../lib/palabra/words";

/**
 * public/palabra.html as shipped, played on its own keyboard. Its requests go through the real route and game code on
 * in-memory storage, so what the page sends is judged as in production.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");
const HTML = read("public/palabra.html");
const SCRIPT = read("public/palabra.js");

const shared = vi.hoisted(() => ({ repo: null as any }));
vi.mock("@/lib/palabra/db/supabaseRepository", () => ({ SupabasePalabraRepository: class { constructor() { return shared.repo; } } }));
vi.mock("@/lib/gaming/predictions/httpAuth", async () => {
  const { NextResponse } = await import("next/server");
  return {
    getSupabaseCredentials: () => ({ url: "http://supabase.test", serviceKey: "test" }),
    requireGamingMember: async (request: Request) => {
      const member = /^Bearer token-(\w+)$/.exec(request.headers.get("authorization") || "")?.[1];
      return member ? { gamingMemberId: member } : { errorResponse: NextResponse.json({ error: "no" }, { status: 401 }) };
    },
  };
});

const opened: JSDOM[] = [];
beforeEach(() => {
  shared.repo = new InMemoryPalabraRepository();
});
afterEach(() => {
  while (opened.length) opened.pop()!.window.close();
});

async function until(condition: () => boolean, what = "condition") {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("timed out waiting for " + what);
}

async function open(options: { member?: string; profileUnfinished?: boolean; english?: boolean } = {}) {
  const dom = new JSDOM(HTML.replace(/<script[\s\S]*?<\/script>/g, ""), {
    url: "https://gaming.test/palabra.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  opened.push(dom);
  const win = dom.window as any;
  const doc = win.document as Document;
  const errors: unknown[] = [];
  win.addEventListener("error", (event: any) => errors.push(event.error ?? event.message));

  let member = options.member ?? null;
  const watchers: Array<(state: unknown) => void> = [];
  const wrongs: Array<() => void> = [];
  let readable = true;
  const identity = () =>
    member ? { status: "authenticated", gamingMemberId: member } : { status: options.profileUnfinished ? "profile_incomplete" : "unauthenticated" };
  const attached: string[] = [];
  win.__auth = {
    getState: async () => { if (!readable) throw new Error("unreadable"); return identity(); },
    onRememberedMemberWrong: (callback: () => void) => { wrongs.push(callback); },
    onIdentityChange: async (callback: (state: unknown) => void) => { watchers.push(callback); },
    onIdentityReset: async () => {},
    getAccessToken: async () => (member ? "token-" + member : null),
    attachSignInButton: (button: HTMLElement) => { attached.push(button.id); },
  };
  const requests: string[] = [];
  win.fetch = async (url: string, init: any = {}) => {
    requests.push(`${init.method || "GET"} ${url}`);
    const route = await import("../app/api/gaming/palabra/route");
    const request = new Request("https://gaming.test" + url, { method: init.method, headers: init.headers, body: init.body });
    return init.method === "POST" ? route.POST(request) : route.GET(request);
  };
  let language = options.english ? "en" : "es";
  const listeners: Array<() => void> = [];
  win.UrbanoI18n = { getLang: () => language, onChange: (callback: () => void) => { listeners.push(callback); } };
  let confetti = 0;
  win.ugConfetti = () => { confetti += 1; };
  // As in a browser: urbanoAuth.js declares `const UrbanoAuth`, which is a global name and NOT a property of window.
  win.eval("const UrbanoAuth = window.__auth;\n" + SCRIPT);

  const node = (id: string) => doc.getElementById(id) as HTMLButtonElement;
  const page = {
    win,
    doc,
    errors,
    attached,
    requests,
    node,
    confetti: () => confetti,
    text: (id: string) => node(id).textContent ?? "",
    key: (key: string) => doc.querySelector<HTMLButtonElement>(`#keys [data-key="${key}"]`)!,
    tap: (word: string) => Array.from(word).forEach((letter) => page.key(letter).click()),
    enter: () => page.key("enter").click(),
    row: (i: number) => Array.from(doc.querySelectorAll(`#board .pl-row:nth-child(${i + 1}) .pl-tile`)),
    letters: (i: number) => page.row(i).map((tile) => tile.textContent).join(""),
    marked: (i: number) => page.row(i).every((tile) => /\b(hit|near|miss)\b/.test(tile.className)),
    press: (key: string, from: Element = doc.body) => from.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true })),
    ready: () => until(() => !node("keys").hidden || !node("result").hidden, "today's game"),
    answer: async () => plain(await shared.repo.wordFor(dayAt(new Date()))),
    async others() {
      const answer = await page.answer();
      return ["fuego", "playa", "nieve", "queso", "tigre", "barco", "libro"].filter((word) => word !== answer);
    },
    async guess(word: string) {
      const before = doc.querySelectorAll("#board .pl-row .pl-tile.hit, #board .pl-row .pl-tile.near, #board .pl-row .pl-tile.miss").length;
      page.tap(word);
      page.enter();
      await until(() => doc.querySelectorAll("#board .pl-row .pl-tile.hit, #board .pl-row .pl-tile.near, #board .pl-row .pl-tile.miss").length > before, "the marks of " + word);
    },
    /** What the page was told from memory cannot be confirmed: asking again fails. */
    rememberedWrong() {
      readable = false;
      wrongs.forEach((callback) => callback());
    },
    signIn(id: string | null) {
      member = id;
      watchers.forEach((watcher) => watcher(identity()));
    },
    speak(next: string) {
      language = next;
      listeners.forEach((listener) => listener());
    },
  };
  return page;
}

describe("URBANO Palabra, signed out", () => {
  it("asks for the account, sends nothing and takes no letters", async () => {
    const page = await open();
    await until(() => !page.node("gate").hidden, "the gate");
    expect(page.text("gate-title")).toBe("Para jugar necesitás tu cuenta");
    expect(page.node("keys").hidden).toBe(true);
    page.press("p");
    page.press("Enter");
    expect(page.letters(0)).toBe("");
    expect(page.requests).toEqual([]);
    let pressed = 0;
    page.doc.getElementById("btn-signin")!.addEventListener("click", () => { pressed += 1; });
    page.node("btn-gate").click();
    expect(pressed).toBe(1);
    expect(page.errors).toEqual([]);
  });

  it("asks for the account again when what was remembered cannot be confirmed", async () => {
    const page = await open({ member: "ana" });
    await page.ready();
    page.rememberedWrong();
    await until(() => !page.node("gate").hidden, "the gate");
    expect(page.node("keys").hidden).toBe(true);
    expect(page.errors).toEqual([]);
  });

  it("hangs the sign-in button in the header, so there is a way in", async () => {
    const page = await open();
    await until(() => !page.node("gate").hidden, "the gate");
    expect(page.attached).toEqual(["btn-signin"]);
  });

  it("asks to finish the profile when that is what is missing", async () => {
    const page = await open({ profileUnfinished: true });
    await until(() => !page.node("gate").hidden, "the gate");
    expect(page.text("gate-body")).toBe("Completá tu perfil para jugar.");
  });

  it("opens today's word the moment somebody signs in, and clears it when they leave", async () => {
    const page = await open();
    await until(() => !page.node("gate").hidden, "the gate");
    page.signIn("ana");
    await page.ready();
    expect(page.node("gate").hidden).toBe(true);
    await page.guess((await page.others())[0]);
    page.signIn(null);
    expect(page.node("gate").hidden).toBe(false);
    expect(page.letters(0)).toBe("");
    expect(page.node("keys").hidden).toBe(true);
    page.signIn("beto");
    await page.ready();
    expect(page.letters(0)).toBe(""); // somebody else's tries are not theirs
  });
});

describe("URBANO Palabra, playing", () => {
  it("types, sends and marks a try, on the board and on the keys", async () => {
    const page = await open({ member: "ana" });
    await page.ready();
    expect(page.text("number")).toMatch(/^· #-?\d+$/);
    const [first] = await page.others();
    page.tap(first);
    page.press("Backspace");
    expect(page.letters(0)).toBe(first.slice(0, 4));
    page.enter();
    expect(page.text("say")).toBe("Faltan letras.");
    page.press(first[4].toUpperCase());
    page.press("Enter");
    await until(() => page.marked(0), "the marks");
    expect(page.letters(0)).toBe(first);
    const answer = await page.answer();
    Array.from(first).forEach((letter, i) => {
      expect(page.row(0)[i].classList.contains("hit")).toBe(answer[i] === letter);
      expect(page.key(letter).className).toMatch(answer.includes(letter) ? /\b(hit|near)\b/ : /\bmiss\b/);
    });
    expect(page.node("result").hidden).toBe(true);
    expect(page.errors).toEqual([]);
  });

  it("says when a word is not in the list or was already tried, and spends nothing", async () => {
    const page = await open({ member: "ana" });
    await page.ready();
    page.tap("xxxxx");
    page.enter();
    await until(() => page.text("say") === "Esa palabra no está en la lista.", "the refusal");
    for (let i = 0; i < 5; i++) page.key("erase").click();
    const [first] = await page.others();
    await page.guess(first);
    page.tap(first);
    page.enter();
    await until(() => page.text("say") === "Ya probaste esa palabra.", "the repeat");
    expect(page.letters(1)).toBe("");
    expect((await shared.repo.plays("ana"))[0].guesses).toEqual([first]);
  });

  it("wins: shows the word, the streak and the squares to share, with confetti", async () => {
    const page = await open({ member: "ana" });
    await page.ready();
    const [first] = await page.others();
    await page.guess(first);
    await page.guess(await page.answer());
    await until(() => !page.node("result").hidden, "the result");
    expect(page.text("result-title")).toBe("¡La sacaste en 2!");
    expect(plain(page.text("answer"))).toBe(await page.answer());
    expect([page.text("st-played"), page.text("st-rate"), page.text("st-streak"), page.text("st-best")]).toEqual(["1", "100%", "1", "1"]);
    expect(page.doc.querySelectorAll("#dist li")).toHaveLength(6);
    expect(page.doc.querySelector("#dist li.mine b")!.textContent).toBe("2");
    expect(page.node("result").classList.contains("ug-win")).toBe(true);
    expect(page.node("keys").hidden).toBe(true);
    expect(Array.from(page.doc.querySelectorAll<HTMLElement>("#board .pl-row")).filter((row) => !row.hidden)).toHaveLength(2); // only the tried rows
    expect(page.confetti()).toBe(1);
    expect(page.text("next")).toMatch(/^Próxima palabra en \d\d:\d\d:\d\d$/);

    let copied = "";
    page.win.navigator.clipboard = undefined;
    Object.defineProperty(page.win.navigator, "clipboard", { value: { writeText: async (text: string) => { copied = text; } }, configurable: true });
    page.node("btn-share").click();
    await until(() => copied !== "", "the copy");
    const lines = copied.split("\n");
    expect(lines[0]).toMatch(/^URBANO Palabra #-?\d+ 2\/6$/);
    expect(lines[2]).toBe("🟨".repeat(5));
    expect(lines[3]).toBe("https://gaming.urbanohn.com/palabra.html");
    expect(copied).not.toContain(await page.answer()); // the squares give nothing away
    await until(() => page.text("say") === "Copiado. Pegalo donde querás.", "the note");

    // coming back the same day shows the finished game, without celebrating it again
    const again = await open({ member: "ana" });
    await again.ready();
    expect(again.node("result").hidden).toBe(false);
    expect(again.confetti()).toBe(0);
  });

  it("is lost after six tries and shows the word", async () => {
    const page = await open({ member: "ana" });
    await page.ready();
    for (const word of (await page.others()).slice(0, 6)) await page.guess(word);
    expect(page.text("result-title")).toBe("Se acabaron los intentos");
    expect(plain(page.text("answer"))).toBe(await page.answer());
    expect(page.text("st-streak")).toBe("0");
    expect(page.confetti()).toBe(0);
  });

  it("leaves the typing of the sign-in window alone, and accepts accented keys and ñ", async () => {
    const page = await open({ member: "ana" });
    await page.ready();
    const field = page.doc.createElement("input");
    page.doc.body.appendChild(field);
    page.press("a", field);
    expect(page.letters(0)).toBe("");
    for (const key of ["á", "Ñ", "3", "Shift"]) page.press(key);
    expect(page.letters(0)).toBe("añ");
  });

  it("speaks English when the site does", async () => {
    const page = await open({ member: "ana", english: true });
    await page.ready();
    expect(page.text("keys")).toContain("Enter");
    page.enter();
    expect(page.text("say")).toBe("Not enough letters.");
    page.speak("es");
    expect(page.text("say")).toBe("Faltan letras.");
    expect(page.key("enter").textContent).toBe("Enviar");
  });
});
