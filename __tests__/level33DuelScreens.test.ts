import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { createGame, roll } from "../lib/level33/game";
import { actInRoom, createRoom, joinRoom, readRoom } from "../lib/level33/rehearsal/room";
import type { RoomStore } from "../lib/level33/rehearsal/room";
import type { Game } from "../lib/level33/types";

/**
 * The duel screens (founder, 2026-12-14): the real page over a real room; only
 * the network is stood in for.
 */

const html = readFileSync(join(__dirname, "..", "public", "level33.html"), "utf8");
const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
const open: JSDOM[] = [];
afterEach(() => { open.splice(0).forEach((dom) => dom.window.close()); });
async function settle() { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); }

/** A room of three whose first player has just landed on a duel. */
function duelRoom(adultMode = true) {
  const store: RoomStore = new Map();
  const made = createRoom(store, "Hix", Date.now());
  const tokens = [made.token, joinRoom(store, made.code, "Ana").token, joinRoom(store, made.code, "Beto").token];
  const ids = tokens.map((token) => readRoom(store, made.code, token, Date.now()).you.id);
  const game = createGame({ playerIds: ids, rounds: 5, roundChallenges: false, duelMenu: true, stealDuels: false, adultMode }, Date.now(), { rng: () => 0.9999 });
  game.players[0].position = 4;
  store.get(made.code)!.game = roll(game, ids[0], game.turn!.seq, Date.now(), { rng: () => 0.01 });
  return { store, code: made.code, tokens, ids };
}

async function phone(room: ReturnType<typeof duelRoom>, who: number) {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, ""), { url: "https://gaming.urbanohn.com/level33.html", runScripts: "outside-only" });
  open.push(dom);
  const window = dom.window as any;
  window.localStorage.setItem("level33-sala", JSON.stringify({ code: room.code, token: room.tokens[who] }));
  window.requestAnimationFrame = () => 0;
  window.fetch = async (_url: string, init: { method: string; body?: string }) => {
    if (init.method === "POST") actInRoom(room.store, room.code, room.tokens[who], JSON.parse(init.body!), Date.now());
    const data = JSON.parse(JSON.stringify(readRoom(room.store, room.code, room.tokens[who], Date.now())));
    return { ok: true, status: 200, json: async () => data };
  };
  window.eval(script);
  await settle();
  const doc = window.document as Document;
  const modal = () => doc.getElementById("modal")!;
  const press = async (label: string) => {
    const found = Array.from(modal().querySelectorAll("button")).find((b) => b.textContent!.includes(label));
    if (!found) throw new Error("no button " + label + " in: " + modal().textContent);
    found.click();
    await settle();
  };
  // the explanations that come before the duel are read first
  for (let i = 0; i < 6 && !/Elige el duelo|contra/.test(modal().textContent ?? ""); i += 1) modal().querySelector<HTMLButtonElement>("button")?.click(), await settle();
  return { doc, press, text: () => modal().textContent ?? "" };
}

const game = (room: ReturnType<typeof duelRoom>): Game => room.store.get(room.code)!.game!;

describe("the duel screens", () => {
  it("lets the player in turn pick from the menu, with the drink only in rooms with alcohol", async () => {
    const host = await phone(duelRoom(), 0);
    for (const label of ["Cultura general", "Honduras", "Fútbol", "Cine y música", "Matemáticas", "Para el reloj", "Trago más rápido"]) {
      expect(host.text(), label).toContain(label);
    }
    const dry = await phone(duelRoom(false), 0);
    expect(dry.text()).not.toContain("Trago más rápido");
  });

  it("runs the stopwatch duel on screen", async () => {
    const room = duelRoom();
    const host = await phone(room, 0);
    await host.press("Para el reloj");
    expect(host.text()).toContain("Se esconde en el 7");
    await host.press("EMPEZAR");
    await host.press("PARAR");
    expect((game(room).turn!.event as { clock: { tapped: string[] } }).clock.tapped).toEqual([room.ids[0]]);
  });

  it("asks whoever watched who finished the drink first", async () => {
    const room = duelRoom();
    const host = await phone(room, 0);
    await host.press("Trago más rápido");
    expect(host.text()).toContain("La mesa decide");
    const rival = (game(room).turn!.event as { opponentId: string }).opponentId;
    const judge = await phone(room, room.ids.findIndex((id) => id !== room.ids[0] && id !== rival));
    expect(judge.text()).toContain("¿Quién ganó?");
    const name = readRoom(room.store, room.code, room.tokens[0], Date.now()).members.find((m) => m.id === rival)!.name;
    await judge.press(name);
    expect(game(room).lastEvent).toMatchObject({ kind: "DUEL", topic: "CHUG", outcome: "LOST" });
    expect(judge.text()).toContain("🥃");
  });

  it("asks a sum when maths is picked", async () => {
    const room = duelRoom();
    const host = await phone(room, 0);
    await host.press("Matemáticas");
    await host.press("¡Listo!");
    expect((game(room).turn!.event as { topic: string }).topic).toBe("MATH");
    expect(host.text()).toContain("Matemáticas");
  });
});
