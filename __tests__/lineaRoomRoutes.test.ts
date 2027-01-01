import { afterEach, describe, expect, it, vi } from "vitest";

import * as joinModule from "../app/api/linea/rooms/[code]/join/route";
import * as previewModule from "../app/api/linea/rooms/[code]/route";
import * as seatModule from "../app/api/linea/rooms/[code]/seat/route";
import * as createModule from "../app/api/linea/rooms/route";
import * as moveModule from "../app/api/linea/room/move/route";
import * as rematchModule from "../app/api/linea/room/rematch/route";
import * as readModule from "../app/api/linea/room/route";
import { InMemoryLineaRepository } from "../lib/linea/db/inMemoryLineaRepository";
import {
  LINEA_TOKEN_HEADER,
  createLineaRoom,
  joinLineaRoom,
  lineaRoomSeat,
  playLineaMove,
  previewLineaRoom,
  readLineaRoom,
  requestLineaRematch,
  type LineaHttpEnv,
} from "../lib/linea/http/handlers";
import { LineaService } from "../lib/linea/service";
import { resolveRoom } from "../lib/rooms/resolveRoom";
import { InMemoryRoomRepository, InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import type { PlayerAccount } from "../lib/gaming/playerAccount";
import { bearer, signedAs, testPlayers } from "./helpers/players";

function setup() {
  const registry = new InMemoryRoomStore();
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryLineaRepository(registry, { now: () => clock.now, random: () => 0 });
  const env: LineaHttpEnv = { service: new LineaService({ repo }), player: testPlayers, logError: () => {} };
  const post = (body: unknown, token?: string) =>
    new Request("http://linea.test", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...signedAs(body), ...(token ? { [LINEA_TOKEN_HEADER]: token } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const get = (token?: string) =>
    new Request("http://linea.test", { headers: token ? { [LINEA_TOKEN_HEADER]: token } : {} });
  return { registry, clock, env, post, get };
}

async function pair(game = "TICTACTOE") {
  const s = setup();
  const home = await (await createLineaRoom(s.env, s.post({ displayName: "Ana", game }))).json();
  const code = home.state.code as string;
  const away = await (await joinLineaRoom(s.env, s.post({ displayName: "Luis" }), code)).json();
  return { ...s, code, home: home.token as string, away: away.token as string };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("line games routes", () => {
  it("the shared entry code leads to the line games", async () => {
    const { registry, code } = await pair();
    const resolved = await resolveRoom(
      { rooms: new InMemoryRoomRepository(registry), sessions: {} as never, poker: {} as never },
      code
    );
    expect(resolved.runtimeType).toBe("LINEA_ROOM");
  });

  it("plays 4 en línea by column alone and marks the winning four", async () => {
    const s = await pair("FOUR");
    s.clock.now += 3_000;
    // random() is 0 here: HOME starts.
    let body: any;
    for (const [i, col] of [0, 1, 0, 1, 0, 1, 0].entries()) {
      body = await (await playLineaMove(s.env, s.post({ matchNumber: 1, col }, i % 2 ? s.away : s.home))).json();
    }
    expect(body.state.match).toMatchObject({ winner: "HOME", endReason: "LINE" });
    expect(body.state.match.line).toHaveLength(4);
    expect(body.state.match.line.every((c: { col: number }) => c.col === 0)).toBe(true);
  });

  it("never sends a token or its hash back to the room", async () => {
    const s = await pair();
    const body = JSON.stringify(await (await readLineaRoom(s.env, s.get(s.away))).json());
    expect(body).not.toContain(s.home);
    expect(body).not.toContain(s.away);
    expect(body).not.toMatch(/token|hash/i);
  });

  it("only the token says who is playing, and bad input is named", async () => {
    const s = await pair();
    const status = async (response: Promise<Response>) => {
      const r = await response;
      return [r.status, (await r.json()).error];
    };
    expect(await status(readLineaRoom(s.env, s.get()))).toEqual([401, "INVALID_TOKEN"]);
    expect(await status(readLineaRoom(s.env, s.get("inventado")))).toEqual([401, "INVALID_TOKEN"]);
    expect(await status(playLineaMove(s.env, s.post("{", s.home)))).toEqual([400, "INVALID_BODY"]);
    expect(await status(playLineaMove(s.env, s.post({ col: 0 }, s.home)))).toEqual([409, "STALE_MATCH"]);
    expect(await status(playLineaMove(s.env, s.post({ matchNumber: 1, row: 0, col: "0" }, s.home)))).toEqual([400, "INVALID_CELL"]);
    expect(await status(requestLineaRematch(s.env, s.post({ matchNumber: 1 }, s.home)))).toEqual([409, "MATCH_IN_PROGRESS"]);
    expect(await status(createLineaRoom(s.env, s.post({ displayName: "  ", game: "FOUR" })))).toEqual([400, "INVALID_NAME"]);
    for (const game of [undefined, "CHESS", "constructor", 1]) {
      expect(await status(createLineaRoom(s.env, s.post({ displayName: "Eva", game })))).toEqual([400, "INVALID_GAME"]);
    }
    expect(await status(joinLineaRoom(s.env, s.post({ displayName: "Eva" }), s.code))).toEqual([409, "ROOM_FULL"]);
    expect(await status(previewLineaRoom(s.env, "NOPE1"))).toEqual([404, "ROOM_NOT_FOUND"]);
  });

  describe("moving a seat to another phone (…/seat)", () => {
    type Setup = Awaited<ReturnType<typeof pair>>;
    async function seat(env: LineaHttpEnv, code: string, name: string | null, body: unknown = {}) {
      const request = new Request("http://linea.test", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(name === null ? {} : { authorization: bearer(name) }) },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      const response = await lineaRoomSeat(env, request, code);
      return { status: response.status, cache: response.headers.get("cache-control"), body: (await response.json()) as any };
    }
    const reads = async (s: Setup, token: string) => (await readLineaRoom(s.env, s.get(token))).status;
    /** The same server, with the account read as `account` whatever the request says. */
    const answeringAs = (s: Setup, account: PlayerAccount): LineaHttpEnv => ({ ...s.env, player: async () => account });

    it("tells an account which seat it holds, and only reads", async () => {
      const s = await pair();
      expect(await seat(s.env, s.code, "Ana")).toEqual({ status: 200, cache: "no-store", body: { seat: { side: "HOME" } } });
      expect((await seat(s.env, s.code.toLowerCase(), "LUIS")).body).toEqual({ seat: { side: "AWAY" } });
      expect((await seat(s.env, s.code, "Eva")).body).toEqual({ seat: null });
      expect((await seat(s.env, "NOPE1", "Ana")).body).toEqual({ seat: null });
      // Anything but `take: true` is only the question.
      for (const body of [{ take: false }, { take: "true" }, { take: 1 }]) {
        expect((await seat(s.env, s.code, "Ana", body)).body).toEqual({ seat: { side: "HOME" } });
      }
      expect([await reads(s, s.home), await reads(s, s.away)]).toEqual([200, 200]);
    });

    it("gives the seat a new token, and the old one stops working", async () => {
      const s = await pair("FOUR");
      const taken = await seat(s.env, s.code, "Ana", { take: true });
      expect(taken.status).toBe(200);
      expect(taken.body).toMatchObject({ side: "HOME", state: { code: s.code, game: "FOUR", you: "HOME" } });
      expect(typeof taken.body.token).toBe("string");
      expect([s.home, s.away]).not.toContain(taken.body.token);
      expect(JSON.stringify(taken.body.state)).not.toMatch(/token|hash/i);
      expect([await reads(s, s.home), await reads(s, taken.body.token), await reads(s, s.away)]).toEqual([401, 200, 200]);
      // And again, to a third phone.
      const again = await seat(s.env, s.code, "Ana", { take: true });
      expect([await reads(s, taken.body.token), await reads(s, again.body.token)]).toEqual([401, 200]);
    });

    it("never gives one account another one's seat", async () => {
      const s = await pair();
      expect(await seat(s.env, s.code, "Eva", { take: true })).toMatchObject({ status: 404, body: { error: "SEAT_NOT_FOUND" } });
      expect([await reads(s, s.home), await reads(s, s.away)]).toEqual([200, 200]);
    });

    it("gives no seat to an account whose name another one may carry too", async () => {
      const s = await pair();
      const shared = answeringAs(s, { status: "player", displayName: "Ana", nameMayBeShared: true });
      expect((await seat(shared, s.code, "Ana")).body).toEqual({ seat: null });
      expect(await seat(shared, s.code, "Ana", { take: true })).toMatchObject({ status: 404, body: { error: "SEAT_NOT_FOUND" } });
      expect(await reads(s, s.home)).toBe(200);
      // The same name without that mark is given it.
      expect((await seat(answeringAs(s, { status: "player", displayName: "Ana" }), s.code, "Ana")).body).toEqual({ seat: { side: "HOME" } });
    });

    it("finds nothing in a room nobody used for a day, nor moves it", async () => {
      const s = await pair();
      s.clock.now += 24 * 60 * 60 * 1000 + 1_000;
      expect((await seat(s.env, s.code, "Ana")).body).toEqual({ seat: null });
      expect(await seat(s.env, s.code, "Ana", { take: true })).toMatchObject({ status: 404, body: { error: "SEAT_NOT_FOUND" } });
    });

    it("needs a signed-in account with its name, and a readable body", async () => {
      const s = await pair();
      expect(await seat(s.env, s.code, null, { take: true })).toMatchObject({ status: 401, body: { error: "SIGN_IN_REQUIRED" } });
      expect(await seat(answeringAs(s, { status: "profile_incomplete" }), s.code, "Ana", { take: true })).toMatchObject({
        status: 403,
        body: { error: "PROFILE_INCOMPLETE" },
      });
      expect(await seat(s.env, s.code, "Ana", "{")).toMatchObject({ status: 400, body: { error: "INVALID_BODY" } });
      expect(await reads(s, s.home)).toBe(200);
    });
  });

  it("every route is wired, never cached, and refuses to run without its server settings", async () => {
    expect(readModule.dynamic).toBe("force-dynamic");
    expect(previewModule.dynamic).toBe("force-dynamic");
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const request = () => new Request("http://linea.test", { method: "POST", body: "{}" });
    const responses = [
      await createModule.POST(request()),
      await previewModule.GET(request(), { params: { code: "A" } }),
      await joinModule.POST(request(), { params: { code: "A" } }),
      await seatModule.POST(request(), { params: { code: "A" } }),
      await readModule.GET(request()),
      await moveModule.POST(request()),
      await rematchModule.POST(request()),
    ];
    for (const response of responses) expect(response.status).toBe(500);
  });
});
