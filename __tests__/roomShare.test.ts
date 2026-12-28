import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

/**
 * «Tengo un código» and the room's QR (public/roomShare.js), run as the pages run it, with a stand-in window so that
 * where it sends the player can be read.
 */

const read = (relative: string) => readFileSync(path.join(process.cwd(), relative), "utf8");

function load(answer: () => Promise<unknown> = async () => ({ ok: true, status: 200, json: async () => ({}) })) {
  const { document, Event } = new JSDOM("<body></body>").window;
  const root: any = { document, fetch: vi.fn(answer), location: { assign: vi.fn() } };
  for (const file of ["public/triviaScreenQr.js", "public/roomShare.js"]) new Function("window", read(file))(root);
  return { root, document, Event };
}

function typed(value: string, answer?: () => Promise<unknown>) {
  const { root, document, Event } = load(answer);
  const form = root.RoomShare.codeEntry() as HTMLFormElement;
  document.body.appendChild(form);
  form.querySelector("input")!.value = value;
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  submit();
  const status = () => form.querySelector('[role="status"]')!.textContent;
  return { root, form, submit, status, button: () => form.querySelector("button")! };
}

const found = (runtimeType: string) => async () => ({ ok: true, status: 200, json: async () => ({ runtimeType }) });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("«Tengo un código»", () => {
  it.each([
    ["DUEL_ROOM", "/duelo/ABC234"],
    ["RADAR_ROOM", "/radar/ABC234"],
    ["LINEA_ROOM", "/linea/ABC234"],
    ["CHESS_ROOM", "/ajedrez/ABC234"],
    ["CRUZA_ROOM", "/cruza/ABC234"],
    ["SESSION", "/participant.html?code=ABC234"],
    ["POKER_TABLE", "/participant.html?code=ABC234"],
    ["PARTY_ROOM", "/participant.html?code=ABC234"],
  ])("takes a %s code to its own page", async (runtimeType, address) => {
    const { root } = typed("ABC234", found(runtimeType));
    await settled();
    expect(root.fetch).toHaveBeenCalledWith("/api/rooms/ABC234", { cache: "no-store" });
    expect(root.location.assign).toHaveBeenCalledWith(address);
  });

  it("tidies what was typed", async () => {
    const { root } = typed(" abc-2 34 ", found("CRUZA_ROOM"));
    await settled();
    expect(root.location.assign).toHaveBeenCalledWith("/cruza/ABC234");
  });

  it.each(["", "ABC", "ABC2345", "ABC10O", "../../x"])("asks nothing for «%s», which is not a code", (value) => {
    const { root, status } = typed(value);
    expect(status()).toBe("El código tiene 6 letras y números.");
    expect(root.fetch).not.toHaveBeenCalled();
    expect(root.location.assign).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown code", async () => ({ ok: false, status: 404 }), "No encontramos una partida con ese código."],
    ["a server error", async () => ({ ok: false, status: 500 }), "No se pudo entrar. Revisa tu conexión e intenta de nuevo."],
    ["no connection", async () => Promise.reject(new Error("offline")), "No se pudo entrar. Revisa tu conexión e intenta de nuevo."],
  ])("says so for %s, and lets them try again", async (_case, answer, message) => {
    const { root, status, button } = typed("ABC234", answer);
    await settled();
    expect(status()).toBe(message);
    expect(button().disabled).toBe(false);
    expect(root.location.assign).not.toHaveBeenCalled();
  });

  it("looks a code up once while it waits for the answer", () => {
    const { root, submit } = typed("ABC234", () => new Promise(() => {}));
    submit();
    expect(root.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("the room's QR and code", () => {
  const link = "https://gaming.urbanohn.com/cruza/ABC234";

  it("draws the link's own QR, with its quiet border, and the code", () => {
    const { root } = load();
    const box = root.RoomShare.invite("ABC234", link) as HTMLElement;
    const matrix: boolean[][] = root.TriviaScreenQr.matrix(link);
    const dark = matrix.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x + 4} ${y + 4}h1v1h-1z`] : []))).join("");
    const svg = box.querySelector("svg.rs-qr")!;
    expect(svg.getAttribute("viewBox")).toBe(`0 0 ${matrix.length + 8} ${matrix.length + 8}`);
    expect(svg.querySelector("path")!.getAttribute("d")).toBe(dark);
    expect(box.querySelector(".rs-code")!.textContent).toBe("ABC234");
  });

  it("still shows the code when a link cannot be drawn", () => {
    const { root } = load();
    const box = root.RoomShare.invite("ABC234", "https://gaming.urbanohn.com/" + "x".repeat(400)) as HTMLElement;
    expect(box.querySelector("svg")).toBeNull();
    expect(box.querySelector(".rs-code")!.textContent).toBe("ABC234");
  });

  it.each(["duelo", "radar", "linea", "ajedrez", "cruza"])("is loaded by /%s before the page's own script", (page) => {
    const html = read(`public/${page}.html`);
    const at = (text: string) => {
      expect(html).toContain(text);
      return html.indexOf(text);
    };
    at('<link rel="stylesheet" href="/roomShare.css">');
    expect(at('<script src="/triviaScreenQr.js"></script>')).toBeLessThan(at('<script src="/roomShare.js"></script>'));
    expect(at('<script src="/roomShare.js"></script>')).toBeLessThan(at(`<script src="/${page}.js"></script>`));
  });
});
