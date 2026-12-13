import { afterEach, describe, expect, it } from "vitest";

import { handleAct, handleCreate, handleJoin, handleRead } from "../lib/level33/rehearsal/http";
import { actInRoom, cleanName, createRoom, joinRoom, readRoom, RoomError } from "../lib/level33/rehearsal/room";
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

  it("applies overdue waits when somebody reads, and never sends the Game itself", () => {
    const { store, code, host, ana } = roomOfThree();
    actInRoom(store, code, host, { type: "start" }, T0);
    const late = readRoom(store, code, ana, T0 + 21_000); // the first player never rolled
    expect(late.game!.turnSeq).toBeGreaterThanOrEqual(1);
    expect(late.game!.players.some((p) => p.stats.rolls === 1)).toBe(true);
    const out = JSON.stringify(late);
    for (const word of ["secret", "private", "tokenHash"]) expect(out).not.toContain(`"${word}"`);
    expect(late.game!.serverNow).toBe(T0 + 21_000);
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
  const post = (body: unknown, token?: string) =>
    new Request("http://localhost/api/level33/rooms", { method: "POST", body: JSON.stringify(body), headers: token ? { "x-level33-token": token } : {} });

  it("answer 404 to everything unless the rehearsal is switched on", async () => {
    delete process.env.LEVEL33_REHEARSAL;
    expect((await handleCreate(post({ name: "Hilton" }))).status).toBe(404);
    expect((await handleJoin(post({ name: "Ana" }), "ABCDEF")).status).toBe(404);
    expect((await handleRead(new Request("http://localhost/x"), "ABCDEF")).status).toBe(404);
    expect((await handleAct(post({ type: "start" }), "ABCDEF")).status).toBe(404);
    process.env.LEVEL33_REHEARSAL = "true"; // only the exact value switches it on
    expect((await handleCreate(post({ name: "Hilton" }))).status).toBe(404);
  });

  it("create, join, read and act when it is on, with honest status codes", async () => {
    process.env.LEVEL33_REHEARSAL = "1";
    const created = await handleCreate(post({ name: "Hilton" }), T0);
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const { code, token } = (await created.json()) as { code: string; token: string };
    const joined = await handleJoin(post({ name: "Ana" }), code);
    expect(joined.status).toBe(201);
    expect((await handleJoin(post({ name: "Ana" }), code)).status).toBe(409);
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

describe("the rehearsal page", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "level33-ensayo.html"), "utf8") as string;

  it("never builds HTML from text: names, jokes and cards go in as text", () => {
    for (const sink of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function"]) {
      expect(html.includes(sink), sink).toBe(false);
    }
    expect(html).toContain("node.textContent = String(text)");
  });

  it("says it is a rehearsal, asks not to be indexed and loads nothing from outside", () => {
    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).toContain("Ensayo local");
    expect(/<script[^>]+src=/.test(html)).toBe(false);
    expect(/https?:\/\//.test(html)).toBe(false);
  });

  it("sends the member's token in a header and never in the address", () => {
    expect(html).toContain('headers["x-level33-token"] = session.token');
    expect(/\?token=|&token=/.test(html)).toBe(false);
  });

  it("is valid JavaScript", () => {
    const script = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
    expect(() => new (require("node:vm").Script)(script)).not.toThrow();
  });
});
