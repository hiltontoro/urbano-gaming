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
    ["a server error", async () => ({ ok: false, status: 500 }), "No se pudo entrar. Revisá tu conexión e intentá de nuevo."],
    ["no connection", async () => Promise.reject(new Error("offline")), "No se pudo entrar. Revisá tu conexión e intentá de nuevo."],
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

describe("the language of the site", () => {
  const link = "https://gaming.urbanohn.com/cruza/ABC234";

  /** A real window with the site's language module, as the pages that use roomShare.js load it. */
  function bilingual(lang: "es" | "en", answer: () => Promise<unknown> = async () => ({ ok: false, status: 404 })) {
    const dom = new JSDOM("<body></body>", { url: "https://gaming.test/", runScripts: "outside-only" });
    const win = dom.window as any;
    win.fetch = vi.fn(answer);
    win.eval(read("public/urbanoI18n.js"));
    win.UrbanoI18n.setLang(lang);
    win.eval(read("public/triviaScreenQr.js"));
    win.eval(read("public/roomShare.js"));
    const doc: Document = win.document;
    const form = win.RoomShare.codeEntry() as HTMLFormElement;
    const invite = win.RoomShare.invite("ABC234", link) as HTMLElement;
    doc.body.append(form, invite);
    const enter = (value: string) => {
      form.querySelector("input")!.value = value;
      form.dispatchEvent(new win.Event("submit", { cancelable: true }));
    };
    const words = () => ({
      label: form.querySelector("label")!.textContent,
      button: form.querySelector("button")!.textContent,
      status: form.querySelector('[role="status"]')!.textContent,
      help: invite.querySelector(".rs-help")!.textContent,
      code: invite.querySelector(".rs-label")!.textContent,
      qr: invite.querySelector("svg.rs-qr")!.getAttribute("aria-label"),
    });
    return { win, doc, form, invite, enter, words };
  }

  const ENGLISH = {
    label: "Have a code?",
    button: "Join",
    status: "",
    help: "Have them scan this QR with their phone camera.",
    code: "Code",
    qr: "QR code to join the game",
  };
  const SPANISH = {
    label: "¿Tenés un código?",
    button: "Entrar",
    status: "",
    help: "Que escanee este QR con la cámara de su teléfono.",
    code: "Código",
    qr: "Código QR para entrar a la partida",
  };

  it("is used for everything that is said or read aloud", () => {
    expect(bilingual("en").words()).toEqual(ENGLISH);
    expect(bilingual("es").words()).toEqual(SPANISH);
  });

  it("rewrites what is on screen when it changes, a message already shown included", async () => {
    const page = bilingual("es");
    page.enter("ABC");
    expect(page.words().status).toBe("El código tiene 6 letras y números.");
    page.win.UrbanoI18n.setLang("en");
    expect(page.words()).toEqual({ ...ENGLISH, status: "The code has 6 letters and numbers." });

    page.enter("ABC234");
    expect(page.words().status).toBe(""); // looking it up: nothing to say yet
    page.win.UrbanoI18n.setLang("es");
    await settled();
    expect(page.words()).toEqual({ ...SPANISH, status: "No encontramos una partida con ese código." });
    page.win.UrbanoI18n.setLang("en");
    expect(page.words().status).toBe("We couldn't find a game with that code.");
  });

  it("follows a language module that loads after it, as on /host.html", () => {
    const dom = new JSDOM("<body></body>", { url: "https://gaming.test/", runScripts: "outside-only" });
    const win = dom.window as any;
    win.eval(read("public/triviaScreenQr.js"));
    win.eval(read("public/roomShare.js"));
    win.eval(read("public/urbanoI18n.js"));
    const invite = win.RoomShare.invite("ABC234", link) as HTMLElement;
    win.document.body.append(invite);
    expect(invite.querySelector(".rs-label")!.textContent).toBe("Código");
    win.UrbanoI18n.setLang("en");
    expect(invite.querySelector(".rs-label")!.textContent).toBe("Code");
    const host = read("public/host.html");
    expect(host.indexOf('<script src="/roomShare.js"></script>')).toBeLessThan(host.indexOf('<script src="/urbanoI18n.js'));
  });

  it("stays in Spanish beside a language module that cannot tell the language", () => {
    const dom = new JSDOM("<body></body>", { url: "https://gaming.test/", runScripts: "outside-only" });
    const win = dom.window as any;
    win.UrbanoI18n = { setLang: () => {} };
    win.eval(read("public/triviaScreenQr.js"));
    win.eval(read("public/roomShare.js"));
    const invite = win.RoomShare.invite("ABC234", link) as HTMLElement;
    expect(invite.querySelector(".rs-label")!.textContent).toBe("Código");
  });

  it("leaves a QR's own label, given by the page that drew it, as it is", () => {
    const page = bilingual("es");
    const theirs = page.win.RoomShare.qr(link, "Código QR para entrar al concurso") as SVGElement;
    page.doc.body.append(theirs);
    page.win.UrbanoI18n.setLang("en");
    expect(theirs.getAttribute("aria-label")).toBe("Código QR para entrar al concurso");
  });
});
