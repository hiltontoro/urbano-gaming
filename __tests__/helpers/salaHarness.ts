import { expect } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { InMemoryPartyRepository } from "../../lib/party/db/inMemoryPartyRepository";
import {
  claimSeat,
  createImpostor,
  createPapelitosMatch,
  createRoom,
  endSession,
  impostorCommand,
  confesionesCommand,
  createConfesiones,
  createPuraPaja,
  createSumazo,
  readSumazo,
  sumazoCommand,
  createPizarrazo,
  pizarrazoCommand,
  readConfesiones,
  readPuraPaja,
  puraPajaCommand,
  readPizarrazo,
  joinRoom,
  findSeat,
  matchCommand,
  offerSeatRecovery,
  readImpostor,
  readMatch,
  readRoom,
  removeMember,
  transferHost,
  type PartyHttpEnv,
} from "../../lib/party/http/handlers";
import { ConfesionesService } from "../../lib/party/service/confesionesService";
import { PuraPajaService } from "../../lib/party/service/puraPajaService";
import { SumazoService } from "../../lib/party/service/sumazoService";
import { ImpostorService } from "../../lib/party/service/impostorService";
import { PizarrazoService } from "../../lib/party/service/pizarrazoService";
import { PapelitosService } from "../../lib/party/service/papelitosService";
import { PartyService } from "../../lib/party/service/partyService";
import { InMemoryRoomStore } from "../../lib/rooms/db/inMemoryRoomRepository";

/**
 * Runs the shipped Sala files — sala.html, sala.js, papelitos.js, impostor.js, sessionSync.js, urbanoI18n.js and the QR library — in jsdom against
 * the REAL HTTP handlers and the in-memory repository, so no server answer is made up. A "phone" is its own browser storage: opening a
 * page again with the same phone is a reload, a closed tab or a second scan of the QR. Layout is checked separately in a real browser.
 */

export const ROOT = process.cwd();
export const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
export const SALA_HTML = read("public/sala.html");
export const SALA_JS = read("public/sala.js");
export const SYNC_JS = read("public/sessionSync.js");
export const I18N_JS = read("public/urbanoI18n.js");
export const GAME_JS = read("public/papelitos.js");
export const IMPOSTOR_JS = read("public/impostor.js");
export const PIZARRAZO_JS = read("public/pizarrazo.js");
export const CONFESIONES_JS = read("public/confesiones.js");
export const PURA_PAJA_JS = read("public/purapaja.js");
export const SUMAZO_JS = read("public/sumazo.js");
export const RULES_JS = read("public/reglas.js");
export const QR_FILE = "/vendor/qrcode-generator-2.0.4.js";
export const QR_JS = read(`public${QR_FILE}`);

export const ROOM = "SALA22";

export function server() {
  const repo = new InMemoryPartyRepository(new InMemoryRoomStore());
  const codes = [ROOM, "SALA33", "SALA44"];
  const service = new PartyService({ repo, newRoomCode: () => codes.shift()! });
  /** The server's clock and the phones': moved by hand, so a turn's time passes without waiting for it. */
  const clock = { offset: 0, now: () => Date.now() + clock.offset };
  const env: PartyHttpEnv = {
    service,
    papelitos: new PapelitosService({ party: service, repo, now: clock.now }),
    impostor: new ImpostorService({ party: service, repo, now: clock.now }),
    pizarrazo: new PizarrazoService({ party: service, repo, now: clock.now }),
    confesiones: new ConfesionesService({ party: service, repo, now: clock.now }),
    puraPaja: new PuraPajaService({ party: service, repo, now: clock.now }),
    sumazo: new SumazoService({ party: service, repo, now: clock.now }),
    resolveAccount: async (header) =>
      header === "Bearer account-ana"
        ? { status: "authenticated", accountId: "gaming-member-ana", displayName: "Ana Cuenta" }
        : header
          ? { status: "invalid_token" }
          : { status: "guest" },
    logError: () => {},
  };
  return { env, repo, service, clock, live: liveBus() };
}

type LiveEnd = { message(m: any): void; status(up: boolean): void };

/** Stands in for the live line between phones (pizarrazoLive.js): what one sends, the others on the same topic receive. */
export function liveBus() {
  const topics = new Map<string, Set<LiveEnd>>();
  const sent: Array<{ topic: string; message: any }> = [];
  return {
    sent,
    topics,
    open(topic: string, on: LiveEnd) {
      const ends = topics.get(topic) ?? new Set<LiveEnd>();
      topics.set(topic, ends);
      let closed = false;
      // Joining takes a moment, as it does for real.
      setTimeout(() => {
        if (closed) return;
        ends.add(on);
        on.status(true);
      }, 0);
      return {
        send(message: unknown) {
          if (!ends.has(on)) return;
          const wire = JSON.stringify(message);
          sent.push({ topic, message: JSON.parse(wire) });
          for (const other of ends) if (other !== on) other.message(JSON.parse(wire));
        },
        close() {
          closed = true;
          ends.delete(on);
        },
      };
    },
  };
}
export type Server = ReturnType<typeof server>;

type Call = { method: string; path: string; headers: Record<string, string>; body: any };

/** The same paths the app serves. Each one is checked against its route file, so the page cannot call an address that does not exist. */
const ROUTES: Array<[string, RegExp, string, (env: PartyHttpEnv, request: Request, id: string) => Promise<Response>]> = [
  ["POST", /^\/api\/party\/rooms$/, "rooms", (env, r) => createRoom(env, r)],
  ["POST", /^\/api\/party\/rooms\/([^/]+)\/join$/, "rooms/[code]/join", (env, r, code) => joinRoom(env, r, code)],
  ["POST", /^\/api\/party\/rooms\/([^/]+)\/seat$/, "rooms/[code]/seat", (env, r, code) => findSeat(env, r, code)],
  ["GET", /^\/api\/party\/room$/, "room", (env, r) => readRoom(env, r)],
  ["DELETE", /^\/api\/party\/room$/, "room", (env, r) => endSession(env, r)],
  ["POST", /^\/api\/party\/room\/host$/, "room/host", (env, r) => transferHost(env, r)],
  ["DELETE", /^\/api\/party\/room\/members\/([^/]+)$/, "room/members/[memberId]", (env, r, id) => removeMember(env, r, id)],
  ["POST", /^\/api\/party\/room\/members\/([^/]+)\/seat$/, "room/members/[memberId]/seat", (env, r, id) => offerSeatRecovery(env, r, id)],
  ["POST", /^\/api\/party\/seats\/claim$/, "seats/claim", (env, r) => claimSeat(env, r)],
  ["GET", /^\/api\/party\/match$/, "match", (env, r) => readMatch(env, r)],
  ["POST", /^\/api\/party\/match$/, "match", (env, r) => createPapelitosMatch(env, r)],
  ["POST", /^\/api\/party\/match\/([^/]+)$/, "match/[command]", (env, r, command) => matchCommand(env, r, command)],
  ["GET", /^\/api\/party\/impostor$/, "impostor", (env, r) => readImpostor(env, r)],
  ["POST", /^\/api\/party\/impostor$/, "impostor", (env, r) => createImpostor(env, r)],
  ["POST", /^\/api\/party\/impostor\/([^/]+)$/, "impostor/[command]", (env, r, command) => impostorCommand(env, r, command)],
  ["GET", /^\/api\/party\/pizarrazo$/, "pizarrazo", (env, r) => readPizarrazo(env, r)],
  ["POST", /^\/api\/party\/pizarrazo$/, "pizarrazo", (env, r) => createPizarrazo(env, r)],
  ["POST", /^\/api\/party\/pizarrazo\/([^/]+)$/, "pizarrazo/[command]", (env, r, command) => pizarrazoCommand(env, r, command)],
  ["GET", /^\/api\/party\/confesiones$/, "confesiones", (env, r) => readConfesiones(env, r)],
  ["POST", /^\/api\/party\/confesiones$/, "confesiones", (env, r) => createConfesiones(env, r)],
  ["POST", /^\/api\/party\/confesiones\/([^/]+)$/, "confesiones/[command]", (env, r, command) => confesionesCommand(env, r, command)],
  ["GET", /^\/api\/party\/pura-paja$/, "pura-paja", (env, r) => readPuraPaja(env, r)],
  ["POST", /^\/api\/party\/pura-paja$/, "pura-paja", (env, r) => createPuraPaja(env, r)],
  ["POST", /^\/api\/party\/pura-paja\/([^/]+)$/, "pura-paja/[command]", (env, r, command) => puraPajaCommand(env, r, command)],
  ["GET", /^\/api\/party\/sumazo$/, "sumazo", (env, r) => readSumazo(env, r)],
  ["POST", /^\/api\/party\/sumazo$/, "sumazo", (env, r) => createSumazo(env, r)],
  ["POST", /^\/api\/party\/sumazo\/([^/]+)$/, "sumazo/[command]", (env, r, command) => sumazoCommand(env, r, command)],
];

export class Phone {
  readonly storage = new Map<string, string>();
  /** The tab's own storage: kept only when the same tab is reloaded (options.sameTab). */
  readonly tab = new Map<string, string>();
}

const windows: Array<{ close(): void }> = [];
/** Call from afterEach: a page left open keeps polling. */
export function closePages() {
  while (windows.length) windows.pop()!.close();
}

export const tick = () => new Promise((r) => setTimeout(r, 0));
export async function until(predicate: () => boolean, label: string, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await tick();
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
  }
}

export interface OpenOptions {
  url?: string;
  phone?: Phone;
  /** The page is a reload of the phone's tab, so the tab's storage is still there. */
  sameTab?: boolean;
  /** false: the shared language module failed to load. */
  withI18n?: boolean;
  /** false: the QR library failed to load. */
  withQr?: boolean;
  accountToken?: string;
  prefillName?: string;
}

export function open(srv: Server, options: OpenOptions = {}) {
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
  const realNow = win.Date.now.bind(win.Date);
  win.Date.now = () => realNow() + srv.clock.offset;

  Object.defineProperty(win, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => (phone.storage.has(key) ? phone.storage.get(key)! : null),
      setItem: (key: string, value: string) => void phone.storage.set(key, String(value)),
      removeItem: (key: string) => void phone.storage.delete(key),
    },
  });
  if (!options.sameTab) phone.tab.clear();
  Object.defineProperty(win, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => (phone.tab.has(key) ? phone.tab.get(key)! : null),
      setItem: (key: string, value: string) => void phone.tab.set(key, String(value)),
      removeItem: (key: string) => void phone.tab.delete(key),
    },
  });
  if (options.prefillName !== undefined) win.sessionStorage.setItem("urbano.party.prefillName", options.prefillName);

  const calls: Call[] = [];
  /** hold, holdPost: the next read or command is answered by the server now but reaches the page only when released. */
  const network = { online: true, hold: null as null | Promise<void>, holdPost: null as null | Promise<void> };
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
      const slot = method === "GET" ? "hold" : method === "POST" ? "holdPost" : null;
      const held = slot ? network[slot] : null;
      if (held) network[slot!] = null;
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
  win.eval(GAME_JS);
  win.eval(IMPOSTOR_JS);
  // jsdom has no canvas; the board keeps its strokes and simply paints nothing.
  win.HTMLCanvasElement.prototype.getContext = () => null;
  win.UrbanoLive = srv.live;
  win.eval(PIZARRAZO_JS);
  win.eval(CONFESIONES_JS);
  win.eval(PURA_PAJA_JS);
  win.eval(SUMAZO_JS);
  win.eval(RULES_JS);
  win.eval(SALA_JS);

  const $ = (id: string) => doc.getElementById(id) as HTMLElement;
  const view = () => ["loading", "entry", "recover", "room"].find((name) => !$(`view-${name}`).hidden)!;
  const click = (target: string | Element) => (typeof target === "string" ? $(target) : (target as HTMLElement)).click();
  const type = (id: string, value: string) => void (($(id) as HTMLInputElement).value = value);
  const submit = (id: string) => void $(id).dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  const names = () => [...doc.querySelectorAll("#members .sala-member-name")].map((n) => n.textContent);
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
export type Page = ReturnType<typeof open>;

export async function hostWithRoom(srv: Server, name = "Ana", options: OpenOptions = {}) {
  const page = open(srv, options);
  await until(() => page.view() === "entry", "entry");
  page.type("create-name", name);
  page.submit("form-create");
  await page.inRoom();
  return page;
}

export async function guestJoins(srv: Server, name: string, options: OpenOptions = {}) {
  const page = open(srv, { url: `/sala.html?sala=${ROOM}`, ...options });
  await until(() => page.view() === "entry", "entry");
  page.type("join-name", name);
  page.submit("form-join");
  await page.inRoom();
  return page;
}
