import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { isAdjacent, replay } from "../lib/sumazo/board";
import type { Move } from "../lib/sumazo/types";
import {
  closePages,
  guestJoins,
  hostWithRoom,
  open,
  ROOM,
  server,
  until,
  type Page,
  type Server,
} from "./helpers/salaHarness";

/** URBANO Sumazo on the Sala screen, on several phones at once. See helpers/salaHarness.ts for what is real here. */

afterEach(closePages);

// ---- helpers -------------------------------------------------------------

const NAMES = ["Ana", "Beto", "Carla"];

function visible(page: Page, id: string) {
  for (let node: HTMLElement | null = page.$(id); node; node = node.parentElement) if (node.hidden) return false;
  return true;
}

const text = (page: Page, id: string) => page.$(id).textContent!;
const squares = (page: Page) => [...page.doc.querySelectorAll<HTMLButtonElement>("#sz-board .sz-cell")];
const shown = (page: Page) => squares(page).map((c) => c.textContent);
const tap = (page: Page, index: number) => squares(page)[index].click();
const refresh = async (...pages: Page[]) => {
  for (const page of pages) await page.refresh();
};

async function table(names: string[] = NAMES) {
  const srv = server();
  const host = await hostWithRoom(srv, names[0], { url: "/sala.html?juego=sumazo" });
  const guests: Page[] = [];
  for (const name of names.slice(1)) guests.push(await guestJoins(srv, name));
  await host.refresh();
  return { srv, host, guests, pages: [host, ...guests] };
}

/** A match dealt and on every phone, still counting down. */
async function dealt(names: string[] = NAMES) {
  const t = await table(names);
  t.host.click("sz-prepare");
  t.host.submit("sz-config");
  await until(() => visible(t.host, "sz-play"), "dealt");
  await refresh(...t.pages);
  return t;
}

/** A match in play: the countdown is behind. */
async function playing(names: string[] = NAMES) {
  const t = await dealt(names);
  t.srv.clock.offset += 4500;
  await refresh(...t.pages);
  return t;
}

const stored = async (srv: Server) => (await srv.repo.getLatestSumazoMatch((await srv.repo.getRoomByCode(ROOM))!.id))!.match;
const idOf = async (srv: Server, name: string) => (await stored(srv)).players.find((p) => p.displayName === name)!.memberId;
const playedBy = async (srv: Server, name: string) => (await stored(srv)).round!.played[await idOf(srv, name)];

/** Some move that the numbers on this screen allow, the `pick`-th from the start (or the end) of the list. */
function move(page: Page, pick = 0): Move | null {
  const values = shown(page).map(Number);
  const all: Move[] = [];
  for (let a = 0; a < 25; a++) for (let b = 0; b < 25; b++) if (isAdjacent(a, b) && values[a] === values[b]) all.push([a, b]);
  return all.length ? all[pick % all.length] : null;
}

/** Plays `count` moves by touching the screen, choosing differently each time. */
function playOn(page: Page, count: number): Move[] {
  const made: Move[] = [];
  for (let i = 0; i < count; i++) {
    const next = move(page, i * 7 + 3);
    if (!next) break;
    tap(page, next[0]);
    tap(page, next[1]);
    made.push(next);
  }
  return made;
}

async function arrived(srv: Server, name: string, count: number) {
  const deadline = Date.now() + 3000;
  while ((await playedBy(srv, name))?.moves.length !== count) {
    if (Date.now() > deadline) throw new Error(`the server never got ${count} moves from ${name}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ---- tests -------------------------------------------------------------

describe("Sumazo in the Sala", () => {
  it("is offered by the room, with its own header", async () => {
    const t = await table();
    expect([t.host.$("sala-mark").getAttribute("src"), text(t.host, "sala-title"), t.host.doc.title]).toEqual([
      "/sumazo-mark.svg",
      "URBANO Sumazo",
      "Sumazo — URBANO Gaming",
    ]);
    expect(visible(t.host, "sz-idle")).toBe(true);
    expect(visible(t.host, "sz-prepare")).toBe(true);
    expect(visible(t.guests[0], "sz-prepare")).toBe(false);
    t.host.click("sz-prepare");
    expect(text(t.host, "sz-config-hint")).toContain("3 personas");
    expect(visible(t.host, "pj-idle")).toBe(true); // hidden by the stylesheet, which this page does not load
  });

  it("covers the board while it counts down, the same for everybody, and then shows it", async () => {
    const t = await dealt();
    for (const page of t.pages) {
      expect(visible(page, "sz-play")).toBe(true);
      expect(text(page, "sz-progress")).toBe("Ronda 1 de 3");
      expect(text(page, "sz-count")).toBe("4");
      expect(text(page, "sz-time")).toBe("2:00");
      expect(shown(page).every((v) => v === "")).toBe(true);
      expect(squares(page).every((c) => c.disabled)).toBe(true);
    }
    tap(t.host, 0);
    expect(squares(t.host)[0].classList.contains("sz-cell--on")).toBe(false);

    t.srv.clock.offset += 4500;
    await refresh(...t.pages);
    const board = (await stored(t.srv)).round!.cells.map(String);
    for (const page of t.pages) {
      expect(shown(page)).toEqual(board);
      expect(visible(page, "sz-count")).toBe(false);
      expect(text(page, "sz-moves")).toBe("0/30");
      expect(squares(page)).toHaveLength(25);
      // `tile` keeps the site shell from shrinking the squares (siteShell.css).
      expect(squares(page).every((c) => c.classList.contains("tile") && !c.disabled)).toBe(true);
    }
    expect(readFileSync("public/siteShell.css", "utf8")).toContain(":not(.tile)");
  });

  it("lights the neighbours that can take the chosen number, and lets the choice be changed", async () => {
    const t = await playing();
    const [from, to] = move(t.host)!;
    tap(t.host, from);
    expect(squares(t.host)[from].getAttribute("aria-pressed")).toBe("true");
    expect(squares(t.host)[to].classList.contains("sz-cell--near")).toBe(true);
    const values = shown(t.host);
    squares(t.host).forEach((c, i) => {
      expect(c.classList.contains("sz-cell--near")).toBe(isAdjacent(from, i) && values[i] === values[from]);
    });
    tap(t.host, from);
    expect(squares(t.host).some((c) => c.classList.contains("sz-cell--on") || c.classList.contains("sz-cell--near"))).toBe(false);
    // A square that cannot take it becomes the new choice.
    tap(t.host, from);
    const elsewhere = values.findIndex((v, i) => i !== from && !(isAdjacent(from, i) && v === values[from]));
    tap(t.host, elsewhere);
    expect(squares(t.host)[elsewhere].getAttribute("aria-pressed")).toBe("true");
    expect(squares(t.host)[from].getAttribute("aria-pressed")).toBe("false");
    expect(t.host.posts("/sumazo/play")).toHaveLength(0);
  });

  it("moves at once and shows exactly the board and the points the server works out, move after move", async () => {
    const t = await playing();
    const page = t.guests[0];
    const round = (await stored(t.srv)).round!;
    const made: Move[] = [];
    for (let i = 0; i < 30; i++) {
      const next = move(page, i * 11 + 5);
      if (!next) break;
      tap(page, next[0]);
      tap(page, next[1]);
      made.push(next);
      const expected = replay(round, made);
      expect(shown(page)).toEqual(expected.cells.map(String));
      expect(text(page, "sz-score")).toBe(String(expected.score));
      expect(text(page, "sz-moves")).toBe(`${made.length}/30`);
    }
    expect(made.length).toBeGreaterThan(10);
    await arrived(t.srv, "Beto", made.length);
    expect((await playedBy(t.srv, "Beto")).score).toBe(replay(round, made).score);
    await until(() => squares(page).every((c) => c.disabled), "no moves left");
    expect(text(page, "sz-say")).toMatch(/Usaste todas tus jugadas|Te quedaste sin parejas/);
    // The other phones hear that this one finished, and nothing of what it made.
    await t.host.refresh();
    expect(text(t.host, "sz-seats")).toContain("terminó");
    expect(text(t.host, "sz-score")).toBe("0");
  });

  it("keeps playing without connection and sends it all when it comes back", async () => {
    const t = await playing();
    const page = t.guests[0];
    page.network.online = false;
    const made = playOn(page, 3);
    expect(text(page, "sz-moves")).toBe("3/30");
    await until(() => !page.$("sz-error-play").hidden, "the warning");
    expect(text(page, "sz-error-play")).toBe("Sin conexión. Reintentando…");
    expect(await playedBy(t.srv, "Beto")).toBeUndefined();
    page.network.online = true;
    await page.refresh();
    await arrived(t.srv, "Beto", 3);
    expect((await playedBy(t.srv, "Beto")).moves).toEqual(made);
    await until(() => page.$("sz-error-play").hidden, "the warning gone");
  });

  it("sends the moves made while one was still travelling", async () => {
    const t = await playing();
    const page = t.guests[0];
    let release!: () => void;
    page.network.holdPost = new Promise<void>((r) => (release = r));
    const made = playOn(page, 4);
    expect(page.posts("/sumazo/play")).toHaveLength(1);
    release();
    await arrived(t.srv, "Beto", 4);
    expect((await playedBy(t.srv, "Beto")).moves).toEqual(made);
    expect(page.posts("/sumazo/play")).toHaveLength(2);
  });

  it("gives a reloaded phone its own board back", async () => {
    const t = await playing();
    const page = t.guests[0];
    playOn(page, 5);
    await arrived(t.srv, "Beto", 5);
    const before = shown(page);
    const score = text(page, "sz-score");
    const again = open(t.srv, { url: `/sala.html?sala=${ROOM}`, phone: page.phone });
    await until(() => again.view() === "room" && visible(again, "sz-play") && shown(again)[0] !== "", "the board again");
    expect(shown(again)).toEqual(before);
    expect(text(again, "sz-score")).toBe(score);
    expect(text(again, "sz-moves")).toBe("5/30");
  });

  it("stops at the time, shows the table and lets only the runner move on, up to the winner", async () => {
    const t = await playing();
    const [host, beto] = t.pages;
    for (let round = 1; round <= 3; round++) {
      expect(text(beto, "sz-progress")).toBe(`Ronda ${round} de 3`);
      playOn(beto, 4);
      await arrived(t.srv, "Beto", 4);

      const match = await stored(t.srv);
      t.srv.clock.offset += match.round!.endsAt - t.srv.clock.now() + 500; // half a second past the time
      await until(() => text(beto, "sz-say") === "¡Tiempo!", "time up");
      expect(squares(beto).every((c) => c.disabled)).toBe(true);
      expect(text(beto, "sz-time")).toBe("0:00");

      t.srv.clock.offset += 3000; // past the grace
      await refresh(...t.pages);
      expect(visible(beto, "sz-result")).toBe(true);
      expect(visible(beto, "sz-play")).toBe(false);
      expect(text(beto, "sz-result-title")).toBe(`Así van tras la ronda ${round}`);
      const first = beto.doc.querySelector("#sz-result-list li")!;
      expect(first.querySelector(".sz-rank")!.textContent).toBe("1.");
      expect(first.querySelector(".sala-member-name")!.textContent).toBe("Beto");
      expect(Number(first.querySelector(".sz-add")!.textContent)).toBeGreaterThan(0);
      expect(visible(beto, "sz-next")).toBe(false);
      expect(visible(beto, "sz-result-wait")).toBe(true);
      expect(text(beto, "sz-result-wait")).toBe(round === 3 ? "Esperando el resultado final." : "Esperando la siguiente ronda.");
      expect(text(host, "sz-next")).toBe(round === 3 ? "Ver quién ganó" : "Siguiente ronda");
      expect(visible(host, "sz-end")).toBe(round < 3);

      host.click("sz-next");
      await until(() => !visible(host, "sz-result"), "moved on");
      await refresh(...t.pages);
      if (round < 3) {
        t.srv.clock.offset += 4500;
        await refresh(...t.pages);
      }
    }
    for (const page of t.pages) {
      expect(visible(page, "sz-final")).toBe(true);
      expect(text(page, "sz-winner")).toBe("¡Gana Beto!");
      expect(text(page, "sz-reason")).toBe("Se jugaron las 3 rondas.");
      expect(page.doc.querySelectorAll("#sz-final-list li")).toHaveLength(3);
    }
    expect(visible(host, "sz-again")).toBe(true);
    expect(visible(beto, "sz-final-wait")).toBe(true);
    host.click("sz-again");
    expect(visible(host, "sz-config")).toBe(true);
    expect(host.errors).toEqual([]);
    expect(beto.errors).toEqual([]);
  });

  it("can be ended after a table, or cancelled, asking first", async () => {
    const t = await playing();
    t.srv.clock.offset += 124_000;
    await refresh(...t.pages);
    t.host.click("sz-end");
    expect(text(t.host, "dialog-title")).toBe("¿Terminar aquí?");
    expect(text(t.host, "dialog-body")).toContain("2");
    t.host.click("dialog-confirm");
    await until(() => visible(t.host, "sz-final"), "ended");
    expect(text(t.host, "sz-winner")).toBe("¡Empate!");
    expect(text(t.host, "sz-reason")).toBe("La partida terminó antes de las 3 rondas.");

    t.host.click("sz-again");
    t.host.submit("sz-config");
    await until(() => visible(t.host, "sz-play"), "another");
    t.host.click("sz-cancel-match");
    t.host.click("dialog-confirm");
    await until(() => visible(t.host, "sz-idle"), "cancelled");
    await refresh(...t.pages);
    expect(visible(t.guests[0], "sz-match")).toBe(false);
  });

  it("shows somebody who is watching the time, and no board", async () => {
    const t = await table();
    t.host.click("sz-prepare");
    (t.host.doc.querySelector("#sz-players input") as HTMLInputElement).click(); // leaves the runner out
    t.host.submit("sz-config");
    await until(() => visible(t.host, "sz-play"), "dealt");
    expect(visible(t.host, "sz-boardwrap")).toBe(false);
    expect(visible(t.host, "sz-score-box")).toBe(false);
    expect(text(t.host, "sz-say")).toBe("No estás en esta partida. La tabla sale al terminar la ronda.");
    expect(t.host.posts("/sumazo/play")).toHaveLength(0);
  });
});
