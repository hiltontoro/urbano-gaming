import { afterEach, describe, expect, it } from "vitest";

import { findWord } from "../lib/pizarrazo/words";
import {
  closePages,
  guestJoins,
  hostWithRoom,
  PIZARRAZO_JS,
  ROOM,
  SALA_HTML,
  server,
  until,
  type Page,
  type Server,
} from "./helpers/salaHarness";

/** URBANO Pizarrazo on the Sala screen, on several phones at once. See helpers/salaHarness.ts for what is real here. */

afterEach(closePages);

// ---- helpers -------------------------------------------------------------

const NAMES = ["Ana", "Beto", "Carla", "Dani"];

function visible(page: Page, id: string) {
  for (let node: HTMLElement | null = page.$(id); node; node = node.parentElement) if (node.hidden) return false;
  return true;
}

const text = (page: Page, id: string) => page.$(id).textContent!;
const refresh = async (...pages: Page[]) => {
  for (const page of pages) await page.refresh();
};

async function table(names: string[] = NAMES) {
  const srv = server();
  const host = await hostWithRoom(srv, names[0], { url: "/sala.html?juego=pizarrazo" });
  const guests: Page[] = [];
  for (const name of names.slice(1)) guests.push(await guestJoins(srv, name));
  await host.refresh();
  return { srv, host, guests, pages: [host, ...guests] };
}

const stored = async (srv: Server) => (await srv.repo.getLatestPizarrazoMatch((await srv.repo.getRoomByCode(ROOM))!.id))!.match;

async function playing(names: string[] = NAMES) {
  const t = await table(names);
  t.host.click("pz-prepare");
  t.host.submit("pz-config");
  await until(() => visible(t.host, "pz-match"), "started");
  await refresh(...t.pages);
  return t;
}

/** The phone that has the pencil, read off the server so the random teams do not matter. */
async function drawerOf(srv: Server, pages: Page[]) {
  const match = await stored(srv);
  const name = match.players.find((p) => p.memberId === match.turn.drawerId)!.displayName;
  return { drawer: pages[NAMES.indexOf(name)], others: pages.filter((_, i) => i !== NAMES.indexOf(name)), name };
}

const wordNow = async (srv: Server) => findWord((await stored(srv)).turn.wordId!);

async function drawing() {
  const t = await playing();
  const who = await drawerOf(t.srv, t.pages);
  who.drawer.click("pz-begin");
  await until(() => visible(who.drawer, "pz-board"), "the board");
  await refresh(...t.pages);
  return { ...t, ...who };
}

/** A press of "got it" and the server's answer. */
async function guessedOne(srv: Server, page: Page) {
  const before = (await stored(srv)).turn.guessedIds.length;
  page.click("pz-got");
  await until(() => !(page.$("pz-cover") as HTMLElement).hidden, "the next word");
  expect((await stored(srv)).turn.guessedIds).toHaveLength(before + 1);
}

// ---- tests ---------------------------------------------------------------

describe("choosing the game", () => {
  it("the header follows the link, and the room offers the three games", async () => {
    const { host } = await table();
    expect(host.$("sala-mark").getAttribute("src")).toBe("/pizarrazo-mark.svg");
    expect(text(host, "sala-title")).toBe("URBANO Pizarrazo");
    expect(host.$("games").getAttribute("data-current")).toBe("PIZARRAZO");
    expect(["pz-idle", "pp-idle", "im-idle"].map((id) => visible(host, id))).toEqual([true, true, true]);
  });

  it("the teams are dealt evenly and a tap moves a name to the next one, or out", async () => {
    const { host } = await table();
    host.click("pz-prepare");
    const chips = (team: string) => [...host.doc.querySelectorAll(`.pz-team-block[data-team="${team}"] .pp-chip`)].map((c) => c.textContent!);
    expect([chips("0").length, chips("1").length]).toEqual([2, 2]);
    expect((host.$("pz-start") as HTMLButtonElement).disabled).toBe(false);

    const moved = chips("0")[0];
    const chip = () => [...host.doc.querySelectorAll<HTMLElement>("#pz-teams .pp-chip")].find((c) => c.textContent === moved)!;
    chip().click();
    expect(chips("1")).toContain(moved);
    expect(text(host, "pz-config-hint")).toBe("Cada equipo necesita al menos 2 personas.");
    expect((host.$("pz-start") as HTMLButtonElement).disabled).toBe(true);
    chip().click();
    expect(chips("-1")).toEqual([moved]);
    expect(text(host, "pz-config-hint")).toBe("Se necesitan al menos 4 personas.");
    chip().click();
    expect(chips("0")).toContain(moved);
  });

  it("while it is on, the other games step aside, and only whoever runs the room starts it", async () => {
    const { host, guests } = await playing();
    for (const page of [host, ...guests]) {
      expect(visible(page, "pz-match")).toBe(true);
      expect(visible(page, "pp-idle")).toBe(false);
      expect(visible(page, "im-idle")).toBe(false);
    }
    expect(visible(guests[0], "pz-cancel-match")).toBe(false);
    expect(visible(host, "pz-cancel-match")).toBe(true);
  });
});

describe("the board", () => {
  it("only the drawer's phone gets the board and the word, and the word is covered once seen", async () => {
    const { srv, drawer, others } = await drawing();
    const word = await wordNow(srv);
    expect(visible(drawer, "pz-cover")).toBe(true);
    expect(text(drawer, "pz-cover-word")).toBe(word.es);
    for (const page of others) {
      expect(visible(page, "pz-board")).toBe(false);
      expect(page.doc.body.textContent).not.toContain(word.es);
      expect(visible(page, "pz-timer")).toBe(true);
    }
    drawer.click("pz-cover-ok");
    expect(visible(drawer, "pz-cover")).toBe(false);
    expect(text(drawer, "pz-cover-word")).toBe("");

    const hold = (type: string) => drawer.$("pz-peek").dispatchEvent(new drawer.win.Event(type, { bubbles: true }));
    hold("pointerdown");
    expect(text(drawer, "pz-peek-word")).toBe(word.es);
    hold("pointerup");
    expect(text(drawer, "pz-peek-word")).toBe("");
  });

  it("the drawing tools mark what is chosen, and drawing sends nothing", async () => {
    const { drawer } = await drawing();
    drawer.click("pz-cover-ok");
    const sent = drawer.calls.filter((c) => c.method === "POST").length;
    const canvas = drawer.$("pz-canvas");
    for (const type of ["pointerdown", "pointermove", "pointerup"]) {
      canvas.dispatchEvent(new drawer.win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    }
    drawer.click("pz-stroke-undo");
    drawer.click("pz-clear");
    drawer.click("pz-eraser");
    expect(drawer.$("pz-eraser").getAttribute("aria-pressed")).toBe("true");
    const sizes = [...drawer.doc.querySelectorAll<HTMLElement>(".pz-size")];
    sizes[2].click();
    expect(sizes.map((s) => s.getAttribute("aria-pressed"))).toEqual(["false", "false", "true", "false"]);
    expect(drawer.$("pz-eraser").getAttribute("aria-pressed")).toBe("false");
    expect(drawer.calls.filter((c) => c.method === "POST")).toHaveLength(sent);
  });

  it("each word they get brings the next, and a mistake can be taken back", async () => {
    const { srv, drawer, pages } = await drawing();
    drawer.click("pz-cover-ok");
    const first = await wordNow(srv);
    await guessedOne(srv, drawer);
    expect(text(drawer, "pz-cover-word")).toBe((await wordNow(srv)).es);
    expect(visible(drawer, "pz-cover-mistake")).toBe(true);

    drawer.click("pz-cover-mistake");
    await until(() => (drawer.$("pz-cover") as HTMLElement).hidden, "the drawing again");
    expect(await wordNow(srv)).toEqual(first);
    expect((await stored(srv)).turn.guessedIds).toEqual([]);

    await guessedOne(srv, drawer);
    await refresh(...pages);
    for (const page of pages) expect(text(page, "pz-guessed")).toBe(`Adivinadas en este turno: ${first.es}`);
  });

  it("leaving the board keeps the turn going and there is a way back", async () => {
    const { drawer } = await drawing();
    drawer.click("pz-board-close");
    expect(visible(drawer, "pz-board")).toBe(false);
    expect(visible(drawer, "pz-back")).toBe(true);
    drawer.click("pz-back");
    expect(visible(drawer, "pz-board")).toBe(true);
  });
});

/** A finger on the board: down, a short line and up. */
function stroke(page: Page) {
  const canvas = page.$("pz-canvas");
  for (const [type, at] of [["pointerdown", 1], ["pointermove", 2], ["pointerup", 2]] as const) {
    canvas.dispatchEvent(new page.win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: at, clientY: at }));
  }
}

const sentKinds = (srv: Server) => srv.live.sent.map((s) => s.message.k);
/** A stroke went out, in a bundle of new ink or inside the whole drawing somebody asked for. */
const inkSent = (srv: Server) => srv.live.sent.some((s) => ["ink", "all"].includes(s.message.k) && s.message.list.length > 0);

describe("watching the drawing live", () => {
  it("the others see the board fill as it is drawn, and empty on undo", async () => {
    const { srv, drawer, others, name } = await drawing();
    for (const page of others) {
      expect(visible(page, "pz-live")).toBe(true);
      expect(text(page, "pz-live-note")).toBe("Esperando el primer trazo…");
      expect(page.$("pz-live-canvas").getAttribute("aria-label")).toBe(`Dibujo de ${name}`);
    }
    expect(visible(drawer, "pz-live")).toBe(false);

    drawer.click("pz-cover-ok");
    stroke(drawer);
    await until(() => inkSent(srv), "the stroke going out");
    for (const page of others) expect(visible(page, "pz-live-note")).toBe(false);

    drawer.click("pz-stroke-undo");
    for (const page of others) expect(text(page, "pz-live-note")).toBe("Esperando el primer trazo…");
  });

  it("the word never travels on the line", async () => {
    const { srv, drawer } = await drawing();
    const first = await wordNow(srv);
    drawer.click("pz-cover-ok");
    stroke(drawer);
    await until(() => inkSent(srv), "the stroke going out");
    await guessedOne(srv, drawer);
    const second = await wordNow(srv);
    const wire = JSON.stringify(srv.live.sent);
    for (const secret of [first.es, first.en, second.es, second.en]) expect(wire).not.toContain(secret);
    expect(wire).not.toMatch(/"W\d+"/);
  });

  it("a phone that missed something asks for the whole drawing and gets it", async () => {
    const { srv, drawer, others } = await drawing();
    drawer.click("pz-cover-ok");
    stroke(drawer);
    await until(() => inkSent(srv), "the stroke going out");
    const count = (kind: string) => sentKinds(srv).filter((k) => k === kind).length;
    const asked = count("hi");

    // A stroke arrives whose earlier ones never did.
    const topic = srv.live.sent[0].topic;
    const stranger = srv.live.open(topic, { message: () => {}, status: () => {} });
    await until(() => srv.live.topics.get(topic)!.size >= 5, "on the line");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    stranger.send({ k: "ink", t: 1, b: [1, 1], list: [{ s: 7, c: "#000", w: 3, f: 0, p: [0, 0] }] });
    expect(count("hi")).toBeGreaterThan(asked);
    const answered = count("all");
    await until(() => count("all") > answered, "the whole drawing");
    const all = srv.live.sent.filter((s) => s.message.k === "all").pop()!.message;
    expect(all.list).toHaveLength(1);
    for (const page of others) expect(visible(page, "pz-live-note")).toBe(false);
  });

  it("when the time runs out the drawing stays on the others' phones", async () => {
    const { srv, drawer, others, pages } = await drawing();
    drawer.click("pz-cover-ok");
    stroke(drawer);
    await until(() => inkSent(srv), "the stroke going out");
    srv.clock.offset += 61_000;
    await refresh(...pages);
    for (const page of others) expect(visible(page, "pz-live")).toBe(true);
  });

  it("a turn that ends with nothing drawn leaves no blank sheet behind", async () => {
    const { srv, others, pages } = await drawing();
    srv.clock.offset += 61_000;
    await refresh(...pages);
    for (const page of others) expect(visible(page, "pz-live")).toBe(false);
  });

  it("the next turn starts on an empty view, and a finished match hangs up", async () => {
    const { srv, host, drawer, pages } = await drawing();
    drawer.click("pz-cover-ok");
    stroke(drawer);
    await until(() => inkSent(srv), "the stroke going out");
    host.click("pz-skip");
    host.click("dialog-confirm");
    await until(() => text(host, "pz-progress") === "Turno 2 de 6", "the next turn");
    await refresh(...pages);
    for (const page of pages) expect(visible(page, "pz-live")).toBe(false);

    host.click("pz-cancel-match");
    host.click("dialog-confirm");
    await until(() => visible(host, "pz-idle"), "cancelled");
    await refresh(...pages);
    expect([...srv.live.topics.values()].map((ends) => ends.size).filter((n) => n > 1)).toEqual([]);
  });
});

describe("the end of a turn and of the match", () => {
  it("when the time is up the board closes and the drawer checks the words", async () => {
    const { srv, drawer, pages } = await drawing();
    drawer.click("pz-cover-ok");
    await guessedOne(srv, drawer);
    const second = await wordNow(srv);
    srv.clock.offset += 61_000;
    await refresh(...pages);
    expect(visible(drawer, "pz-board")).toBe(false);
    expect(visible(drawer, "pz-timeup")).toBe(true);
    expect(text(drawer, "pz-late")).toBe(`Adivinaron «${second.es}» justo a tiempo`);
    drawer.click("pz-late");
    await until(() => !visible(drawer, "pz-late"), "counted");
    expect((await stored(srv)).turn.guessedIds).toHaveLength(2);
    drawer.click("pz-done");
    await until(() => text(drawer, "pz-progress") === "Turno 2 de 6", "the next turn");
    expect((await stored(srv)).scores.reduce((a, b) => a + b)).toBe(2);
  });

  it("whoever runs the room can skip a turn, and the last one gives a winner", async () => {
    const { srv, host, pages } = await table().then(async (t) => {
      t.host.click("pz-prepare");
      const turns = t.host.$("pz-turns") as HTMLSelectElement;
      turns.value = "1";
      turns.dispatchEvent(new t.host.win.Event("change"));
      t.host.submit("pz-config");
      await until(() => visible(t.host, "pz-match"), "started");
      return t;
    });
    const skip = async (progress: () => boolean) => {
      await until(() => visible(host, "pz-skip") && !(host.$("pz-skip") as HTMLButtonElement).disabled, "skippable");
      host.click("pz-skip");
      host.click("dialog-confirm");
      await until(progress, "skipped");
    };
    await skip(() => text(host, "pz-progress") === "Turno 2 de 2");
    await skip(() => visible(host, "pz-final"));
    await refresh(...pages);
    expect((await stored(srv)).status).toBe("FINISHED");
    for (const page of pages) expect(text(page, "pz-winner")).toBe("¡Empate entre Equipo 1 y Equipo 2!");
    expect(visible(host, "pz-again")).toBe(true);
    expect(visible(pages[1], "pz-final-wait")).toBe(true);
  });
});

describe("the page and its words", () => {
  it("every key the page or the script asks for exists in both languages", async () => {
    const { host } = await table();
    const { es, en } = (host.win as any).UrbanoPizarrazo.strings as Record<string, Record<string, string>>;
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
    const asked = [
      ...[...SALA_HTML.matchAll(/data-pz(?:-label)?="([^"]+)"/g)].map((m) => m[1]),
      ...[...PIZARRAZO_JS.matchAll(/\bt\("([^"]+)"/g)].map((m) => m[1]),
      ...["skip", "cancel"].flatMap((name) => ["title", "body", "ok"].map((part) => `confirm.${name}.${part}`)),
    ].filter((key) => !key.endsWith("."));
    expect(asked.filter((key) => es[key] === undefined)).toEqual([]);
  });
});
