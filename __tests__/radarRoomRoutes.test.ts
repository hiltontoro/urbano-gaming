import { afterEach, describe, expect, it, vi } from "vitest";

import * as joinModule from "../app/api/radar/rooms/[code]/join/route";
import * as previewModule from "../app/api/radar/rooms/[code]/route";
import * as seatModule from "../app/api/radar/rooms/[code]/seat/route";
import * as createModule from "../app/api/radar/rooms/route";
import * as fireModule from "../app/api/radar/room/fire/route";
import * as rematchModule from "../app/api/radar/room/rematch/route";
import * as readModule from "../app/api/radar/room/route";
import * as setupModule from "../app/api/radar/room/setup/route";
import { InMemoryRadarRepository } from "../lib/radar/db/inMemoryRadarRepository";
import {
  RADAR_TOKEN_HEADER,
  createRadarRoom,
  fireRadarShot,
  joinRadarRoom,
  previewRadarRoom,
  radarSeat,
  readRadarRoom,
  requestRadarRematch,
  setupRadarBoard,
  type RadarHttpEnv,
} from "../lib/radar/http/handlers";
import { RadarService } from "../lib/radar/service";
import { resolveRoom } from "../lib/rooms/resolveRoom";
import { InMemoryRoomRepository, InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { LAYOUT } from "./helpers/radarRoomRepositoryContract";
import { signedAs, testPlayers } from "./helpers/players";

function setup() {
  const registry = new InMemoryRoomStore();
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryRadarRepository(registry, { now: () => clock.now, random: () => 0 });
  const env: RadarHttpEnv = { service: new RadarService({ repo }), player: testPlayers, logError: () => {} };
  const post = (body: unknown, token?: string) =>
    new Request("http://radar.test", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...signedAs(body), ...(token ? { [RADAR_TOKEN_HEADER]: token } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const get = (token?: string) =>
    new Request("http://radar.test", { headers: token ? { [RADAR_TOKEN_HEADER]: token } : {} });
  return { registry, clock, env, post, get };
}

async function pair() {
  const s = setup();
  const home = await (await createRadarRoom(s.env, s.post({ displayName: "Ana" }))).json();
  const code = home.state.code as string;
  const away = await (await joinRadarRoom(s.env, s.post({ displayName: "Luis" }), code)).json();
  return { ...s, code, home: home.token as string, away: away.token as string };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("radar routes", () => {
  it("the shared entry code leads to Radar", async () => {
    const { registry, code } = await pair();
    const resolved = await resolveRoom(
      { rooms: new InMemoryRoomRepository(registry), sessions: {} as never, poker: {} as never },
      code
    );
    expect(resolved.runtimeType).toBe("RADAR_ROOM");
  });

  it("while the match is on, nothing a player receives holds the rival's figures", async () => {
    const s = await pair();
    await setupRadarBoard(s.env, s.post({ matchNumber: 1, forms: LAYOUT }, s.home));
    const before = await (await readRadarRoom(s.env, s.get(s.away))).json();
    expect(before.state.match.yourForms).toBeNull();
    expect(before.state.match.rivalForms).toBeNull();
    expect(before.state.players[0].ready).toBe(true);
    await setupRadarBoard(s.env, s.post({ matchNumber: 1, forms: LAYOUT }, s.away));
    s.clock.now += 3_000;
    // random() is 0 here: HOME starts. One hit is all AWAY's board shows HOME.
    const shot = await (await fireRadarShot(s.env, s.post({ matchNumber: 1, row: 0, col: 0 }, s.home))).json();
    for (const token of [s.home, s.away]) {
      const body = JSON.stringify(await (await readRadarRoom(s.env, s.get(token))).json());
      const view = JSON.parse(body).state.match;
      expect(view.rivalForms).toBeNull();
      expect(view.found).toEqual({ HOME: [], AWAY: [] });
      expect(body.match(/"cells"/g)).toHaveLength(4); // the player's own four figures and no other
    }
    expect(shot.state.match.shots).toEqual([{ side: "HOME", row: 0, col: 0, result: "HIT" }]);
  });

  it("shows a figure once all of it has been found", async () => {
    const s = await pair();
    await setupRadarBoard(s.env, s.post({ matchNumber: 1, forms: LAYOUT }, s.home));
    await setupRadarBoard(s.env, s.post({ matchNumber: 1, forms: LAYOUT }, s.away));
    s.clock.now += 3_000;
    await fireRadarShot(s.env, s.post({ matchNumber: 1, row: 0, col: 0 }, s.home));
    await fireRadarShot(s.env, s.post({ matchNumber: 1, row: 7, col: 7 }, s.away));
    const body = await (await fireRadarShot(s.env, s.post({ matchNumber: 1, row: 0, col: 1 }, s.home))).json();
    expect(body.state.match.found.HOME).toHaveLength(1);
    expect(body.state.match.found.HOME[0].cells).toHaveLength(2);
    expect(body.state.match.rivalForms).toBeNull();
  });

  it("only the token says who is playing, and bad input is named", async () => {
    const s = await pair();
    const status = async (response: Promise<Response>) => {
      const r = await response;
      return [r.status, (await r.json()).error];
    };
    expect(await status(readRadarRoom(s.env, s.get()))).toEqual([401, "INVALID_TOKEN"]);
    expect(await status(readRadarRoom(s.env, s.get("inventado")))).toEqual([401, "INVALID_TOKEN"]);
    expect(await status(setupRadarBoard(s.env, s.post("{", s.home)))).toEqual([400, "INVALID_BODY"]);
    expect(await status(setupRadarBoard(s.env, s.post({ matchNumber: 1, forms: "x" }, s.home)))).toEqual([400, "INVALID_SETUP"]);
    expect(await status(setupRadarBoard(s.env, s.post({ forms: LAYOUT }, s.home)))).toEqual([409, "STALE_MATCH"]);
    expect(await status(fireRadarShot(s.env, s.post({ matchNumber: 1, row: "0", col: 0 }, s.home)))).toEqual([400, "INVALID_CELL"]);
    expect(await status(requestRadarRematch(s.env, s.post({ matchNumber: 1 }, s.home)))).toEqual([409, "MATCH_IN_PROGRESS"]);
    expect(await status(createRadarRoom(s.env, s.post({ displayName: "  " })))).toEqual([400, "INVALID_NAME"]);
    expect(await status(joinRadarRoom(s.env, s.post({ displayName: "Eva" }), s.code))).toEqual([409, "ROOM_FULL"]);
    expect(await status(previewRadarRoom(s.env, "NOPE1"))).toEqual([404, "ROOM_NOT_FOUND"]);
  });

  it("every route is wired, never cached, and refuses to run without its server settings", async () => {
    expect(readModule.dynamic).toBe("force-dynamic");
    expect(previewModule.dynamic).toBe("force-dynamic");
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const request = () => new Request("http://radar.test", { method: "POST", body: "{}" });
    const responses = [
      await createModule.POST(request()),
      await previewModule.GET(request(), { params: { code: "A" } }),
      await joinModule.POST(request(), { params: { code: "A" } }),
      await seatModule.POST(request(), { params: { code: "A" } }),
      await readModule.GET(request()),
      await setupModule.POST(request()),
      await fireModule.POST(request()),
      await rematchModule.POST(request()),
    ];
    for (const response of responses) expect(response.status).toBe(500);
  });
});

describe("radar seat recovery", () => {
  const answer = async (response: Promise<Response>) => {
    const r = await response;
    return [r.status, await r.json()];
  };
  /** A game on: both boards hidden, the first turn open and HOME's first shot fired. */
  async function underWay() {
    const s = await pair();
    await setupRadarBoard(s.env, s.post({ matchNumber: 1, forms: LAYOUT }, s.home));
    await setupRadarBoard(s.env, s.post({ matchNumber: 1, forms: LAYOUT }, s.away));
    s.clock.now += 3_000;
    await fireRadarShot(s.env, s.post({ matchNumber: 1, row: 0, col: 0 }, s.home));
    return s;
  }

  it("says which seat the signed-in account holds, and only reads", async () => {
    const s = await underWay();
    expect(await answer(radarSeat(s.env, s.post({ displayName: "Ana" }), s.code))).toEqual([200, { seat: { side: "HOME" } }]);
    expect(await answer(radarSeat(s.env, s.post({ displayName: "LUIS" }), s.code.toLowerCase()))).toEqual([200, { seat: { side: "AWAY" } }]);
    // «take» has to be exactly true: anything else only asks.
    expect(await answer(radarSeat(s.env, s.post({ displayName: "Ana", take: "true" }), s.code))).toEqual([200, { seat: { side: "HOME" } }]);
    for (const token of [s.home, s.away]) expect((await readRadarRoom(s.env, s.get(token))).status).toBe(200);
  });

  it("gives the seat a new token: the old one stops working and the game is as it was", async () => {
    const s = await underWay();
    const [status, taken] = await answer(radarSeat(s.env, s.post({ displayName: "Ana", take: true }), s.code));
    expect(status).toBe(200);
    expect(taken.side).toBe("HOME");
    expect(taken.token).not.toBe(s.home);
    expect(taken.state).toMatchObject({ code: s.code, you: "HOME", status: "PLAYING" });
    expect(taken.state.match.yourForms).toHaveLength(4);
    expect(taken.state.match.rivalForms).toBeNull();
    expect(taken.state.match.shots).toEqual([{ side: "HOME", row: 0, col: 0, result: "HIT" }]);
    expect(await answer(readRadarRoom(s.env, s.get(s.home)))).toEqual([401, { error: "INVALID_TOKEN" }]);
    expect((await readRadarRoom(s.env, s.get(taken.token))).status).toBe(200);
    expect((await readRadarRoom(s.env, s.get(s.away))).status).toBe(200); // the rival keeps theirs
  });

  it("moves nothing for an account with no seat there, or signed out", async () => {
    const s = await underWay();
    expect(await answer(radarSeat(s.env, s.post({ displayName: "Marta" }), s.code))).toEqual([200, { seat: null }]);
    expect(await answer(radarSeat(s.env, s.post({ displayName: "Marta", take: true }), s.code))).toEqual([404, { error: "SEAT_NOT_FOUND" }]);
    expect(await answer(radarSeat(s.env, s.post({ displayName: "Ana" }), "NOPE1"))).toEqual([200, { seat: null }]);
    expect(await answer(radarSeat(s.env, s.post({ displayName: "Ana", take: true }), "NOPE1"))).toEqual([404, { error: "SEAT_NOT_FOUND" }]);
    expect(await answer(radarSeat(s.env, s.post({}), s.code))).toEqual([401, { error: "SIGN_IN_REQUIRED" }]);
    expect(await answer(radarSeat(s.env, s.post({ take: true }), s.code))).toEqual([401, { error: "SIGN_IN_REQUIRED" }]);
    const unfinished: RadarHttpEnv = { ...s.env, player: async () => ({ status: "profile_incomplete" }) };
    expect(await answer(radarSeat(unfinished, s.post({ take: true }), s.code))).toEqual([403, { error: "PROFILE_INCOMPLETE" }]);
    for (const token of [s.home, s.away]) expect((await readRadarRoom(s.env, s.get(token))).status).toBe(200);
  });

  it("never takes a name that another account may also carry as proof of a seat", async () => {
    const s = await underWay();
    const shared: RadarHttpEnv = {
      ...s.env,
      player: async (header) => {
        const account = await testPlayers(header);
        return account.status === "player" ? { ...account, nameMayBeShared: true as const } : account;
      },
    };
    expect(await answer(radarSeat(shared, s.post({ displayName: "Ana" }), s.code))).toEqual([200, { seat: null }]);
    expect(await answer(radarSeat(shared, s.post({ displayName: "Ana", take: true }), s.code))).toEqual([404, { error: "SEAT_NOT_FOUND" }]);
    expect((await readRadarRoom(s.env, s.get(s.home))).status).toBe(200);
  });

  it("finds nothing in a room nobody used for a day", async () => {
    const s = await pair();
    s.clock.now += 24 * 60 * 60 * 1000 + 1;
    expect(await answer(radarSeat(s.env, s.post({ displayName: "Ana" }), s.code))).toEqual([200, { seat: null }]);
    expect(await answer(radarSeat(s.env, s.post({ displayName: "Ana", take: true }), s.code))).toEqual([404, { error: "SEAT_NOT_FOUND" }]);
  });
});
