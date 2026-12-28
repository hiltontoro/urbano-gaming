/**
 * The QR of every Poker table (Founder, 2026-12-27): public/pokerShare.js (the shared room QR, public/roomShare.js, made for the
 * places where the code is already on the screen), and the creator's card on host.html. The seat choice and the in-table room-code
 * panel are tested with the rest of the table in pokerParticipantUi.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "jsdom";

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const QR = ["public/triviaScreenQr.js", "public/roomShare.js", "public/pokerShare.js"].map(read);
const HOST_HTML = read("public/host.html");
const PARTICIPANT_HTML = read("public/participant.html");

const windows: Array<{ close(): void }> = [];
afterEach(() => {
  for (const w of windows.splice(0)) w.close();
});

function page(scripts: string[], url = "http://localhost/participant.html") {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url, runScripts: "outside-only", virtualConsole: new VirtualConsole() });
  windows.push(dom.window);
  const win = dom.window as any;
  for (const script of scripts) win.eval(script);
  return win;
}

describe("PokerShare", () => {
  it("builds the room's QR from the entry link, at the page's own address, with the code filled in", () => {
    const win = page(QR, "https://gaming.urbanohn.com/host.html?experience=poker");
    const links: string[] = [];
    const real = win.TriviaScreenQr.matrix;
    win.TriviaScreenQr.matrix = (link: string) => (links.push(link), real(link));
    expect(win.PokerShare.link("ABC234")).toBe("https://gaming.urbanohn.com/participant.html?code=ABC234");
    const node = win.PokerShare.qr("ABC234") as HTMLElement;
    expect(links).toEqual(["https://gaming.urbanohn.com/participant.html?code=ABC234"]);
    expect(node.classList.contains("poker-share")).toBe(true);
    const svg = node.querySelector("svg.rs-qr")!;
    expect(svg.getAttribute("role")).toBe("img");
    expect(svg.querySelector("path")!.getAttribute("d")!.length).toBeGreaterThan(200); // an actual picture, not an empty square
  });

  it("keeps the picture and its line, and puts away the code written again (the screen shows it already)", () => {
    const win = page(QR);
    const node = win.PokerShare.qr("ABC234") as HTMLElement;
    expect(node.querySelector<HTMLElement>(".rs-code")!.hidden).toBe(true);
    expect(node.querySelector<HTMLElement>(".rs-label")!.hidden).toBe(true);
    expect(node.querySelector<HTMLElement>(".rs-help")!.hidden).toBe(false);
    expect(node.querySelector<HTMLElement>(".rs-help")!.textContent).toContain("QR");
  });

  it("gives nothing, rather than an empty block or an error, when the pieces are missing or the picture cannot be drawn", () => {
    expect(page([QR[2]]).PokerShare.qr("ABC234")).toBeNull(); // no RoomShare on the page
    expect(page(QR).PokerShare.qr("")).toBeNull();
    expect(page(QR).PokerShare.qr(undefined)).toBeNull();
    const noMatrix = page(QR);
    noMatrix.TriviaScreenQr.matrix = () => {
      throw new Error("too long to draw");
    };
    expect(noMatrix.PokerShare.qr("ABC234")).toBeNull();
    const broken = page(QR);
    broken.RoomShare.invite = () => {
      throw new Error("boom");
    };
    expect(broken.PokerShare.qr("ABC234")).toBeNull();
  });

  it("is on the pages that show a table's code to its creator, loaded after the encoder and before the table module", () => {
    for (const [name, html, module] of [["participant.html", PARTICIPANT_HTML, "pokerParticipant.js"], ["host.html", HOST_HTML, null]] as const) {
      const order = ["/triviaScreenQr.js", "/roomShare.js", "/pokerShare.js", ...(module ? [`/${module}`] : [])].map((src) => html.indexOf(`<script src="${src}"></script>`));
      expect(order.every((i) => i > 0), `${name} loads them`).toBe(true);
      expect([...order].sort((a, b) => a - b), `${name} in order`).toEqual(order);
      expect(html, name).toContain('<link rel="stylesheet" href="/roomShare.css">');
    }
  });
});

describe("the creator's card on host.html", () => {
  function host(withQr: boolean) {
    const dom = new JSDOM(HOST_HTML, {
      url: "http://localhost/host.html?experience=poker", runScripts: "dangerously", virtualConsole: new VirtualConsole(),
      beforeParse(window: any) {
        window.fetch = async () => ({ status: 404, json: async () => ({}) });
        window.eval(read("public/sessionSync.js"));
        if (withQr) for (const script of QR) window.eval(script);
        window.UrbanoAuth = {
          attachSignInButton() {}, onIdentityChange: async () => {}, onIdentityReset: async () => {},
          getState: async () => ({ status: "authenticated" }), getAccessToken: async () => null,
        };
      },
    });
    windows.push(dom.window);
    return dom.window as any;
  }
  const showTable = (win: any, roomCode: string) =>
    win.eval(`pokerHostState = { pokerTableId: "t-1", roomCode: ${JSON.stringify(roomCode)}, hostToken: "h-1" }; showPokerHostPanels();`);

  it("shows the table's QR under its code, and shows it again for a new table without piling them up", async () => {
    const win = host(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const slot = win.document.getElementById("pokerRoomShare") as HTMLElement;
    expect(slot.closest("#pokerRoomCodeCard"), "inside the card with the code").not.toBeNull();
    expect(slot.previousElementSibling!.id).toBe("pokerRoomCodeDisplay");
    expect(slot.children).toHaveLength(0); // nothing before there is a table
    const links: string[] = [];
    const real = win.TriviaScreenQr.matrix;
    win.TriviaScreenQr.matrix = (link: string) => (links.push(link), real(link));
    showTable(win, "ABC234");
    expect(win.document.getElementById("pokerRoomCodeDisplay").textContent).toBe("ABC234");
    expect(slot.querySelectorAll("svg.rs-qr")).toHaveLength(1);
    showTable(win, "XYZ789");
    expect(slot.querySelectorAll("svg.rs-qr")).toHaveLength(1);
    expect(links).toEqual(["http://localhost/participant.html?code=ABC234", "http://localhost/participant.html?code=XYZ789"]);
  });

  it("is left empty, with the code still shown, when the QR pieces did not load", async () => {
    const win = host(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    showTable(win, "ABC234");
    expect(win.document.getElementById("pokerRoomCodeDisplay").textContent).toBe("ABC234");
    expect(win.document.getElementById("pokerRoomShare").children).toHaveLength(0);
  });
});
