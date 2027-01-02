import { STANDARD_CONTENT } from "../lib/level33/content";
import { questionText } from "../lib/level33/rehearsal/texts";
import { afterEach, describe, expect, it } from "vitest";

import { handleAct, handleCreate, handleJoin, handleRead } from "../lib/level33/rehearsal/http";
import { bearer, testPlayers } from "./helpers/players";
import { AVATARS, actInRoom, cleanName, cleanPhoto, readPhoto, createRoom, joinRoom, readRoom, RoomError } from "../lib/level33/rehearsal/room";
import type { RoomStore } from "../lib/level33/rehearsal/room";

/**
 * The room of the Level 33 local rehearsal: in memory, off unless
 * LEVEL33_REHEARSAL=1, and already strict about who is who.
 */

const T0 = 1_800_000_000_000;

function expectRoomError(fn: () => unknown, code: string): void {
  let thrown: unknown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(RoomError);
  expect((thrown as RoomError).code).toBe(code);
}

function roomOfThree(): { store: RoomStore; code: string; host: string; ana: string; beto: string } {
  const store: RoomStore = new Map();
  const made = createRoom(store, "Hilton", T0);
  const ana = joinRoom(store, made.code, "Ana");
  const beto = joinRoom(store, made.code.toLowerCase(), "Beto");
  return { store, code: made.code, host: made.token, ana: ana.token, beto: beto.token };
}

describe("joining the rehearsal room", () => {
  it("gives each member a token and keeps only its hash", () => {
    const { store, code, host, ana } = roomOfThree();
    const stored = JSON.stringify([...store.values()]);
    expect(stored).not.toContain(host);
    expect(stored).not.toContain(ana);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    const view = readRoom(store, code, ana, T0);
    expect(view.members.map((m) => m.name)).toEqual(["Hilton", "Ana", "Beto"]);
    expect(view.you).toMatchObject({ name: "Ana", isHost: false });
    expect(readRoom(store, code, host, T0).you.isHost).toBe(true);
    expect(JSON.stringify(view)).not.toContain("tokenHash");
  });

  it("refuses a wrong or missing token, and a room that does not exist", () => {
    const { store, code } = roomOfThree();
    expectRoomError(() => readRoom(store, code, "not-a-token", T0), "UNAUTHORIZED");
    expectRoomError(() => readRoom(store, code, null, T0), "UNAUTHORIZED");
    expectRoomError(() => readRoom(store, "ZZZZZZ", "x", T0), "NOT_FOUND");
  });

  it("cleans names and refuses an empty one or one already taken", () => {
    expect(cleanName("  Ana \n María\u0000 ")).toBe("Ana María");
    expect(Array.from(cleanName("x".repeat(90)))).toHaveLength(40);
    const { store, code } = roomOfThree();
    expectRoomError(() => joinRoom(store, code, "   "), "BAD_INPUT");
    expectRoomError(() => joinRoom(store, code, "ana"), "NAME_TAKEN");
    expectRoomError(() => joinRoom(store, code, 7), "BAD_INPUT");
  });

  it("takes at most twelve players, and nobody after the game has started", () => {
    const { store, code, host } = roomOfThree();
    for (let i = 4; i <= 12; i += 1) joinRoom(store, code, `Jugador ${i}`);
    expectRoomError(() => joinRoom(store, code, "Trece"), "ROOM_FULL");
    actInRoom(store, code, host, { type: "start" }, T0);
    expectRoomError(() => joinRoom(store, code, "Tarde"), "ALREADY_STARTED");
  });
});

describe("the host's settings", () => {
  it("can be changed only by the host, only before the game, and only to real values", () => {
    const { store, code, host, ana } = roomOfThree();
    actInRoom(store, code, host, { type: "configure", rounds: 5, spice: 3, adultMode: true, finalAwards: false, stealDuels: true }, T0);
    expect(readRoom(store, code, ana, T0).settings).toEqual({ rounds: 5, spice: 3, adultMode: true, finalAwards: false, stealDuels: true });
    expectRoomError(() => actInRoom(store, code, ana, { type: "configure", rounds: 15 }, T0), "FORBIDDEN");
    for (const bad of [{ rounds: 7 }, { spice: 9 }, { adultMode: "yes" }]) {
      expectRoomError(() => actInRoom(store, code, host, { type: "configure", ...bad }, T0), "BAD_INPUT");
    }
    expectRoomError(() => actInRoom(store, code, ana, { type: "start" }, T0), "FORBIDDEN");
    actInRoom(store, code, host, { type: "start" }, T0);
    const game = readRoom(store, code, ana, T0).game!;
    expect(game).toMatchObject({ rounds: 5, adultMode: true, options: { spice: 3, finalAwards: false, stealDuels: true } });
    expectRoomError(() => actInRoom(store, code, host, { type: "configure", rounds: 10 }, T0), "ALREADY_STARTED");
  });

  it("needs two players to start", () => {
    const store: RoomStore = new Map();
    const made = createRoom(store, "Sola", T0);
    expectRoomError(() => actInRoom(store, made.code, made.token, { type: "start" }, T0), "BAD_INPUT");
  });
});

describe("playing through the room", () => {
  it("acts for whoever holds the token and for nobody else", () => {
    const { store, code, host, ana, beto } = roomOfThree();
    actInRoom(store, code, host, { type: "start" }, T0);
    const view = readRoom(store, code, host, T0);
    const inTurn = view.game!.turn!.playerId;
    const tokens: Record<string, string> = {};
    for (const token of [host, ana, beto]) tokens[readRoom(store, code, token, T0).you.id] = token;
    const other = Object.keys(tokens).find((id) => id !== inTurn) as string;
    // somebody who is not in turn cannot roll, whatever they send
    let error: unknown = null;
    try {
      actInRoom(store, code, tokens[other], { type: "roll", turnSeq: 1, playerId: inTurn }, T0 + 1000);
    } catch (e) {
      error = e;
    }
    expect((error as { code?: string }).code).toBe("NOT_YOUR_TURN");
    actInRoom(store, code, tokens[inTurn], { type: "roll", turnSeq: 1 }, T0 + 1000);
    const after = readRoom(store, code, host, T0 + 1500).game!;
    expect(after.players.find((p) => p.id === inTurn)!.stats.rolls).toBe(1);
  });

  it("keeps host-only actions for the host", () => {
    const { store, code, host, ana } = roomOfThree();
    actInRoom(store, code, host, { type: "start" }, T0);
    for (const type of ["replaceCard", "hideEntry", "replaceDecree", "adultOff"]) {
      expectRoomError(() => actInRoom(store, code, ana, { type, turnSeq: 1, round: 1, replaced: 0, entryId: 1 }, T0), "FORBIDDEN");
    }
    expectRoomError(() => actInRoom(store, code, ana, { type: "teleport" }, T0), "BAD_INPUT");
  });

  it("waits for a slow player, lets only the host move on, and never sends the Game itself", () => {
    const { store, code, host, ana } = roomOfThree();
    actInRoom(store, code, host, { type: "start" }, T0);
    const late = readRoom(store, code, ana, T0 + 3_600_000); // an hour later the turn is still there
    expect(late.game!.turnSeq).toBe(1);
    expect(late.game!.turn!.deadline).toBeNull();
    const out = JSON.stringify(late);
    for (const word of ["secret", "private", "tokenHash"]) expect(out).not.toContain(`"${word}"`);
    expectRoomError(() => actInRoom(store, code, ana, { type: "skip", turnSeq: 1 }, T0), "FORBIDDEN");
    actInRoom(store, code, host, { type: "skip", turnSeq: 1 }, T0 + 3_600_000);
    const moved = readRoom(store, code, ana, T0 + 3_600_000).game!;
    expect(moved.players.some((p) => p.stats.rolls === 1)).toBe(true);
    expect(moved.lastMove).toMatchObject({ turnSeq: 1 });
  });

  it("gives each member an avatar of their own", () => {
    const { store, code, host, ana } = roomOfThree();
    const avatars = readRoom(store, code, host, T0).members.map((m) => m.avatar);
    expect(new Set(avatars).size).toBe(3);
    expectRoomError(() => actInRoom(store, code, ana, { type: "avatar", avatar: avatars[0] }, T0), "NAME_TAKEN");
    expectRoomError(() => actInRoom(store, code, ana, { type: "avatar", avatar: "<img>" }, T0), "BAD_INPUT");
    actInRoom(store, code, ana, { type: "avatar", avatar: AVATARS[11] }, T0);
    expect(readRoom(store, code, host, T0).members[1].avatar).toBe(AVATARS[11]);
  });

  it("keeps a member's drinking preference to that member", () => {
    const { store, code, host, ana } = roomOfThree();
    actInRoom(store, code, ana, { type: "noAlcohol", value: true }, T0);
    actInRoom(store, code, host, { type: "start" }, T0);
    expect(readRoom(store, code, ana, T0).you.noAlcohol).toBe(true);
    expect(readRoom(store, code, ana, T0).game!.you).toMatchObject({ noAlcohol: true });
    const forHost = readRoom(store, code, host, T0);
    expect(forHost.you.noAlcohol).toBe(false);
    expect(JSON.stringify({ ...forHost, you: null, game: { ...forHost.game, you: null } })).not.toContain('"noAlcohol":true');
  });
});

describe("the rehearsal's HTTP routes", () => {
  const previous = process.env.LEVEL33_REHEARSAL;
  afterEach(() => {
    if (previous === undefined) delete process.env.LEVEL33_REHEARSAL;
    else process.env.LEVEL33_REHEARSAL = previous;
  });
  // `player` is the signed-in account that sends the request: creating and joining take one
  const post = (body: unknown, token?: string, player?: string) =>
    new Request("http://localhost/api/level33/rooms", { method: "POST", body: JSON.stringify(body), headers: { "x-level33-owner": "owner-of-the-test-phone", ...(token ? { "x-level33-token": token } : {}), ...(player ? { authorization: bearer(player) } : {}) } });
  const create = (player: string, now?: number) => handleCreate(post({}, undefined, player), now, testPlayers);
  // At the room's own time: a room expires after 48 hours, and the real clock moves on.
  const join = (player: string, code: string) => handleJoin(post({}, undefined, player), code, T0, testPlayers);

  it("answer 404 to everything unless the rehearsal is switched on", async () => {
    delete process.env.LEVEL33_REHEARSAL;
    expect((await create("Hilton")).status).toBe(404);
    expect((await join("Ana", "ABCDEF")).status).toBe(404);
    expect((await handleRead(new Request("http://localhost/x"), "ABCDEF")).status).toBe(404);
    expect((await handleAct(post({ type: "start" }), "ABCDEF")).status).toBe(404);
    process.env.LEVEL33_REHEARSAL = "true"; // only the exact value switches it on
    expect((await create("Hilton")).status).toBe(404);
  });

  it("create, join, read and act when it is on, with honest status codes", async () => {
    process.env.LEVEL33_REHEARSAL = "1";
    const created = await create("Hilton", T0);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const { code, token } = (await created.json()) as { code: string; token: string };
    const joined = await join("Ana", code);
    expect(joined.status).toBe(201);
    expect((await join("Ana", code)).status).toBe(409);
    expect((await handleRead(new Request("http://localhost/x"), code, T0)).status).toBe(401);
    expect((await handleRead(new Request("http://localhost/x", { headers: { "x-level33-token": token } }), "NOPE22", T0)).status).toBe(404);
    const ana = ((await joined.json()) as { token: string }).token;
    expect((await handleAct(post({ type: "start" }, ana), code, T0)).status).toBe(403);
    const started = await handleAct(post({ type: "start" }, token), code, T0);
    expect(started.status).toBe(200);
    expect(((await started.json()) as { started: boolean }).started).toBe(true);
    expect((await handleAct(post("not an object", token), code, T0)).status).toBe(400);
  });
});

describe("the story pack's questions", () => {
  it("has words and four different options for every question the engine can ask", () => {
    const seen = new Set<string>();
    for (const id of STANDARD_CONTENT.questions) {
      const shown = questionText(id, [0, 1, 2, 3]);
      expect(shown.text.length, id).toBeGreaterThan(5);
      expect(new Set(shown.options).size, id).toBe(4);
      seen.add(shown.text);
    }
    expect(seen.size).toBe(STANDARD_CONTENT.questions.length);
  });

  it("shows the options in the order of the asking", () => {
    expect(questionText("Q-01", [3, 0, 2, 1]).options).toEqual(["La Tierra", "Júpiter", "Neptuno", "Saturno"]);
  });

  it("never tells a phone how the options were shuffled", () => {
    const { store, code, host } = roomOfThree();
    actInRoom(store, code, host, { type: "start" }, T0);
    for (let i = 0; i < 60; i += 1) {
      const view = readRoom(store, code, host, T0 + i * 20_000);
      expect(JSON.stringify(view)).not.toContain('"order":[0');
      expect(JSON.stringify(view.game!.turn)).not.toContain('"order"');
      expect(JSON.stringify(view.game!.challenge)).not.toContain('"order"');
    }
  });
});

describe("the rehearsal page", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "level33.html"), "utf8") as string;

  it("never builds HTML from text: names, jokes and cards go in as text", () => {
    for (const sink of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function"]) {
      expect(html.includes(sink), sink).toBe(false);
    }
    expect(html).toContain("node.textContent = String(text)");
  });

  it("no longer says it is a rehearsal, asks not to be indexed and loads nothing from outside", () => {
    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).not.toMatch(/ensayo/i);
    // it loads only our own scripts: the shared header's and the QR generator
    const sources = Array.from(html.matchAll(/<script[^>]+src="([^"]*)"/g), (found) => found[1]);
    expect(sources.every((src) => src.startsWith("/") && !src.startsWith("//")), sources.join(" ")).toBe(true); // none from another site
    expect(sources.map((src) => src.split("?")[0].replace(/^\//, "").replace(/\.js$/, "")).sort()).toEqual(
      ["playGate", "siteShell", "urbanoAuth", "urbanoI18n", "urbanoMenu", "vendor/qrcode-generator-2.0.4"]
    );
    // three addresses are allowed: the SVG namespace, never fetched; the header's link to urbanohn.com, followed only if pressed; and the address of the
    // link-preview picture (og:image, on our own site), which this page never loads: the app that shows a pasted link asks for it
    const PREVIEW_PICTURE = /<meta property="og:image" content="https:\/\/gaming\.urbanohn\.com\/assets\/og\/[a-z0-9-]+\.jpg" \/>/;
    expect(/https?:\/\//.test(html.replace('"http://www.w3.org/2000/svg"', "").replace('href="https://urbanohn.com/"', "").replace(PREVIEW_PICTURE, ""))).toBe(false);
  });

  it("sends the member's token in a header and never in the address", () => {
    expect(html).toContain('headers["x-level33-token"] = session.token');
    expect(/\?token=|&token=/.test(html)).toBe(false);
  });

  it("asks for the drawing from memory, with no sample picture", () => {
    expect(html).toContain("Dibujalo de memoria");
    expect(html).not.toMatch(/refpic|REFERENCES/);
  });

  it("is valid JavaScript", () => {
    const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (found) => found[1]);
    expect(scripts).toHaveLength(2);
    for (const script of scripts) expect(() => new (require("node:vm").Script)(script)).not.toThrow();
  });
});

describe("selfies stay with the room (founder, 2026-12-13)", () => {
  const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

  it("accepts a small JPEG the phone made and nothing else", () => {
    expect(cleanPhoto(PHOTO)).toBe(PHOTO);
    for (const bad of [
      null,
      "https://example.invalid/x.jpg",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:image/jpeg;base64,PHNjcmlwdD4=",
      "data:image/jpeg;base64,/9j/\"><script>",
      "data:image/jpeg;base64,/9j/" + "A".repeat(200_001),
    ]) {
      expect(() => cleanPhoto(bad), String(bad).slice(0, 40)).toThrow(RoomError);
    }
  });

  it("keeps a selfie only when the game asks for one, shows it to the room, and deletes it on request", () => {
    const store: RoomStore = new Map();
    const { code, token: host } = createRoom(store, "Hix", T0);
    const ana = joinRoom(store, code, "Ana").token;
    expect(() => actInRoom(store, code, ana, { type: "selfie", round: 1, image: PHOTO }, T0)).toThrow();
    const me = readRoom(store, code, ana, T0).you.id;
    store.get(code)!.photos.set(`${me}~1`, { image: PHOTO, version: 1 });
    store.get(code)!.current[me] = `${me}~1`;
    expect(readRoom(store, code, host, T0).photos).toEqual({ [me]: 1 });
    expect(JSON.stringify(readRoom(store, code, host, T0))).not.toContain("base64");
    expect(readPhoto(store, code, host, me)).toEqual({ image: PHOTO });
    expect(() => readPhoto(store, code, "nobody", me)).toThrow(RoomError);
    actInRoom(store, code, ana, { type: "removeSelfie" }, T0);
    expect(() => readPhoto(store, code, host, me)).toThrow(RoomError);
  });
});
