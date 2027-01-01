import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { handleAct, handleClose, handleCreate, handleRead } from "../lib/level33/rehearsal/http";
import { bearer, testPlayers } from "./helpers/players";
import { RoomError } from "../lib/level33/rehearsal/room";
import { InMemoryLevel33RoomRepository } from "../lib/level33/rooms/inMemoryRepository";
import type { Level33RoomRepository } from "../lib/level33/rooms/repository";
import { Level33RoomService, ROOM_LIFETIME_MS } from "../lib/level33/rooms/service";
import { SupabaseLevel33RoomRepository } from "../lib/level33/rooms/supabaseRepository";

/**
 * The rooms as they are kept (founder, 2026-12-13): one open room each, only
 * whoever opened it closes it, closing erases everything, and a room nobody
 * closed is erased after 48 hours.
 *
 * The same suite runs against Postgres when LEVEL33_LOCAL_DB_URL names a local
 * stack (loopback only) with the migration applied.
 */

const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const NOW = Date.now();
const owner = (): string => randomBytes(24).toString("base64url");

const repositories: [string, () => Level33RoomRepository][] = [["memory", () => new InMemoryLevel33RoomRepository()]];
const localUrl = process.env.LEVEL33_LOCAL_DB_URL;
if (localUrl) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(localUrl)) throw new Error("LEVEL33_LOCAL_DB_URL must be a local address");
  repositories.push(["postgres", () => new SupabaseLevel33RoomRepository(localUrl, process.env.LEVEL33_LOCAL_DB_KEY as string)]);
}

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "no error";
  } catch (error) {
    if (error instanceof RoomError) return error.code;
    throw error;
  }
};

describe.each(repositories)("Level 33 rooms kept in %s", (_name, make) => {
  async function room() {
    const repo = make();
    const rooms = new Level33RoomService(repo);
    const key = owner();
    const host = await rooms.create("Hix", key, false, NOW);
    const ana = await rooms.join(host.code, "Ana", NOW);
    const beto = await rooms.join(host.code, "Beto", NOW);
    const roomId = (await repo.load(host.code))!.roomId;
    return { repo, rooms, key, host, ana, beto, code: host.code, roomId };
  }

  /** Asks for the painted selfie as the first round game, plays until it comes and finishes it. */
  async function paintedRound(t: Awaited<ReturnType<typeof room>>) {
    const { rooms, code, host, ana, beto } = t;
    await rooms.act(code, host.token, { type: "start" }, NOW);
    const stored = (await t.repo.load(code))!;
    const document = stored.document as { game: { openingChallenges: string[] } };
    document.game.openingChallenges = ["P-20"];
    expect(await t.repo.save(stored.roomId, stored.version, { document, putPhotos: [], deletePhotos: [] })).toBe(true);
    let now = NOW;
    let view = await rooms.read(code, host.token, now);
    for (let i = 0; i < 80 && !view.game!.challenge; i += 1) {
      // everyone plays their own turn, so nobody is marked absent; only the card of a space is skipped
      const turn = view.game!.turn;
      const token = [host, ana, beto].find((who) => who.memberId === turn?.playerId)?.token;
      if (turn?.phase === "AWAITING_ROLL") await rooms.act(code, token, { type: "roll", turnSeq: turn.seq }, now);
      else if (turn?.phase === "AWAITING_ROUTE") await rooms.act(code, token, { type: "route", turnSeq: turn.seq, fork: turn.forksDecided, route: 0 }, now);
      else if (turn && view.game!.turn!.event?.kind === "DUEL_PICK") await rooms.act(code, token, { type: "duelPick", turnSeq: turn.seq, choice: "CLOCK" }, now);
      else if (turn) await rooms.act(code, host.token, { type: "skip", turnSeq: turn.seq }, now).catch(() => (now += 60_000));
      else now += 60_000;
      view = await rooms.read(code, host.token, now);
    }
    const round = view.game!.challenge!.round;
    if (view.game!.challenge!.deadline === null) await rooms.act(code, host.token, { type: "startChallenge", round }, now);
    for (const who of [host, ana, beto]) await rooms.act(code, who.token, { type: "selfie", round, image: PHOTO }, now);
    const strokes = JSON.stringify([[0, 10, 10, 500, 500]]);
    for (const who of [host, ana, beto]) await rooms.act(code, who.token, { type: "entry", round, text: strokes }, now);
    for (const who of [host, ana, beto]) {
      const shown = (await rooms.read(code, who.token, now)).game!.challenge as unknown as { entries: { entryId: number; subjectId: string }[] };
      const other = shown.entries.find((e) => e.subjectId === who.memberId) ?? shown.entries[0];
      await rooms.act(code, who.token, { type: "entryVote", round, entryId: other.entryId }, now);
    }
    return { round, strokes };
  }

  it("lets each owner have one open room, and replaces it only when asked to", async () => {
    const { rooms, key, code, host } = await room();
    let refused: unknown;
    await rooms.create("Hix", key, false, NOW).catch((error) => (refused = error));
    expect((refused as RoomError).code).toBe("ALREADY_OPEN");
    expect((refused as RoomError).detail).toBe(code);
    const next = await rooms.create("Hix", key, true, NOW);
    expect(next.code).not.toBe(code);
    expect(await codeOf(rooms.read(code, host.token, NOW))).toBe("NOT_FOUND");
    // somebody else's room is untouched by that
    expect(await codeOf(rooms.create("Otro", owner(), false, NOW))).toBe("no error");
    expect(await codeOf(rooms.create("Hix", "short", false, NOW))).toBe("BAD_INPUT");
  });

  it("opens only one when the same owner asks twice at once", async () => {
    const rooms = new Level33RoomService(make());
    const key = owner();
    const results = await Promise.all([codeOf(rooms.create("A", key, false, NOW)), codeOf(rooms.create("A", key, false, NOW))]);
    expect(results.sort()).toEqual(["ALREADY_OPEN", "no error"]);
  });

  it("is closed only by whoever opened it, and then nothing of it remains", async () => {
    const t = await room();
    await paintedRound(t);
    const { repo, rooms, key, code, host, ana, roomId } = t;
    const picture = (await rooms.read(code, host.token, NOW)).album[0].photo;
    expect(await repo.photo(roomId, picture)).toBe(PHOTO);

    expect(await codeOf(rooms.close(code, ana.token, NOW))).toBe("FORBIDDEN");
    expect(await codeOf(rooms.close(code, "nobody", NOW))).toBe("UNAUTHORIZED");
    await rooms.close(code, host.token, NOW);

    expect(await repo.load(code)).toBeNull();
    expect(await repo.photo(roomId, picture)).toBeNull();
    for (const attempt of [() => rooms.read(code, host.token, NOW), () => rooms.photo(code, host.token, picture, NOW), () => rooms.join(code, "Caro", NOW), () => rooms.act(code, host.token, { type: "start" }, NOW)]) {
      expect(await codeOf(attempt())).toBe("NOT_FOUND");
    }
    expect(await repo.save(roomId, (99 as number), { document: {}, putPhotos: [], deletePhotos: [] })).toBe(false);
    expect(await codeOf(rooms.create("Hix", key, false, NOW))).toBe("no error");
  });

  it("is erased 48 hours after it was opened", async () => {
    const { repo, rooms, key, code, host, roomId } = await room();
    expect(ROOM_LIFETIME_MS).toBe(48 * 3600 * 1000);
    expect((await rooms.read(code, host.token, NOW + ROOM_LIFETIME_MS - 1)).expiresAt).toBe(NOW + ROOM_LIFETIME_MS);
    expect(await codeOf(rooms.read(code, host.token, NOW + ROOM_LIFETIME_MS))).toBe("NOT_FOUND");
    expect(await repo.load(code)).toBeNull();
    expect(await repo.photo(roomId, "anything")).toBeNull();
    expect(await codeOf(rooms.create("Hix", key, false, NOW))).toBe("no error");
  });

  it("does not stand in the way of a new room once it has expired", async () => {
    const rooms = new Level33RoomService(make());
    const key = owner();
    await rooms.create("Hix", key, false, NOW - ROOM_LIFETIME_MS);
    expect(await codeOf(rooms.create("Hix", key, false, NOW))).toBe("no error");
  });

  it("keeps everybody when the whole room joins at once", async () => {
    const { rooms, code, host } = await room();
    await Promise.all(Array.from({ length: 9 }, (_, i) => rooms.join(code, `J${i}`, NOW)));
    expect((await rooms.read(code, host.token, NOW)).members).toHaveLength(12);
  });

  it("does not write when reading changes nothing", async () => {
    const { repo, rooms, code, host } = await room();
    await rooms.act(code, host.token, { type: "start" }, NOW);
    await rooms.read(code, host.token, NOW);
    const before = (await repo.load(code))!.version;
    await rooms.read(code, host.token, NOW);
    await rooms.read(code, host.token, NOW);
    expect((await repo.load(code))!.version).toBe(before);
  });

  it("keeps what the selfie games produced for whoever opened the room to save", async () => {
    const t = await room();
    const { strokes } = await paintedRound(t);
    const { repo, rooms, code, host, ana, roomId } = t;
    const forHost = await rooms.read(code, host.token, NOW);
    expect(forHost.album).toHaveLength(3);
    expect(forHost.album.map((a) => a.strokes)).toEqual([strokes, strokes, strokes]);
    expect((await rooms.read(code, ana.token, NOW)).album).toEqual([]);
    for (const entry of forHost.album) expect(await rooms.photo(code, host.token, entry.photo, NOW)).toEqual({ image: PHOTO });

    // whoever takes their photo back takes it out of the album and out of storage
    const mine = forHost.album.find((a) => a.subjectId === ana.memberId)!;
    await rooms.act(code, ana.token, { type: "removeSelfie" }, NOW);
    expect((await rooms.read(code, host.token, NOW)).album.map((a) => a.subjectId)).not.toContain(ana.memberId);
    expect((await rooms.read(code, host.token, NOW)).album).toHaveLength(2);
    expect(await repo.photo(roomId, mine.photo)).toBeNull();
    expect(await codeOf(rooms.photo(code, host.token, mine.photo, NOW))).toBe("NOT_FOUND");
  });
});

describe("the routes of a room that can be closed", () => {
  const previous = process.env.LEVEL33_REHEARSAL;
  const request = (body: unknown, headers: Record<string, string>) => new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body), headers });

  it("says which room is still open, lets its opener close it, and is inert when switched off", async () => {
    try {
      process.env.LEVEL33_REHEARSAL = "1";
      const headers = { "x-level33-owner": owner(), authorization: bearer("Hix") };
      const made = (await (await handleCreate(request({}, headers), NOW, testPlayers)).json()) as { code: string; token: string };
      const again = await handleCreate(request({}, headers), NOW, testPlayers);
      expect([again.status, await again.json()]).toEqual([409, { error: "ALREADY_OPEN", room: made.code }]);
      const mine = { "x-level33-token": made.token };
      expect((await handleClose(request({}, {}), made.code)).status).toBe(401);
      expect((await handleClose(request({}, mine), made.code)).status).toBe(200);
      expect((await handleRead(new Request("http://localhost/x", { headers: mine }), made.code)).status).toBe(404);
      expect((await handleAct(request({ type: "start" }, mine), made.code)).status).toBe(404);
      delete process.env.LEVEL33_REHEARSAL;
      expect((await handleClose(request({}, mine), made.code)).status).toBe(404);
    } finally {
      if (previous === undefined) delete process.env.LEVEL33_REHEARSAL;
      else process.env.LEVEL33_REHEARSAL = previous;
    }
  });
});
