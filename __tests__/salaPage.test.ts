import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import {
  claimSeat,
  createRoom,
  endSession,
  joinRoom,
  offerSeatRecovery,
  readRoom,
  removeMember,
  transferHost,
  type PartyHttpEnv,
} from "../lib/party/http/handlers";
import { PapelitosService } from "../lib/party/service/papelitosService";
import { PartyService } from "../lib/party/service/partyService";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";

/**
 * The Sala screen (S4). The shipped files — sala.html, sala.js, sessionSync.js, urbanoI18n.js and the QR library — run in jsdom against the REAL
 * HTTP handlers and the in-memory repository, so no server answer is made up here. A "phone" is its own browser storage: opening a
 * page again with the same phone is a reload, a closed tab or a second scan of the QR. Layout is checked separately in a real browser.
 */

const ROOT = process.cwd();
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const SALA_HTML = read("public/sala.html");
const SALA_JS = read("public/sala.js");
const SYNC_JS = read("public/sessionSync.js");
const I18N_JS = read("public/urbanoI18n.js");
const QR_FILE = "/vendor/qrcode-generator-2.0.4.js";
const QR_JS = read(`public${QR_FILE}`);

const ROOM = "SALA22";

function server() {
  const repo = new InMemoryPartyRepository(new InMemoryRoomStore());
  const codes = [ROOM, "SALA33", "SALA44"];
  const service = new PartyService({ repo, newRoomCode: () => codes.shift()! });
  const env: PartyHttpEnv = {
    service,
    papelitos: new PapelitosService({ party: service, repo }),
    resolveAccount: async (header) =>
      header === "Bearer account-ana"
        ? { status: "authenticated", accountId: "gaming-member-ana", displayName: "Ana Cuenta" }
        : header
          ? { status: "invalid_token" }
          : { status: "guest" },
    logError: () => {},
  };
  return { env, repo, service };
}
type Server = ReturnType<typeof server>;

type Call = { method: string; path: string; headers: Record<string, string>; body: any };

/** The same paths the app serves. Each one is checked against its route file, so the page cannot call an address that does not exist. */
const ROUTES: Array<[string, RegExp, string, (env: PartyHttpEnv, request: Request, id: string) => Promise<Response>]> = [
  ["POST", /^\/api\/party\/rooms$/, "rooms", (env, r) => createRoom(env, r)],
  ["POST", /^\/api\/party\/rooms\/([^/]+)\/join$/, "rooms/[code]/join", (env, r, code) => joinRoom(env, r, code)],
  ["GET", /^\/api\/party\/room$/, "room", (env, r) => readRoom(env, r)],
  ["DELETE", /^\/api\/party\/room$/, "room", (env, r) => endSession(env, r)],
  ["POST", /^\/api\/party\/room\/host$/, "room/host", (env, r) => transferHost(env, r)],
  ["DELETE", /^\/api\/party\/room\/members\/([^/]+)$/, "room/members/[memberId]", (env, r, id) => removeMember(env, r, id)],
  ["POST", /^\/api\/party\/room\/members\/([^/]+)\/seat$/, "room/members/[memberId]/seat", (env, r, id) => offerSeatRecovery(env, r, id)],
  ["POST", /^\/api\/party\/seats\/claim$/, "seats/claim", (env, r) => claimSeat(env, r)],
];

class Phone {
  readonly storage = new Map<string, string>();
}

const windows: Array<{ close(): void }> = [];
afterEach(() => {
  while (windows.length) windows.pop()!.close();
});

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(predicate: () => boolean, label: string, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await tick();
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
  }
}

interface OpenOptions {
  url?: string;
  phone?: Phone;
  /** false: the shared language module failed to load. */
  withI18n?: boolean;
  /** false: the QR library failed to load. */
  withQr?: boolean;
  accountToken?: string;
  prefillName?: string;
}

function open(srv: Server, options: OpenOptions = {}) {
  const phone = options.phone ?? new Phone();
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => errors.push(String(e)));
  virtualConsole.on("error", (...args: unknown[]) => errors.push(args.join(" ")));
  const dom = new JSDOM(SALA_HTML, {
    url: `http://localhost${options.url ?? "/sala.html"}`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole,
  });
  windows.push(dom.window);
  const win = dom.window as any;
  const doc = win.document as Document;

  Object.defineProperty(win, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => (phone.storage.has(key) ? phone.storage.get(key)! : null),
      setItem: (key: string, value: string) => void phone.storage.set(key, String(value)),
      removeItem: (key: string) => void phone.storage.delete(key),
    },
  });
  if (options.prefillName !== undefined) win.sessionStorage.setItem("urbano.party.prefillName", options.prefillName);

  const calls: Call[] = [];
  /** hold: the next read is answered by the server now but reaches the page only when released. */
  const network = { online: true, hold: null as null | Promise<void> };
  win.fetch = async (url: string, init: any = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      path: String(url),
      headers: { ...(init.headers ?? {}) },
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    };
    calls.push(call);
    if (!network.online) throw new TypeError("offline");
    for (const [method, pattern, file, handler] of ROUTES) {
      const match = method === call.method && pattern.exec(call.path);
      if (!match) continue;
      const route = path.join(ROOT, "app/api/party", file, "route.ts");
      expect(existsSync(route), `${file} route`).toBe(true);
      expect(readFileSync(route, "utf8")).toMatch(new RegExp(`export async function ${method}\\b`));
      const request = new Request(`http://localhost${call.path}`, { method, headers: call.headers, body: init.body });
      const held = method === "GET" ? network.hold : null;
      if (held) network.hold = null;
      const response = await handler(srv.env, request, match[1] ? decodeURIComponent(match[1]) : "");
      if (held) await held;
      return response;
    }
    throw new Error(`no such route: ${call.method} ${call.path}`);
  };

  const copied: string[] = [];
  Object.defineProperty(win.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  win.UrbanoAuth = {
    attachSignInButton: () => {},
    getState: async () => (options.accountToken ? { status: "authenticated", displayName: "Ana Cuenta" } : { status: "signed_out" }),
    getAccessToken: async () => options.accountToken ?? null,
  };

  if (options.withI18n !== false) win.eval(I18N_JS);
  win.eval(SYNC_JS);
  win.console.log = () => {}; // the poller narrates itself
  if (options.withQr !== false) win.eval(QR_JS);
  win.eval(SALA_JS);

  const $ = (id: string) => doc.getElementById(id) as HTMLElement;
  const view = () => ["loading", "entry", "recover", "room"].find((name) => !$(`view-${name}`).hidden)!;
  const click = (target: string | Element) => (typeof target === "string" ? $(target) : (target as HTMLElement)).click();
  const type = (id: string, value: string) => void (($(id) as HTMLInputElement).value = value);
  const submit = (id: string) => void $(id).dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  const names = () => [...doc.querySelectorAll(".sala-member-name")].map((n) => n.textContent);
  const memberItem = (name: string) =>
    [...doc.querySelectorAll("#members li")].find((li) => li.querySelector(".sala-member-name")!.textContent === name) as HTMLElement;
  const options_ = (name: string) => memberItem(name).querySelector(".sala-more") as HTMLElement;
  const action = (name: string, which: "recover" | "host" | "remove") => {
    if (!memberItem(name).querySelector(".sala-actions")) options_(name).click();
    click(memberItem(name).querySelector(`[data-action="${which}"]`)!);
  };
  const notice = () => ($("sala-notice").hidden ? "" : $("sala-notice").textContent!);
  const inRoom = () => until(() => view() === "room", "the room");
  const refresh = async () => {
    await win.UrbanoSala.refresh();
    await tick();
  };
  const seats = () => JSON.parse(phone.storage.get("urbano.party.v1") ?? '{"current":null,"seats":{}}');
  const posts = (suffix: string) => calls.filter((c) => c.method === "POST" && c.path.endsWith(suffix));

  return { win, doc, $, view, click, type, submit, names, memberItem, options: options_, action, notice, inRoom, refresh, seats, posts, calls, copied, network, errors, phone };
}
type Page = ReturnType<typeof open>;

async function hostWithRoom(srv: Server, name = "Ana", options: OpenOptions = {}) {
  const page = open(srv, options);
  await until(() => page.view() === "entry", "entry");
  page.type("create-name", name);
  page.submit("form-create");
  await page.inRoom();
  return page;
}

async function guestJoins(srv: Server, name: string, options: OpenOptions = {}) {
  const page = open(srv, { url: `/sala.html?sala=${ROOM}`, ...options });
  await until(() => page.view() === "entry", "entry");
  page.type("join-name", name);
  page.submit("form-join");
  await page.inRoom();
  return page;
}

/** The host offers a member their seat back and returns the link the host would send. */
async function recoveryLinkFor(host: Page, name: string) {
  await host.refresh();
  host.action(name, "recover");
  await until(() => !host.$("dialog").hidden, "the link dialog");
  return host.$("dialog-link").textContent!;
}

const pathOf = (link: string) => link.replace("http://localhost", "");

/** The squares the library itself says make up `text`, with the four white ones a camera needs on every side. */
function expectedSquares(text: string) {
  const context = vm.createContext({});
  vm.runInContext(QR_JS, context);
  const qr = (context as any).qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const count: number = qr.getModuleCount();
  return Array.from({ length: count + 8 }, (_, y) =>
    Array.from({ length: count + 8 }, (_, x) => (y >= 4 && x >= 4 && y < count + 4 && x < count + 4 && qr.isDark(y - 4, x - 4) ? "#" : ".")).join(""),
  );
}

/** The picture in the page read back into squares. */
function drawnSquares(node: Element) {
  const svg = node.querySelector("svg")!;
  const [, , width, height] = svg.getAttribute("viewBox")!.split(" ").map(Number);
  const paper = svg.querySelector("rect")!;
  expect([paper.getAttribute("width"), paper.getAttribute("height"), paper.getAttribute("fill")]).toEqual([String(width), String(height), "#fff"]);
  const ink = svg.querySelector("path")!;
  expect(ink.getAttribute("fill")).toBe("#000");
  const grid = Array.from({ length: height }, () => Array<string>(width).fill("."));
  const d = ink.getAttribute("d")!;
  const squares = [...d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)];
  expect(squares.map((m) => m[0]).join("")).toBe(d); // nothing else is painted
  for (const [, x, y] of squares) grid[Number(y)][Number(x)] = "#";
  return grid.map((row) => row.join(""));
}

describe("creating and joining", () => {
  it("creates a room and shows its code, the host and the link to invite", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);

    expect(host.$("room-code").textContent).toBe(ROOM);
    expect(host.doc.documentElement.scrollTop).toBe(0);
    expect(host.$("room-link").textContent).toBe(`http://localhost/sala.html?sala=${ROOM}`);
    expect(host.names()).toEqual(["Ana"]);
    expect([...host.memberItem("Ana").querySelectorAll(".sala-badge")].map((b) => b.textContent)).toEqual(["Anfitrión", "Vos"]);
    expect(host.$("members-title").textContent).toBe("En la sala (1)");
    expect(host.win.location.search).toBe(`?sala=${ROOM}`);
    expect(host.seats().current).toBe(ROOM);
    expect(host.seats().seats[ROOM].token).toEqual(expect.any(String));

    host.click("btn-copy");
    await until(() => !host.$("copy-status").hidden, "copy feedback");
    expect(host.copied).toEqual([`http://localhost/sala.html?sala=${ROOM}`]);
    expect(host.errors).toEqual([]);
  });

  it("a person arriving by link only has to type a name, and everybody sees them", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);

    const guest = open(srv, { url: `/sala.html?sala=${ROOM.toLowerCase()}` });
    await until(() => guest.view() === "entry", "entry");
    expect((guest.$("join-code") as HTMLInputElement).value).toBe(ROOM);
    expect(guest.$("form-create").hidden).toBe(true);
    expect(guest.$("btn-show-create").hidden).toBe(false);
    // Arriving by link or QR sends nothing until the person presses the button.
    await tick();
    expect(guest.calls).toEqual([]);
    expect(guest.notice()).toBe("");

    guest.type("join-name", "Beto");
    guest.submit("form-join");
    await guest.inRoom();
    expect(guest.names()).toEqual(["Ana", "Beto"]);

    await host.refresh();
    expect(host.names()).toEqual(["Ana", "Beto"]);
  });

  it("explains a wrong code, a missing name and a taken name without leaving the form", async () => {
    const srv = server();
    await hostWithRoom(srv);
    const guest = open(srv);
    await until(() => guest.view() === "entry", "entry");

    guest.type("join-code", "AB");
    guest.submit("form-join");
    await until(() => guest.notice() !== "", "a notice");
    expect(guest.notice()).toBe("Escribí el código de 6 letras o números.");
    expect(guest.calls).toEqual([]);

    guest.type("join-code", "ZZZZZZ");
    guest.type("join-name", "Beto");
    guest.submit("form-join");
    await until(() => guest.notice().startsWith("No encontramos"), "unknown room");

    guest.type("join-code", ROOM);
    guest.type("join-name", "");
    guest.submit("form-join");
    await until(() => guest.notice() === "Escribí un nombre de 1 a 40 caracteres.", "name needed");

    guest.type("join-name", "ana");
    guest.submit("form-join");
    await until(() => guest.notice().startsWith("Ese nombre ya está"), "name taken");
    expect((guest.$("lost-help") as HTMLDetailsElement).open).toBe(true);
    expect(guest.view()).toBe("entry");
  });

  it("an URBANO account sends its token and may leave the name to the account", async () => {
    const srv = server();
    const host = open(srv, { accountToken: "account-ana" });
    await until(() => (host.$("create-name") as HTMLInputElement).value === "Ana Cuenta", "name from the account");
    host.type("create-name", "");
    host.submit("form-create");
    await host.inRoom();
    expect(host.names()).toEqual(["Ana Cuenta"]);
    expect(host.posts("/rooms")[0].headers.Authorization).toBe("Bearer account-ana");
  });

  it("someone coming from the entry page is let in with the name they typed there, once", async () => {
    const srv = server();
    await hostWithRoom(srv);
    const page = open(srv, { url: `/sala.html?sala=${ROOM}`, prefillName: "Beto" });
    await page.inRoom();
    expect(page.names()).toEqual(["Ana", "Beto"]);
    expect(page.posts("/join")).toHaveLength(1);
    expect(page.win.sessionStorage.getItem("urbano.party.prefillName")).toBeNull();

    // Coming from the entry page again, on a phone that already holds a seat, joins nothing.
    const again = open(srv, { url: `/sala.html?sala=${ROOM}`, phone: page.phone, prefillName: "Otro" });
    await again.inRoom();
    expect(again.posts("/join")).toEqual([]);
    expect(again.names()).toEqual(["Ana", "Beto"]);
  });

  it("if that name cannot be used, the form is there with the reason", async () => {
    const srv = server();
    await hostWithRoom(srv);
    const page = open(srv, { url: `/sala.html?sala=${ROOM}`, prefillName: "Ana" });
    await until(() => page.notice().startsWith("Ese nombre ya está"), "name taken");
    expect(page.view()).toBe("entry");
    expect((page.$("join-name") as HTMLInputElement).value).toBe("Ana");
  });

  it("shows names as text, never as markup", async () => {
    const srv = server();
    const hostile = '<img src=x onerror="window.hacked=1">';
    const host = await hostWithRoom(srv, hostile);
    expect(host.names()).toEqual([hostile]);
    expect(host.$("members").querySelector("img")).toBeNull();

    const guest = await guestJoins(srv, "<b>Beto</b>");
    expect(guest.names()).toEqual([hostile, "<b>Beto</b>"]);
    await host.refresh();
    host.action("<b>Beto</b>", "remove");
    expect(host.$("dialog-title").textContent).toBe("¿Sacar a <b>Beto</b>?");
    expect(host.$("dialog").querySelector("b")).toBeNull();
    expect(guest.win.hacked).toBeUndefined();
  });
});

describe("coming back to the same seat", () => {
  it("reload, a second scan of the QR and the bare page all return to the seat without joining again", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const phone = new Phone();
    const first = await guestJoins(srv, "Beto", { phone });
    const token = first.seats().seats[ROOM].token;
    first.win.close();

    for (const url of [`/sala.html?sala=${ROOM}`, "/sala.html"]) {
      const again = open(srv, { url, phone });
      await again.inRoom();
      expect(again.names()).toEqual(["Ana", "Beto"]);
      expect(again.posts("/join")).toEqual([]);
      expect(again.seats().seats[ROOM].token).toBe(token);
      expect(again.win.location.search).toBe(`?sala=${ROOM}`);
    }
    await host.refresh();
    expect(host.names()).toEqual(["Ana", "Beto"]);
  });

  it("going to another room keeps the seat: typing the code again comes back to it", async () => {
    const srv = server();
    await hostWithRoom(srv);
    const guest = await guestJoins(srv, "Beto");

    guest.click("btn-other");
    expect(guest.view()).toBe("entry");
    expect(guest.seats().current).toBeNull();
    expect(guest.win.location.search).toBe("");

    guest.type("join-code", ROOM.toLowerCase());
    guest.type("join-name", "Another name");
    guest.submit("form-join");
    await guest.inRoom();
    expect(guest.names()).toEqual(["Ana", "Beto"]);
    expect(guest.posts("/join")).toHaveLength(1);
  });

  it("an invitation to a different room does not throw away the first seat", async () => {
    const srv = server();
    await hostWithRoom(srv);
    const second = await hostWithRoom(srv, "Carla");
    expect(second.$("room-code").textContent).toBe("SALA33");

    const phone = new Phone();
    const guest = await guestJoins(srv, "Beto", { phone });
    const other = open(srv, { url: "/sala.html?sala=SALA33", phone });
    await until(() => other.view() === "entry", "entry for the other room");
    expect(other.seats().seats[ROOM].token).toBe(guest.seats().seats[ROOM].token);
  });

  it("a dropped connection keeps the room on screen and recovers by itself", async () => {
    const srv = server();
    await hostWithRoom(srv);
    const phone = new Phone();
    await guestJoins(srv, "Beto", { phone });

    const again = open(srv, { phone });
    await again.inRoom();
    again.network.online = false;
    await again.refresh();
    expect(again.$("sala-offline").hidden).toBe(false);
    expect(again.names()).toEqual(["Ana", "Beto"]);
    again.network.online = true;
    await again.refresh();
    expect(again.$("sala-offline").hidden).toBe(true);
    expect(again.posts("/join")).toEqual([]);
  });

  it("a phone that starts without connection keeps its seat and appears when the connection returns", async () => {
    const srv = server();
    await hostWithRoom(srv);
    const phone = new Phone();
    const first = await guestJoins(srv, "Beto", { phone });
    const token = first.seats().seats[ROOM].token;
    first.win.close();

    // The network is already down when the page asks for the room.
    const realRead = srv.env.service.getRoom.bind(srv.env.service);
    let down = true;
    srv.env.service.getRoom = async (t) => {
      if (down) throw new Error("database unreachable");
      return realRead(t);
    };
    const again = open(srv, { url: `/sala.html?sala=${ROOM}`, phone });
    await until(() => !again.$("sala-offline").hidden, "the offline banner");
    expect(again.view()).toBe("loading");
    expect(again.seats().seats[ROOM].token).toBe(token);

    down = false;
    await again.refresh();
    expect(again.view()).toBe("room");
    expect(again.names()).toEqual(["Ana", "Beto"]);
    expect(again.posts("/join")).toEqual([]);
  });
});

describe("what only the host can do", () => {
  it("a guest has no options and no way to close the room", async () => {
    const srv = server();
    await hostWithRoom(srv);
    const guest = await guestJoins(srv, "Beto");
    expect(guest.doc.querySelectorAll(".sala-more")).toHaveLength(0);
    expect(guest.$("btn-close-room").hidden).toBe(true);
    expect(guest.$("host-hint").hidden).toBe(true);
  });

  it("removing asks first; the person removed is told and forgets the seat", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const guest = await guestJoins(srv, "Beto");
    await host.refresh();

    host.action("Beto", "remove");
    await tick(); // time enough for a request to leave, if one were going to
    expect(host.$("dialog").hidden).toBe(false);
    expect(host.calls.filter((c) => c.method === "DELETE")).toEqual([]);
    host.click("dialog-cancel");
    await tick();
    expect(host.calls.filter((c) => c.method === "DELETE")).toEqual([]);
    expect(host.$("dialog").hidden).toBe(true);
    expect(host.names()).toEqual(["Ana", "Beto"]);

    host.action("Beto", "remove");
    host.click("dialog-confirm");
    await until(() => host.names().length === 1, "removal");

    await guest.refresh();
    expect(guest.view()).toBe("entry");
    expect(guest.notice()).toContain("Ya no estás en esa sala");
    expect(guest.seats().seats[ROOM]).toBeUndefined();
    expect((guest.$("join-code") as HTMLInputElement).value).toBe(ROOM);
    expect(guest.$("form-create").hidden).toBe(false);
  });

  it("hands the host role over and the controls move with it", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const guest = await guestJoins(srv, "Beto");
    await host.refresh();

    host.action("Beto", "host");
    host.click("dialog-confirm");
    await until(() => host.doc.querySelectorAll(".sala-more").length === 0, "host role gone");
    expect(host.$("btn-close-room").hidden).toBe(true);

    await guest.refresh();
    expect(guest.$("btn-close-room").hidden).toBe(false);
    expect(guest.options("Ana")).toBeTruthy();
  });

  it("closing the room asks first, erases it and tells everybody", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const guest = await guestJoins(srv, "Beto");

    host.click("btn-close-room");
    await tick(); // time enough for a request to leave, if one were going to
    expect(host.$("dialog").hidden).toBe(false);
    expect(host.$("dialog-body").textContent).toBe("Se borra todo para todos. No se puede deshacer.");
    expect(host.calls.filter((c) => c.method === "DELETE")).toEqual([]);
    host.click("dialog-cancel");
    await tick();
    expect(host.calls.filter((c) => c.method === "DELETE")).toEqual([]);
    expect(host.view()).toBe("room");

    host.click("btn-close-room");
    host.click("dialog-confirm");
    await until(() => host.view() === "entry", "closed");
    expect(host.notice()).toBe("Cerraste la sala. Se borró todo.");
    expect(host.seats().seats[ROOM]).toBeUndefined();

    await guest.refresh();
    expect(guest.view()).toBe("entry");
    expect(guest.seats().seats[ROOM]).toBeUndefined();
  });

  it("an open options menu survives the list changing underneath it, and an unchanged list is not redrawn", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    await host.refresh();

    host.options("Beto").click();
    const item = host.memberItem("Beto");
    await host.refresh();
    expect(host.memberItem("Beto")).toBe(item);

    await guestJoins(srv, "Carla");
    await host.refresh();
    expect(host.names()).toEqual(["Ana", "Beto", "Carla"]);
    expect(host.memberItem("Beto").querySelector(".sala-actions")).toBeTruthy();
  });
});

describe("late and parallel answers", () => {
  it("a read that was already travelling cannot bring back someone the host just removed", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    await host.refresh();

    let release!: () => void;
    host.network.hold = new Promise<void>((resolve) => (release = resolve));
    const stale = host.win.UrbanoSala.refresh();
    await tick();
    host.action("Beto", "remove");
    host.click("dialog-confirm");
    await until(() => host.names().length === 1, "removal");

    release();
    await stale;
    await tick();
    expect(host.names()).toEqual(["Ana"]);
  });

  it("a second tab picks up the seat the first one just recovered instead of throwing it away", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const phone = new Phone();
    const oldTab = await guestJoins(srv, "Beto", { phone });
    const link = await recoveryLinkFor(host, "Beto");

    const newTab = open(srv, { url: pathOf(link), phone });
    newTab.click("btn-claim");
    await newTab.inRoom();
    const token = newTab.seats().seats[ROOM].token;

    await oldTab.refresh();
    expect(oldTab.seats().seats[ROOM].token).toBe(token);
    await oldTab.refresh();
    expect(oldTab.view()).toBe("room");
  });
});

describe("getting a seat back (PR-6)", () => {
  it("is tucked behind each person's options, not a button on the screen", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    await host.refresh();
    expect(host.$("view-room").textContent).not.toContain("Devolver su lugar");
    host.options("Beto").click();
    expect(host.memberItem("Beto").textContent).toContain("Devolver su lugar");
    expect(host.options("Beto").getAttribute("aria-label")).toBe("Opciones de Beto");
  });

  it("moves the seat to the phone that opens the link, only after the person presses the button", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const oldPhone = await guestJoins(srv, "Beto");
    const link = await recoveryLinkFor(host, "Beto");

    // The code travels in the fragment, never in the part of the address a server receives.
    expect(link).toMatch(/^http:\/\/localhost\/sala\.html#recuperar=[A-Za-z0-9_-]{40,}$/);
    host.click("dialog-confirm");
    await until(() => !host.$("dialog-status").hidden, "copied");
    expect(host.copied).toEqual([link]);
    host.click("dialog-cancel");
    expect(host.$("dialog-link").textContent).toBe("");

    const newPhone = open(srv, { url: pathOf(link) });
    expect(newPhone.win.location.hash).toBe("");
    expect(newPhone.view()).toBe("recover");
    expect(newPhone.$("recover-warning").hidden).toBe(true);
    await tick();
    expect(newPhone.calls).toEqual([]);

    newPhone.click("btn-claim");
    await newPhone.inRoom();
    expect(newPhone.names()).toEqual(["Ana", "Beto"]);
    expect(newPhone.memberItem("Beto").textContent).toContain("Vos");
    expect(newPhone.calls[0]).toMatchObject({ method: "POST", path: "/api/party/seats/claim" });
    const code = link.split("=")[1];
    expect(newPhone.calls.every((c) => !c.path.includes(code))).toBe(true);
    expect([...newPhone.phone.storage.values()].join()).not.toContain(code);

    await oldPhone.refresh();
    expect(oldPhone.view()).toBe("entry");
    expect(oldPhone.seats().seats[ROOM]).toBeUndefined();

    const third = open(srv, { url: pathOf(link) });
    third.click("btn-claim");
    await until(() => third.view() === "entry", "refused");
    expect(third.notice()).toContain("Ese enlace ya no sirve");
  });

  it("warns on a phone that already holds a seat, and cancelling goes back to it", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    const carla = await guestJoins(srv, "Carla");
    const link = await recoveryLinkFor(host, "Beto");

    const borrowed = open(srv, { url: pathOf(link), phone: carla.phone });
    expect(borrowed.$("recover-warning").hidden).toBe(false);
    borrowed.click("btn-claim-cancel");
    await borrowed.inRoom();
    expect(borrowed.memberItem("Carla").textContent).toContain("Vos");
    expect(borrowed.posts("/claim")).toEqual([]);
  });

  it("also works when the link lands on a page that is already open", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    const link = await recoveryLinkFor(host, "Beto");

    const page = open(srv);
    await until(() => page.view() === "entry", "entry");
    page.win.location.hash = link.slice(link.indexOf("#"));
    await until(() => page.view() === "recover", "recover");
    expect(page.win.location.hash).toBe("");
  });

  it("a damaged link is refused without asking the server", async () => {
    const srv = server();
    const page = open(srv, { url: "/sala.html#recuperar=short" });
    await until(() => page.notice() !== "", "a notice");
    expect(page.notice()).toContain("Ese enlace ya no sirve");
    expect(page.calls).toEqual([]);
  });
});

describe("the QR codes", () => {
  const INVITE = `http://localhost/sala.html?sala=${ROOM}`;

  it("the library is the reviewed file, served by this app, and loads before the screen", () => {
    expect(createHash("sha256").update(QR_JS).digest("hex")).toBe("79ec86f82856005b1c887905cfccfcfbec3821ca61c7fd5a952faa5f778f791c");
    expect(read("public/vendor/qrcode-generator.LICENSE.txt")).toContain("Copyright (c) 2009 Kazuhiko Arase");
    const scripts = [...new JSDOM(SALA_HTML).window.document.querySelectorAll("script")].map((n) => n.getAttribute("src"));
    expect(scripts.indexOf(QR_FILE)).toBeGreaterThanOrEqual(0);
    expect(scripts.indexOf(QR_FILE)).toBeLessThan(scripts.indexOf("/sala.js"));
    expect(scripts.every((src) => src!.startsWith("/"))).toBe(true);
  });

  it("everybody in the room can show the way in: the QR is the invite link, drawn square by square", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const guest = await guestJoins(srv, "Beto");
    for (const page of [host, guest]) {
      expect(page.$("room-qr").hidden).toBe(false);
      expect(drawnSquares(page.$("room-qr"))).toEqual(expectedSquares(INVITE));
      expect(page.$("room-qr").getAttribute("aria-label")).toBe(`Código QR para entrar a la sala ${ROOM}`);
      expect(page.$("invite-hint").textContent).toContain("escaneen este código");
      expect(page.$("room-link").textContent).toBe(INVITE);
      expect(page.errors).toEqual([]);
    }
  });

  it("is not redrawn by polling, and follows the room and the language", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    const picture = host.$("room-qr").querySelector("svg");

    await guestJoins(srv, "Beto");
    await host.refresh();
    expect(host.names()).toEqual(["Ana", "Beto"]);
    expect(host.$("room-qr").querySelector("svg")).toBe(picture);
    expect(host.$("room-qr").getAttribute("aria-label")).toBe(`Código QR para entrar a la sala ${ROOM}`);

    host.click(host.doc.querySelector('[data-lang="en"]')!);
    expect(host.$("room-qr").querySelector("svg")).toBe(picture);
    expect(host.$("room-qr").getAttribute("aria-label")).toBe(`QR code to join room ${ROOM}`);
    expect(host.$("invite-hint").textContent).toContain("have them scan this");

    host.click("btn-other");
    host.type("create-name", "Ana");
    host.submit("form-create");
    await host.inRoom();
    expect(host.$("room-code").textContent).toBe("SALA33");
    expect(host.$("room-qr").querySelectorAll("svg")).toHaveLength(1);
    expect(drawnSquares(host.$("room-qr"))).toEqual(expectedSquares("http://localhost/sala.html?sala=SALA33"));
  });

  it("the seat link has its own QR, which leaves the page with the dialog", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    const link = await recoveryLinkFor(host, "Beto");

    expect(host.$("dialog-qr").hidden).toBe(false);
    expect(drawnSquares(host.$("dialog-qr"))).toEqual(expectedSquares(link));
    expect(host.$("dialog-qr").getAttribute("aria-label")).toBe("Código QR para devolver su lugar a Beto");
    expect(host.$("dialog-body").textContent).toContain("Que escanee este código");
    // The invitation behind it is out of the camera's way, with its space kept.
    expect(host.$("room-qr").classList.contains("sala-qr--behind")).toBe(true);
    expect(read("public/sala.css")).toMatch(/\.sala-qr--behind \{ visibility: hidden; \}/);

    host.click("dialog-cancel");
    expect(host.$("room-qr").classList.contains("sala-qr--behind")).toBe(false);
    expect(host.$("dialog-qr").hidden).toBe(true);
    expect(host.$("dialog-qr").childNodes).toHaveLength(0);
    expect(host.$("dialog-qr").hasAttribute("aria-label")).toBe(false);

    // The next question is not a link, so it shows no picture.
    host.action("Beto", "remove");
    expect(host.$("dialog").hidden).toBe(false);
    expect(host.$("dialog-qr").hidden).toBe(true);
    expect(host.$("room-qr").classList.contains("sala-qr--behind")).toBe(false);
    expect(host.errors).toEqual([]);
  });

  it("also clears the seat QR when the room closes under the open dialog", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    await recoveryLinkFor(host, "Beto");
    const { token } = host.seats().seats[ROOM];
    await endSession(srv.env, new Request("http://localhost/api/party/room", { method: "DELETE", headers: { "x-party-token": token } }));

    await host.refresh();
    expect(host.view()).toBe("entry");
    expect(host.$("dialog").hidden).toBe(true);
    expect(host.$("dialog-qr").childNodes).toHaveLength(0);
    expect(host.$("dialog-link").textContent).toBe("");
  });

  it("without the library the code and the link still work, and nothing mentions scanning", async () => {
    const srv = server();
    const host = await hostWithRoom(srv, "Ana", { withQr: false });
    await guestJoins(srv, "Beto", { withQr: false });
    await host.refresh();
    expect(host.$("room-qr").hidden).toBe(true);
    expect(host.$("room-code").textContent).toBe(ROOM);
    expect(host.$("room-link").textContent).toBe(INVITE);
    expect(host.$("invite-hint").textContent).toBe("Para invitar, pasales este enlace o que escriban el código en la página de la sala.");

    const link = await recoveryLinkFor(host, "Beto");
    expect(link).toContain("#recuperar=");
    expect(host.$("dialog-qr").hidden).toBe(true);
    expect(host.$("dialog-body").textContent).toBe("Pasale este enlace para que lo abra en el teléfono que va a usar. Sirve una sola vez y vence en 5 minutos.");
    expect(host.errors).toEqual([]);
  });
});

describe("two languages", () => {
  const strings = () => {
    const page = open(server());
    return page.win.UrbanoSala.strings as { es: Record<string, string>; en: Record<string, string> };
  };

  it("both languages have the same words, and every word in the page exists", () => {
    const { es, en } = strings();
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    const doc = new JSDOM(SALA_HTML).window.document;
    const nodes = [...doc.querySelectorAll("[data-sala]")];
    expect(nodes.length).toBeGreaterThan(15);
    for (const node of nodes) {
      // What is written in the file is the Spanish text itself, so the first paint never differs.
      expect(node.textContent!.trim(), node.getAttribute("data-sala")!).toBe(es[node.getAttribute("data-sala")!]);
    }
    const code = SALA_JS.slice(SALA_JS.indexOf("var state = {")); // after the dictionary
    const used = [...code.matchAll(/(?:\bt\(|setNotice\(|showEntry\([^,]*, |\b(?:title|body|bodyQr|ok|status): )"([^"]+)"/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(20);
    for (const key of used) expect(es[key], key).toBeDefined();
  });

  it("switching to English translates the room, including what was already drawn", async () => {
    const srv = server();
    const host = await hostWithRoom(srv);
    await guestJoins(srv, "Beto");
    await host.refresh();
    host.action("Beto", "remove");

    host.click(host.doc.querySelector('[data-lang="en"]')!);
    expect(host.doc.documentElement.lang).toBe("en");
    expect(host.doc.title).toBe("Party room — URBANO Gaming");
    expect(host.$("members-title").textContent).toBe("In the room (2)");
    expect(host.memberItem("Ana").textContent).toContain("Host");
    expect(host.$("dialog-title").textContent).toBe("Remove Beto?");
    expect(host.$("btn-close-room").textContent).toBe("Close the room");
    expect(host.errors).toEqual([]);
  });

  it("works in Spanish, without the language selector, when the shared language module does not load", async () => {
    const srv = server();
    const host = await hostWithRoom(srv, "Ana", { withI18n: false });
    expect(host.$("members-title").textContent).toBe("En la sala (1)");
    expect((host.doc.querySelector(".lang-switch") as HTMLElement).hidden).toBe(true);
    expect(host.errors).toEqual([]);
  });
});

describe("the entry page sends a room code to the Sala", () => {
  const html = read("public/participant.html");
  const source = (name: string) => {
    const start = html.indexOf(`function ${name}(`);
    const from = html.slice(0, start).endsWith("async ") ? start - "async ".length : start;
    const end = html.indexOf("\n}\n", start) + 3;
    expect(start).toBeGreaterThan(0);
    return html.slice(from, end);
  };

  async function join(runtimeType: string) {
    const seen = { opened: [] as unknown[][], joined: [] as string[] };
    const inputs: Record<string, { value: string }> = { "p-roomCode": { value: " sala22 " }, "p-displayName": { value: " Beto " } };
    const context = vm.createContext({
      document: { getElementById: (id: string) => inputs[id] },
      getJson: async () => ({ status: 200, json: { runtimeType } }),
      show: () => {},
      renderNotice: () => {},
      openPartyRoom: (...args: unknown[]) => void seen.opened.push(args),
      postJson: async (url: string) => (seen.joined.push(url), { status: 400, json: {} }),
      classifyError: () => null,
      classifyPokerError: () => null,
      PokerParticipant: { joinPokerTable: async () => (seen.joined.push("poker"), { status: 400, json: {} }) },
      gamingAccessToken: null,
    });
    vm.runInContext(`${source("joinSession")}\nthis.run = joinSession;`, context);
    await (context as any).run();
    return seen;
  }

  it("opens the Sala for a Party Room and joins nothing itself", async () => {
    expect(await join("PARTY_ROOM")).toEqual({ opened: [["SALA22", "Beto"]], joined: [] });
  });

  it("leaves Session and Poker codes exactly as before", async () => {
    expect(await join("SESSION")).toEqual({ opened: [], joined: ["/api/sessions/SALA22/join"] });
    expect(await join("POKER_TABLE")).toEqual({ opened: [], joined: ["poker"] });
  });

  it("carries the name in this tab's storage, not in the address", () => {
    const stored: Record<string, string> = {};
    const visited: string[] = [];
    const context = vm.createContext({
      sessionStorage: { setItem: (k: string, v: string) => void (stored[k] = v) },
      window: { location: { assign: (url: string) => void visited.push(url) } },
      encodeURIComponent,
    });
    vm.runInContext(`${source("openPartyRoom")}\nopenPartyRoom("SALA22", "Beto Pérez");`, context);
    expect(visited).toEqual(["/sala.html?sala=SALA22"]);
    expect(stored).toEqual({ "urbano.party.prefillName": "Beto Pérez" });
  });
});
