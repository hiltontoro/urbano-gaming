import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { bearer, fakeUrbanoAuth } from "./helpers/players";

/**
 * Inviting to a Level 33 room (founder, 2026-12-14): from the waiting room a
 * phone shares a link or shows a QR, and whoever opens it joins with their
 * account (2026-12-31): no name to type.
 * The real page runs here; only the server is stood in for.
 */

const html = readFileSync(join(__dirname, "..", "public", "level33.html"), "utf8");
const vendor = readFileSync(join(__dirname, "..", "public", "vendor", "qrcode-generator-2.0.4.js"), "utf8");
const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
const playGate = readFileSync(join(__dirname, "..", "public", "playGate.js"), "utf8");

type Call = { method: string; path: string; body: any; headers: Record<string, string> };
const open: JSDOM[] = [];
afterEach(() => { open.splice(0).forEach((dom) => dom.window.close()); });

function roomView(code: string, isHost: boolean, started = false) {
  return {
    code, started, expiresAt: 1_800_000_000_000, you: { id: "p1", isHost },
    members: [{ id: "p1", name: "Ana", avatar: "🦊" }], avatars: ["🦊", "🐸"],
    settings: { rounds: 10, spice: 1, adultMode: false, finalAwards: true },
    album: [], photos: [], game: null,
  };
}

async function settle() { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); }

async function phone(options: { address?: string; session?: { code: string; token: string }; rooms?: Record<string, ReturnType<typeof roomView>>; share?: (data: any) => Promise<void>; copy?: (text: string) => Promise<void> } = {}) {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, ""), {
    url: "https://gaming.urbanohn.com/level33.html" + (options.address ?? ""), runScripts: "outside-only",
  });
  open.push(dom);
  const window = dom.window as any;
  const calls: Call[] = [];
  const rooms = options.rooms ?? {};
  if (options.session) window.localStorage.setItem("level33-sala", JSON.stringify(options.session));
  window.requestAnimationFrame = () => 0;
  window.fetch = async (url: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
    const path = url.replace("/api/level33/rooms", "");
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : null, headers: { ...init.headers } });
    const joined = /^\/(\w+)\/join$/.exec(path);
    const data = joined ? { code: joined[1], token: "t-new" } : rooms[path.slice(1)];
    return { ok: !!data, status: data ? 200 : 404, json: async () => data ?? { error: "NOT_FOUND" } };
  };
  if (options.share) Object.defineProperty(window.navigator, "share", { value: options.share });
  if (options.copy) Object.defineProperty(window.navigator, "clipboard", { value: { writeText: options.copy } });
  fakeUrbanoAuth(window, "Beto");
  window.eval(vendor);
  window.eval(playGate);
  window.eval(script);
  await settle();
  const doc = window.document as Document;
  const press = async (label: string) => {
    const found = Array.from(doc.querySelectorAll("button")).find((b) => b.textContent!.includes(label));
    if (!found) throw new Error("no button " + label);
    found.click();
    await settle();
  };
  return { window, doc, calls, press, text: () => doc.body.textContent ?? "" };
}

const HOSTING = { session: { code: "ABC234", token: "t" }, rooms: { ABC234: roomView("ABC234", true) } };
const LINK = "https://gaming.urbanohn.com/level33.html?sala=ABC234";

describe("inviting to a Level 33 room", () => {
  it("shares a link that carries the room code and nothing secret", async () => {
    const shared: any[] = [];
    const host = await phone({ ...HOSTING, share: async (data) => { shared.push(data); } });
    await host.press("Compartir enlace");
    expect(shared).toHaveLength(1);
    expect(shared[0].url).toBe(LINK);
    expect(JSON.stringify(shared[0])).not.toContain('"t"');
  });

  it("copies the link where the phone has no share sheet", async () => {
    const copied: string[] = [];
    const host = await phone({ ...HOSTING, copy: async (text) => { copied.push(text); } });
    await host.press("Compartir enlace");
    expect(copied).toEqual([LINK]);
    expect(host.text()).toContain("Enlace copiado");
  });

  it("does nothing more when the person closes the share sheet", async () => {
    const copied: string[] = [];
    const host = await phone({ ...HOSTING, share: async () => { throw Object.assign(new Error(), { name: "AbortError" }); }, copy: async (text) => { copied.push(text); } });
    await host.press("Compartir enlace");
    expect(copied).toEqual([]);
  });

  it("shows the QR with the code and the link, and takes it away", async () => {
    const host = await phone(HOSTING);
    await host.press("Mostrar QR");
    const closer = host.doc.getElementById("closer")!;
    expect(closer.style.display).toBe("grid");
    expect(closer.querySelector("svg.qr path")!.getAttribute("d")!.length).toBeGreaterThan(200);
    expect(closer.textContent).toContain("ABC234");
    expect(closer.textContent).toContain(LINK);
    await host.press("Listo");
    expect(closer.style.display).toBe("none");
  });

  it("opens the join form with the code already written, and asks for no name: the account's is used", async () => {
    const guest = await phone({ address: "?sala=abc234", rooms: { ABC234: roomView("ABC234", false) } });
    expect((guest.doc.getElementById("f-code") as HTMLInputElement).value).toBe("ABC234");
    expect(guest.doc.getElementById("f-name")).toBeNull();
    expect(guest.doc.querySelector(".pg-box strong")!.textContent).toBe("Beto");
    await guest.press("Entrar a la sala");
    const join = guest.calls.find((c) => c.method === "POST")!;
    expect({ path: join.path, body: join.body }).toEqual({ path: "/ABC234/join", body: {} });
    expect(join.headers.authorization).toBe(bearer("Beto"));
    expect(join.headers["x-level33-token"]).toBeUndefined(); // no seat was left on this phone
    expect(guest.window.location.search).toBe("");
  });

  it("ignores an address that is not a room code", async () => {
    const guest = await phone({ address: "?sala=%3Cimg%20src%3Dx%3E" });
    expect(guest.doc.getElementById("f-code")).toBeNull();
    expect(guest.text()).toContain("Tengo un código");
  });

  it("goes straight to the form when the room this phone remembers is gone", async () => {
    const guest = await phone({ address: "?sala=ABC234", session: { code: "OLD234", token: "t" } });
    expect((guest.doc.getElementById("f-code") as HTMLInputElement).value).toBe("ABC234");
    expect(guest.doc.getElementById("error")!.textContent).toBe("");
  });

  it("asks a guest who is in another room before leaving it", async () => {
    const guest = await phone({ address: "?sala=ABC234", session: { code: "OTH234", token: "t" }, rooms: { OTH234: roomView("OTH234", false) } });
    expect(guest.text()).toContain("Te invitaron a otra sala");
    expect(guest.window.localStorage.getItem("level33-sala")).toContain("OTH234");
    await guest.press("Salir y entrar a la otra");
    expect((guest.doc.getElementById("f-code") as HTMLInputElement).value).toBe("ABC234");
  });

  it("never lets an invitation drop the room this phone opened", async () => {
    const host = await phone({ address: "?sala=ABC234", session: { code: "OTH234", token: "t" }, rooms: { OTH234: roomView("OTH234", true) } });
    expect(host.text()).toContain("primero cerrala");
    expect(host.text()).not.toContain("Salir y entrar a la otra");
    await host.press("Quedarme aquí");
    expect(host.doc.getElementById("invited")!.textContent).toBe("");
    expect(host.window.location.search).toBe("");
  });
});
