import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

import { openChallenge } from "../lib/level33/challenges";
import { STANDARD_CONTENT } from "../lib/level33/content";
import { createGame, startChallenge } from "../lib/level33/game";
import { actInRoom, createRoom, joinRoom, readRoom } from "../lib/level33/rehearsal/room";
import type { RoomStore } from "../lib/level33/rehearsal/room";
import type { Content, Game } from "../lib/level33/types";

/**
 * The games where everybody makes something show no countdown, and the host goes on without whoever has not handed in or voted
 * (founder, 2026-12-19): the real page over a real room.
 */

const html = readFileSync(join(__dirname, "..", "public", "level33.html"), "utf8");
const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
const open: JSDOM[] = [];
afterEach(() => { open.splice(0).forEach((dom) => dom.window.close()); });
async function settle() { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); }
const words: Content = { ...STANDARD_CONTENT, challenges: STANDARD_CONTENT.challenges.filter((c) => c.id === "P-01") };

function writingRoom() {
  const store: RoomStore = new Map();
  const made = createRoom(store, "Hix", Date.now());
  const tokens = [made.token, joinRoom(store, made.code, "Ana").token, joinRoom(store, made.code, "Beto").token];
  const ids = tokens.map((token) => readRoom(store, made.code, token, Date.now()).you.id);
  const now = Date.now();
  const g = createGame({ playerIds: ids, rounds: 5, roundChallenges: true }, now, { rng: () => 0.9999 }) as Game;
  g.turn = null;
  g.challenge = null;
  openChallenge(g, now, { content: words, rng: () => 0.3 } as never);
  store.get(made.code)!.game = startChallenge(g, 1, now, { content: words });
  return { store, code: made.code, tokens };
}

async function phone(room: ReturnType<typeof writingRoom>, who: number) {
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
  const modal = window.document.getElementById("modal") as HTMLElement;
  for (let i = 0; i < 3; i += 1) {
    const read = Array.from(modal.querySelectorAll("button")).find((b) => b.textContent === "Entendido");
    if (read) read.click();
    await settle();
  }
  return { modal, text: () => modal.textContent ?? "", buttons: () => Array.from(modal.querySelectorAll("button")).map((b) => b.textContent ?? "") };
}

describe("a game where everybody makes something", () => {
  it("shows no countdown", async () => {
    const guest = await phone(writingRoom(), 1);
    expect(guest.modal.querySelector("textarea")).toBeTruthy();
    expect(guest.modal.querySelector("[data-deadline]")).toBeNull();
  });

  it("offers the host, and only the host, to go on without those who have not handed in", async () => {
    const room = writingRoom();
    const host = await phone(room, 0);
    const late = host.buttons().find((label) => label.startsWith("Seguir sin"));
    expect(late, host.text() + " | " + host.buttons().join(",")).toBeTruthy();
    expect((await phone(room, 1)).buttons().some((label) => label.startsWith("Seguir sin"))).toBe(false);
  });

  it("goes on with the two who handed in when the host presses it", async () => {
    const room = writingRoom();
    const [host, ana] = [room.tokens[0], room.tokens[1]];
    actInRoom(room.store, room.code, host, { type: "entry", round: 1, text: "uno" }, Date.now());
    actInRoom(room.store, room.code, ana, { type: "entry", round: 1, text: "dos" }, Date.now());
    const page = await phone(room, 0);
    const press = page.buttons().findIndex((label) => label.startsWith("Seguir sin"));
    expect(press).toBeGreaterThanOrEqual(0);
    Array.from(page.modal.querySelectorAll("button"))[press].click();
    await settle();
    expect(room.store.get(room.code)!.game!.challenge).toMatchObject({ step: "VOTE" });
    expect(() => actInRoom(room.store, room.code, ana, { type: "closeStep", round: 1 }, Date.now())).toThrow();
  });
});
