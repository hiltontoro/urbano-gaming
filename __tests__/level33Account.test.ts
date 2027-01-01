import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { ResolvePlayer } from "../lib/gaming/playerAccount";
import { handleAct, handleClose, handleCreate, handleJoin, handleRead } from "../lib/level33/rehearsal/http";
import { bearer, fakeUrbanoAuth, testPlayers } from "./helpers/players";

/**
 * Nobody plays Level 33 without an account (Founder, 2026-12-31): creating and joining take one, the member carries its
 * username, and the room's own token governs everything after. An account whose token is gone takes its seat back, told by
 * its id and on a yes. The real page runs here against the real handlers on in-memory storage. With it, from the screen
 * audit: the way home before a game (H66) and no gold for ordinary things (H71).
 */

const read = (file: string) => readFileSync(join(__dirname, "..", "public", file), "utf8");
const html = read("level33.html");
const markup = html.replace(/<script[\s\S]*?<\/script>/g, "");
const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
const playGate = read("playGate.js");
const languages = read("urbanoI18n.js");

const previous = process.env.LEVEL33_REHEARSAL;
beforeAll(() => { process.env.LEVEL33_REHEARSAL = "1"; });
afterAll(() => {
  if (previous === undefined) delete process.env.LEVEL33_REHEARSAL;
  else process.env.LEVEL33_REHEARSAL = previous;
});

// ------------------------------------------------------------------ the server

type Seat = { code: string; memberId: string; token: string };
type Seen = { members: { name: string }[]; you: { isHost: boolean }; game: { turn: { playerId: string } } };

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/level33/rooms", { method: "POST", body: JSON.stringify(body), headers });
const phoneKey = () => ({ "x-level33-owner": randomBytes(24).toString("base64url") });
const account = (name: string, more: Record<string, string> = {}) => ({ authorization: bearer(name), ...more });
const seat = (token: string) => ({ "x-level33-token": token });
const answer = async (response: Response) => [response.status, await response.json()];
const half: ResolvePlayer = async () => ({ status: "profile_incomplete" });
/** `testPlayers`, with the account's id, which the real reading of an account gives too. */
const players: ResolvePlayer = async (header) => {
  const found = await testPlayers(header);
  return found.status === "player" ? { ...found, accountId: "acct-" + found.displayName } : found;
};
/** A signed-in account told apart by its id, whatever it is called. */
const asAccount = (accountId: string, displayName: string): ResolvePlayer => async () => ({ status: "player", accountId, displayName });
/** Another account, one that may carry the same name. */
const sharedName = (name: string): ResolvePlayer => async () => ({ status: "player", accountId: "acct-other", displayName: name, nameMayBeShared: true });

const enter = (code: string, headers: Record<string, string>, reading: ResolvePlayer = players, body: unknown = {}) => handleJoin(post(body, headers), code, Date.now(), reading);
const openRoom = async (host: string, reading: ResolvePlayer = players) => (await (await handleCreate(post({}, account(host, phoneKey())), Date.now(), reading)).json()) as Seat;
/** What reading the room with this token answers. */
const reads = async (code: string, token: string) => (await handleRead(new Request("http://localhost/x", { headers: seat(token) }), code)).status;
const act = (room: Seat, action: Record<string, unknown>) => handleAct(post(action, seat(room.token)), room.code);
const look = async (room: Seat) => (await (await handleRead(new Request("http://localhost/x", { headers: seat(room.token) }), room.code)).json()) as Seen;
const members = async (room: Seat) => (await look(room)).members.map((member) => member.name);

describe("a Level 33 room takes an account", () => {
  it("refuses to create or join without one, and keeps nothing of the attempt", async () => {
    const key = phoneKey();
    expect(await answer(await handleCreate(post({ name: "Hilton" }, key), Date.now(), testPlayers))).toEqual([401, { error: "SIGN_IN_REQUIRED" }]);
    expect(await answer(await handleCreate(post({}, key), Date.now(), half))).toEqual([403, { error: "PROFILE_INCOMPLETE" }]);
    // neither attempt opened a room under this phone: with an account it opens its first
    const made = await handleCreate(post({}, account("Hilton", key)), Date.now(), testPlayers);
    expect(made.status).toBe(201);
    const room = (await made.json()) as Seat;
    expect(await answer(await enter(room.code, {}))).toEqual([401, { error: "SIGN_IN_REQUIRED" }]);
    expect(await answer(await enter(room.code, {}, half))).toEqual([403, { error: "PROFILE_INCOMPLETE" }]);
    expect(await members(room)).toEqual(["Hilton"]);
  });

  it("lets nobody in where there is no account service", async () => {
    const room = await openRoom("Hilton");
    const saved = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      expect(await answer(await handleCreate(post({ name: "Ana" }, account("Ana", phoneKey()))))).toEqual([401, { error: "SIGN_IN_REQUIRED" }]);
      expect(await answer(await handleJoin(post({ name: "Ana" }, account("Ana")), room.code))).toEqual([401, { error: "SIGN_IN_REQUIRED" }]);
    } finally {
      if (saved.url !== undefined) process.env.SUPABASE_URL = saved.url;
      if (saved.key !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = saved.key;
    }
    expect(await members(room)).toEqual(["Hilton"]);
  });

  it("names each member after their account, whatever the request says", async () => {
    const room = (await (await handleCreate(post({ name: "Otro" }, account("Hilton", phoneKey())), Date.now(), testPlayers)).json()) as Seat;
    await handleJoin(post({ name: "Otro" }, account("Ana")), room.code, Date.now(), testPlayers);
    expect(await members(room)).toEqual(["Hilton", "Ana"]);
  });

  it("says a name is taken, and says it apart for an account that may share its name", async () => {
    const room = await openRoom("Ana");
    expect(await answer(await enter(room.code, {}, asAccount("acct-other", "ana")))).toEqual([409, { error: "NAME_TAKEN" }]);
    expect(await answer(await enter(room.code, {}, sharedName("ana")))).toEqual([409, { error: "NAME_SHARED" }]);
    expect(await members(room)).toEqual(["Ana"]);
  });

  it("gives a seat that was left back to its account, also after the start, and to nobody else", async () => {
    const room = await openRoom("Hilton");
    const ana = (await (await enter(room.code, account("Ana"))).json()) as Seat;
    const hers = { code: room.code, memberId: ana.memberId, token: ana.token };
    expect(await answer(await enter(room.code, account("Ana", seat(ana.token))))).toEqual([201, hers]);
    // without that token the account is told it is already in; a token from somewhere else changes nothing
    expect(await answer(await enter(room.code, account("Ana")))).toEqual([409, { error: "SEAT_ELSEWHERE" }]);
    expect(await answer(await enter(room.code, account("Ana", seat("not-a-seat-of-this-room"))))).toEqual([409, { error: "SEAT_ELSEWHERE" }]);
    // another account signed in on that phone gets a seat of its own, not Ana's
    const beto = (await (await enter(room.code, account("Beto", seat(ana.token)))).json()) as Seat;
    expect(beto.memberId).not.toBe(ana.memberId);
    expect(beto.token).not.toBe(ana.token);
    expect(await members(room)).toEqual(["Hilton", "Ana", "Beto"]);

    expect((await act(room, { type: "start" })).status).toBe(200);
    expect(await answer(await enter(room.code, account("Ana", seat(ana.token))))).toEqual([201, hers]);
    expect(await answer(await enter(room.code, account("Ana")))).toEqual([409, { error: "SEAT_ELSEWHERE" }]);
    expect(await answer(await enter(room.code, account("Caro", seat(ana.token))))).toEqual([409, { error: "ALREADY_STARTED" }]);
    // a seat already taken plays with its own token: no account is asked of it
    expect(await reads(room.code, ana.token)).toBe(200);
  });
});

describe("taking a seat back from another phone", () => {
  it("moves it only on a yes: a new token, and the old one stops working", async () => {
    const room = await openRoom("Hilton");
    const ana = (await (await enter(room.code, account("Ana"))).json()) as Seat;
    // anything but `take: true` is only told that the account is already in
    for (const body of [{}, { take: false }, { take: "true" }, { take: 1 }]) {
      expect(await answer(await enter(room.code, account("Ana"), players, body))).toEqual([409, { error: "SEAT_ELSEWHERE" }]);
    }
    expect(await reads(room.code, ana.token)).toBe(200);

    const moved = await enter(room.code, account("Ana"), players, { take: true });
    expect(moved.status).toBe(201);
    const hers = (await moved.json()) as Seat;
    expect(hers).toEqual({ code: room.code, memberId: ana.memberId, token: expect.any(String) });
    expect([await reads(room.code, ana.token), await reads(room.code, hers.token)]).toEqual([401, 200]);
    expect(await members(hers)).toEqual(["Hilton", "Ana"]);
  });

  it("does so after the start too, and for whoever opened the room, who stays its host", async () => {
    const room = await openRoom("Hilton");
    const ana = (await (await enter(room.code, account("Ana"))).json()) as Seat;
    expect((await act(room, { type: "start" })).status).toBe(200);
    const hers = (await (await enter(room.code, account("Ana"), players, { take: true })).json()) as Seat;
    expect(hers.memberId).toBe(ana.memberId);
    expect([await reads(room.code, ana.token), await reads(room.code, hers.token)]).toEqual([401, 200]);

    const host = (await (await enter(room.code, account("Hilton"), players, { take: true })).json()) as Seat;
    expect(host.memberId).toBe(room.memberId);
    expect(await reads(room.code, room.token)).toBe(401);
    expect((await look(host)).you.isHost).toBe(true);
    expect(await members(host)).toEqual(["Hilton", "Ana"]);
  });

  it("knows the account by its id, never by its name", async () => {
    const room = await openRoom("Hilton");
    const ana = (await (await enter(room.code, account("Ana"))).json()) as Seat;
    // another account with the very same name is not her, whatever it asks for
    for (const body of [{}, { take: true }]) {
      expect(await answer(await enter(room.code, {}, asAccount("acct-other", "Ana"), body))).toEqual([409, { error: "NAME_TAKEN" }]);
    }
    expect(await reads(room.code, ana.token)).toBe(200);
    // and under another name she is still herself: her own seat, not a second one
    const renamed = asAccount("acct-Ana", "Anita");
    expect(await answer(await enter(room.code, {}, renamed))).toEqual([409, { error: "SEAT_ELSEWHERE" }]);
    const moved = (await (await enter(room.code, {}, renamed, { take: true })).json()) as Seat;
    expect(moved.memberId).toBe(ana.memberId);
    expect(await members(moved)).toEqual(["Hilton", "Ana"]);
  });

  it("never takes a seat that knows no account, as in a room opened before seats did", async () => {
    // `testPlayers` gives no id, so these two seats are stored without one
    const room = await openRoom("Hilton", testPlayers);
    const ana = (await (await enter(room.code, account("Ana"), testPlayers)).json()) as Seat;
    for (const body of [{}, { take: true }]) {
      expect(await answer(await enter(room.code, account("Ana"), players, body))).toEqual([409, { error: "NAME_TAKEN" }]);
    }
    // nor does a reading with no id match a seat with none: this one is simply a new member
    const caro = (await (await enter(room.code, account("Caro"), testPlayers, { take: true })).json()) as Seat;
    expect(caro.memberId).not.toBe(room.memberId);
    expect([await reads(room.code, room.token), await reads(room.code, ana.token)]).toEqual([200, 200]);
    expect(await members(room)).toEqual(["Hilton", "Ana", "Caro"]);
  });

  it("keeps the account's id on the server: no answer to a phone carries it", async () => {
    const room = await openRoom("Hilton");
    const ana = (await (await enter(room.code, account("Ana"))).json()) as Seat;
    const view = async (token: string) => (await handleRead(new Request("http://localhost/x", { headers: seat(token) }), room.code)).text();
    const answers = [JSON.stringify([room, ana]), await view(room.token), await view(ana.token)];
    answers.push(await (await act(room, { type: "start" })).text(), await view(ana.token));
    answers.push(await (await enter(room.code, account("Ana"), players, { take: true })).text());
    for (const text of answers) expect(text).not.toMatch(/acct-|"account"/);
    // it is there all the same: the account is still known
    expect(await answer(await enter(room.code, account("Hilton")))).toEqual([409, { error: "SEAT_ELSEWHERE" }]);
  });
});

// ------------------------------------------------------------------ the page

const pages: JSDOM[] = [];
afterEach(() => { pages.splice(0).forEach((dom) => dom.window.close()); });

async function until(condition: () => boolean, what: string) {
  const end = Date.now() + 3000; // the page asks for the room once a second
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out waiting for " + what);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type Sent = { method: string; path: string; headers: Record<string, string>; body?: string };

/** public/level33.html on one phone. `name` is who is signed in there (null: nobody). */
async function phone(options: { name?: string | null; address?: string; session?: Seat; players?: ResolvePlayer } = {}) {
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  // script errors only: what jsdom cannot read of the page's styles is not the page failing
  virtualConsole.on("jsdomError", (error) => { if (!/CSS/i.test(error.message)) errors.push(error.message); });
  const dom = new JSDOM(markup, { url: "https://gaming.urbanohn.com/level33.html" + (options.address ?? ""), runScripts: "outside-only", virtualConsole });
  pages.push(dom);
  const window = dom.window as any;
  if (options.session) window.localStorage.setItem("level33-sala", JSON.stringify({ code: options.session.code, token: options.session.token }));
  window.requestAnimationFrame = () => 0;
  const sent: Sent[] = [];
  const reading = options.players ?? players;
  window.fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const path = url.replace("/api/level33/rooms", "");
    sent.push({ method: init.method, path, headers: { ...init.headers }, body: init.body });
    const request = new Request("http://localhost" + url, { method: init.method, headers: { ...init.headers }, body: init.body });
    const [, code, joining] = /^(?:\/(\w+))?(\/join)?$/.exec(path)!;
    if (!code) return handleCreate(request, Date.now(), reading);
    if (joining) return handleJoin(request, code, Date.now(), reading);
    return init.method === "POST" ? handleAct(request, code) : handleRead(request, code);
  };
  const auth = fakeUrbanoAuth(window, options.name === undefined ? "Beto" : options.name);
  window.eval(languages);
  window.eval(playGate);
  window.eval(script);
  const doc = window.document as Document;
  const app = () => doc.getElementById("app")!.textContent ?? "";
  const button = (label: string) => {
    const found = Array.from(doc.querySelectorAll<HTMLButtonElement>("#app button")).find((b) => b.textContent!.includes(label));
    if (!found) throw new Error("no button " + label + " in: " + app());
    return found;
  };
  return {
    window, doc, auth, sent, errors, app, button,
    press: async (label: string) => { button(label).click(); await new Promise((resolve) => setTimeout(resolve, 0)); },
    error: () => doc.getElementById("error")!.textContent,
    session: () => JSON.parse(window.localStorage.getItem("level33-sala") ?? "null") as { code: string; token: string } | null,
    ready: () => until(() => !!doc.querySelector("#app .pg-box strong"), "the account"),
    inRoom: () => until(() => app().includes("(vos)"), "the waiting room"),
  };
}

describe("the Level 33 screen asks for the account, not for a name", () => {
  it("signed out, offers the sign-in and sends nothing; signed in, says who plays", async () => {
    const page = await phone({ name: null });
    await page.press("Crear una sala");
    await until(() => !!page.doc.querySelector("#app .pg-box button"), "the sign-in");
    const submit = page.button("Crear sala");
    expect(page.doc.getElementById("f-name")).toBeNull();
    expect(submit.hidden).toBe(true);
    // Enter still reaches a form whose button is out of sight: it opens the sign-in, and nothing is sent
    page.doc.querySelector("form")!.dispatchEvent(new page.window.Event("submit", { cancelable: true, bubbles: true }));
    expect(page.auth.asked).toBe(1);
    expect(page.sent).toEqual([]);
    page.auth.signInAs("Beto");
    expect(submit.hidden).toBe(false);
    expect(page.doc.querySelector("#app .pg-box strong")!.textContent).toBe("Beto");
    expect(page.errors).toEqual([]);
  });

  it("creates and joins under the account, once however fast it is pressed", async () => {
    const host = await phone({ name: "Hilton" });
    await host.press("Crear una sala");
    await host.ready();
    const submit = host.button("Crear sala");
    submit.click();
    submit.click();
    await host.inRoom();
    const posts = host.sent.filter((one) => one.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].headers.authorization).toBe(bearer("Hilton"));

    const guest = await phone({ name: "Beto", address: "?sala=" + host.session()!.code });
    await guest.ready();
    await guest.press("Entrar a la sala");
    await guest.inRoom();
    expect(guest.app()).toContain("Beto (vos)");
    expect(guest.app()).toContain("Hilton");
    expect(guest.sent.find((one) => one.method === "POST")!.headers.authorization).toBe(bearer("Beto"));
    expect([...host.errors, ...guest.errors]).toEqual([]);
  });

  /** A phone that opens the room's link, presses «Entrar» and is told that this account is already in. */
  async function askedAbout(room: Seat, name: string) {
    const page = await phone({ name, address: "?sala=" + room.code });
    await page.ready();
    await page.press("Entrar a la sala");
    await until(() => page.app().includes("Ya estás en esta sala"), "the question");
    return page;
  }
  const joins = (page: { sent: Sent[] }) => page.sent.filter((one) => one.path.endsWith("/join"));

  it("asks an account that is already in from another phone, and moves the seat only on a yes", async () => {
    const room = await openRoom("Hilton");
    const page = await askedAbout(room, "Hilton");
    expect(page.app()).toContain("¿Seguís en este teléfono? El otro deja de funcionar.");
    expect([page.error(), page.session()]).toEqual(["", null]);
    expect(joins(page).map((one) => one.body)).toEqual(["{}"]);
    expect(await reads(room.code, room.token)).toBe(200);

    await page.press("Seguir en este teléfono");
    await page.inRoom();
    expect(page.app()).toContain("Hilton (vos)");
    const yes = joins(page)[1];
    expect([yes.body, yes.headers.authorization]).toEqual(['{"take":true}', bearer("Hilton")]);
    expect(page.session()!.token).not.toBe(room.token);
    expect(await reads(room.code, room.token)).toBe(401);
    expect(page.errors).toEqual([]);
  });

  it("goes back from that question without touching the other phone's seat", async () => {
    const room = await openRoom("Hilton");
    const page = await askedAbout(room, "Hilton");
    await page.press("Volver");
    expect(page.app()).toContain("¿Cómo querés jugar?");
    expect(joins(page)).toHaveLength(1);
    expect(await reads(room.code, room.token)).toBe(200);
  });

  it("drops the question when the room was closed meanwhile", async () => {
    const room = await openRoom("Hilton");
    const page = await askedAbout(room, "Hilton");
    expect((await handleClose(new Request("http://localhost/x", { method: "DELETE", headers: seat(room.token) }), room.code)).status).toBe(200);
    await page.press("Seguir en este teléfono");
    await until(() => page.error() === "Esa sala no existe o ya la cerraron.", "the refusal");
    expect(page.app()).not.toContain("Ya estás en esta sala");
    expect(page.doc.querySelector("#app form #f-code")).not.toBeNull();
  });

  it("leaves the phone the seat moved from on the first screen, asking the server nothing more", async () => {
    const room = await openRoom("Hilton");
    const old = await phone({ name: "Hilton", session: room });
    await old.inRoom();
    await old.press("Cerrar sala");   // a sheet over the room, still up when the seat moves
    const sheet = old.doc.getElementById("closer")!;
    expect(sheet.style.display).toBe("grid");

    const fresh = await askedAbout(room, "Hilton");
    await fresh.press("Seguir en este teléfono");
    await fresh.inRoom();

    await until(() => old.session() === null, "the old phone to notice");
    expect(old.app()).toContain("¿Cómo querés jugar?");
    expect(old.error()).toBe("Esta sala ya no te reconoce. Volvé a entrar.");
    expect(sheet.style.display).toBe("none");
    // a page with a room asks for it once a second: this one has none left to ask for
    const soFar = old.sent.length;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(old.sent).toHaveLength(soFar);
    expect([...old.errors, ...fresh.errors]).toEqual([]);
  }, 10_000);

  it("never tells somebody else that it is them", async () => {
    const room = await openRoom("Hilton");
    // another account that may carry the same name
    const namesake = await phone({ name: "Hilton", address: "?sala=" + room.code, players: sharedName("Hilton") });
    // and a seat that knows no account, as in a room opened before seats did
    const before = await openRoom("Dina", testPlayers);
    const unknown = await phone({ name: "Dina", address: "?sala=" + before.code });
    for (const page of [namesake, unknown]) {
      await page.ready();
      await page.press("Entrar a la sala");
      await until(() => page.error() !== "", "the refusal");
      expect(page.error()).toBe("Ya hay alguien con tu nombre en esta sala. Si sos vos, seguí desde ese teléfono; si no, cambiá tu nombre de usuario en tu perfil.");
      expect(page.app()).not.toContain("Ya estás en esta sala");
      expect(page.session()).toBeNull();
    }
  });

  it("keeps «Ya lo tiene otra persona» for a piece somebody else took first", async () => {
    const room = await openRoom("Hilton");
    const page = await phone({ name: "Beto", address: "?sala=" + room.code });
    await page.ready();
    await page.press("Entrar a la sala");
    await page.inRoom();
    // the host takes one that this phone still shows as free
    const free = Array.from(page.doc.querySelectorAll<HTMLButtonElement>(".avatars button")).find((b) => !b.disabled && !b.classList.contains("mine"))!;
    expect((await act(room, { type: "avatar", avatar: free.textContent })).status).toBe(200);
    free.click();
    await until(() => page.error() === "Ya lo tiene otra persona.", "the refusal");
  });

  it("takes the same seat again after «Salir»", async () => {
    const room = await openRoom("Hilton");
    const page = await phone({ name: "Beto", address: "?sala=" + room.code });
    await page.ready();
    await page.press("Entrar a la sala");
    await page.inRoom();
    const first = page.session()!;
    await page.press("Salir");
    expect(page.session()).toBeNull();

    await page.press("Tengo un código");
    await page.ready();
    (page.doc.getElementById("f-code") as HTMLInputElement).value = room.code.toLowerCase();
    await page.press("Entrar a la sala");
    await page.inRoom();
    expect(page.session()).toEqual(first);
    expect(page.sent.filter((one) => one.path.endsWith("/join")).slice(-1)[0].headers["x-level33-token"]).toBe(first.token);
    expect(await members(room)).toEqual(["Hilton", "Beto"]);
    expect(page.errors).toEqual([]);
  });

  it("says to sign in when the server no longer accepts the account, and offers it", async () => {
    const room = await openRoom("Hilton");
    const page = await phone({ name: "Beto", address: "?sala=" + room.code, players: async () => ({ status: "sign_in_required" }) });
    await page.ready();
    const submit = page.button("Entrar a la sala");
    (page.auth as any).getState = async () => ({ status: "unauthenticated" }); // what reading the account again finds
    submit.click();
    await until(() => page.error() === "Iniciá sesión para jugar.", "the refusal");
    await until(() => submit.hidden, "the account read again");
    expect(page.doc.querySelector("#app .pg-box button")).not.toBeNull();
  });
});

describe("Level 33 before and during a game", () => {
  it("offers the way home before the game, in both languages, and takes it away during it (H66)", async () => {
    const room = await openRoom("Hilton");
    await enter(room.code, account("Ana"));
    const page = await phone({ name: "Hilton", session: room });
    const back = page.doc.querySelector<HTMLAnchorElement>("main > .back-link")!;
    expect([back.textContent, back.getAttribute("href"), back.style.display]).toEqual(["← Volver al inicio", "/", ""]);
    await page.inRoom();
    expect(back.style.display).toBe("");
    page.window.UrbanoI18n.setLang("en");
    expect(back.textContent).toBe("← Back to home");
    await page.press("Empezar partida");
    await until(() => back.style.display === "none", "the game");
  });

  it("keeps the room code in sight during a game, for whoever has to move to another phone", async () => {
    const room = await openRoom("Hilton");
    await enter(room.code, account("Ana"));
    expect((await act(room, { type: "start" })).status).toBe(200);
    const page = await phone({ session: room });
    const top = () => page.doc.getElementById("top")?.textContent ?? "";
    await until(() => top().includes("Ronda 1 de"), "the game");
    expect(top()).toContain("· Sala " + room.code);
  });

  it("marks the turn in purple, only for whoever has it (H71)", async () => {
    const room = await openRoom("Hilton");
    const ana = (await (await enter(room.code, account("Ana"))).json()) as Seat;
    expect((await act(room, { type: "start" })).status).toBe(200);
    const turn = (await look(room)).game.turn.playerId;
    const [playing, waiting] = turn === room.memberId ? [room, ana] : [ana, room];
    for (const who of [playing, waiting]) {
      const page = await phone({ session: who });
      await until(() => !!page.doc.querySelector("#dock .eyebrow"), "the game");
      expect(page.doc.querySelector("#dock .eyebrow")!.classList.contains("mine")).toBe(who === playing);
      const moving = page.doc.getElementById("piece-" + playing.memberId)!;
      expect([moving.classList.contains("turn"), moving.querySelector("circle")!.getAttribute("stroke")]).toEqual([true, "#7c3aed"]);
      const still = page.doc.getElementById("piece-" + waiting.memberId)!;
      expect([still.classList.contains("turn"), still.querySelector("circle")!.getAttribute("stroke")]).toEqual([false, "#555"]);
    }
  });

  it("keeps gold for what is won (H71)", () => {
    const style = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
    const rule = (selector: string) => {
      const line = style.split("\n").find((one) => one.trim().startsWith(selector + " {"));
      if (!line) throw new Error("no rule " + selector);
      return line;
    };
    for (const selector of [".eyebrow", ".eyebrow.mine", ".code", ".avatars button.mine", ".chip.turn", "#stage .bubble", ".timer"]) {
      expect(rule(selector), selector).not.toMatch(/gold|#d4af37/i);
    }
    for (const selector of [".eyebrow.mine", ".avatars button.mine", ".chip.turn", "#stage .bubble"]) {
      expect(rule(selector), selector).toContain("#7c3aed");
    }
    expect(rule(".card.ug-win, #modal .sheet.ug-win")).toContain("var(--ug-win-border)");
  });
});
