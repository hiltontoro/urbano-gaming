import { afterEach, describe, expect, it, vi } from "vitest";

import * as joinModule from "../app/api/chess/rooms/[code]/join/route";
import * as seatModule from "../app/api/chess/rooms/[code]/seat/route";
import * as previewModule from "../app/api/chess/rooms/[code]/route";
import * as createModule from "../app/api/chess/rooms/route";
import * as drawModule from "../app/api/chess/room/draw/route";
import * as moveModule from "../app/api/chess/room/move/route";
import * as rematchModule from "../app/api/chess/room/rematch/route";
import * as resignModule from "../app/api/chess/room/resign/route";
import * as readModule from "../app/api/chess/room/route";
import { InMemoryChessRepository } from "../lib/chess/db/inMemoryChessRepository";
import {
  CHESS_TOKEN_HEADER,
  answerChessDraw,
  chessRoomSeat,
  createChessRoom,
  joinChessRoom,
  playChessMove,
  previewChessRoom,
  readChessRoom,
  requestChessRematch,
  resignChessMatch,
  type ChessHttpEnv,
} from "../lib/chess/http/handlers";
import { ChessService } from "../lib/chess/service";
import { resolveRoom } from "../lib/rooms/resolveRoom";
import { InMemoryRoomRepository, InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { bearer, signedAs, testPlayers } from "./helpers/players";

function setup() {
  const registry = new InMemoryRoomStore();
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryChessRepository(registry, { now: () => clock.now, random: () => 0 });
  const env: ChessHttpEnv = { service: new ChessService({ repo }), player: testPlayers, logError: () => {} };
  const post = (body: unknown, token?: string) =>
    new Request("http://chess.test", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...signedAs(body), ...(token ? { [CHESS_TOKEN_HEADER]: token } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const get = (token?: string) =>
    new Request("http://chess.test", { headers: token ? { [CHESS_TOKEN_HEADER]: token } : {} });
  return { registry, clock, env, post, get };
}

/** random() is 0 here: HOME plays white. */
async function pair(minutes = 10) {
  const s = setup();
  const home = await (await createChessRoom(s.env, s.post({ displayName: "Ana", minutes }))).json();
  const code = home.state.code as string;
  const away = await (await joinChessRoom(s.env, s.post({ displayName: "Luis" }), code)).json();
  return { ...s, code, home: home.token as string, away: away.token as string };
}

async function status(response: Promise<Response>) {
  const r = await response;
  return [r.status, (await r.json()).error];
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("chess routes", () => {
  it("the shared entry code leads to the chess room", async () => {
    const { registry, code } = await pair();
    const resolved = await resolveRoom(
      { rooms: new InMemoryRoomRepository(registry), sessions: {} as never, poker: {} as never },
      code
    );
    expect(resolved.runtimeType).toBe("CHESS_ROOM");
  });

  it("plays to mate, telling only the side to move what it may play", async () => {
    const s = await pair();
    s.clock.now += 3_000;
    const view = async (token: string) => (await (await readChessRoom(s.env, s.get(token))).json()).state;
    expect((await view(s.home)).match.legal).toHaveLength(20);
    expect((await view(s.away)).match.legal).toEqual([]);
    expect((await view(s.home)).match.clockRunning).toBe(false);
    let body: any;
    const running: boolean[] = [];
    for (const [i, uci] of ["f2f3", "e7e5", "g2g4", "d8h4"].entries()) {
      const move = { matchNumber: 1, from: uci.slice(0, 2), to: uci.slice(2, 4) };
      body = await (await playChessMove(s.env, s.post(move, i % 2 ? s.away : s.home))).json();
      running.push(body.state.match.clockRunning);
    }
    // The clocks start once both have moved, and stop with the game.
    expect(running).toEqual([false, true, true, false]);
    expect(body.state.match).toMatchObject({ status: "FINISHED", winner: "AWAY", endReason: "CHECKMATE", check: true, lastMove: "d8h4", legal: [] });
  });

  it("never sends a token, its hash or the repetition list back to the room", async () => {
    const s = await pair();
    const body = JSON.stringify(await (await readChessRoom(s.env, s.get(s.away))).json());
    expect(body).not.toContain(s.home);
    expect(body).not.toContain(s.away);
    expect(body).not.toMatch(/token|hash|"seen"|canMate/i);
  });

  it("only the token says who is playing, and bad input is named", async () => {
    const s = await pair();
    s.clock.now += 3_000;
    const move = (body: Record<string, unknown>, token = s.home) => status(playChessMove(s.env, s.post(body, token)));
    expect(await status(readChessRoom(s.env, s.get()))).toEqual([401, "INVALID_TOKEN"]);
    expect(await status(readChessRoom(s.env, s.get("inventado")))).toEqual([401, "INVALID_TOKEN"]);
    expect(await status(playChessMove(s.env, s.post("{", s.home)))).toEqual([400, "INVALID_BODY"]);
    expect(await move({ from: "e2", to: "e4" })).toEqual([409, "STALE_MATCH"]);
    expect(await move({ matchNumber: 1, from: "e2", to: "e5" })).toEqual([409, "ILLEGAL_MOVE"]);
    expect(await move({ matchNumber: 1, from: "z9", to: "e4" })).toEqual([409, "ILLEGAL_MOVE"]);
    expect(await move({ matchNumber: 1, from: "e2", to: "e4", promotion: "k" })).toEqual([409, "ILLEGAL_MOVE"]);
    expect(await move({ matchNumber: 1, from: "e7", to: "e5" }, s.away)).toEqual([409, "NOT_YOUR_TURN"]);
    expect(await status(answerChessDraw(s.env, s.post({ matchNumber: 1, action: "WIN" }, s.home)))).toEqual([400, "INVALID_DRAW_ACTION"]);
    expect(await status(answerChessDraw(s.env, s.post({ matchNumber: 1, action: "ACCEPT" }, s.home)))).toEqual([409, "NO_DRAW_OFFER"]);
    expect(await status(requestChessRematch(s.env, s.post({ matchNumber: 1 }, s.home)))).toEqual([409, "MATCH_IN_PROGRESS"]);
    expect(await status(createChessRoom(s.env, s.post({ displayName: "  ", minutes: 10 })))).toEqual([400, "INVALID_NAME"]);
    for (const minutes of [undefined, 1, 7, "10", 10.5]) {
      expect(await status(createChessRoom(s.env, s.post({ displayName: "Eva", minutes })))).toEqual([400, "INVALID_CLOCK"]);
    }
    expect(await status(joinChessRoom(s.env, s.post({ displayName: "Eva" }), s.code))).toEqual([409, "ROOM_FULL"]);
    expect(await status(previewChessRoom(s.env, "NOPE1"))).toEqual([404, "ROOM_NOT_FOUND"]);
  });

  it("resigns and agrees draws through their own routes", async () => {
    const s = await pair(5);
    expect(await (await previewChessRoom(s.env, s.code)).json()).toEqual({ challenger: "Ana", open: false, minutes: 5 });
    let body = await (await resignChessMatch(s.env, s.post({ matchNumber: 1 }, s.home))).json();
    expect(body.state.match).toMatchObject({ winner: "AWAY", endReason: "RESIGN" });
    await requestChessRematch(s.env, s.post({ matchNumber: 1 }, s.home));
    await requestChessRematch(s.env, s.post({ matchNumber: 1 }, s.away));
    await answerChessDraw(s.env, s.post({ matchNumber: 2, action: "OFFER" }, s.home));
    body = await (await answerChessDraw(s.env, s.post({ matchNumber: 2, action: "ACCEPT" }, s.away))).json();
    expect(body.state.match).toMatchObject({ number: 2, white: "AWAY", winner: null, endReason: "AGREEMENT" });
  });

  it("every route is wired, never cached, and refuses to run without its server settings", async () => {
    expect(readModule.dynamic).toBe("force-dynamic");
    expect(previewModule.dynamic).toBe("force-dynamic");
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const request = () => new Request("http://chess.test", { method: "POST", body: "{}" });
    const responses = [
      await createModule.POST(request()),
      await previewModule.GET(request(), { params: { code: "A" } }),
      await joinModule.POST(request(), { params: { code: "A" } }),
      await readModule.GET(request()),
      await moveModule.POST(request()),
      await resignModule.POST(request()),
      await drawModule.POST(request()),
      await rematchModule.POST(request()),
      await seatModule.POST(request(), { params: { code: "A" } }),
    ];
    for (const response of responses) expect(response.status).toBe(500);
  });
});

/** POST …/seat as an account; `body` is what the page sends. */
function seatAs(env: ChessHttpEnv, code: string, name: string | null, body: unknown = {}) {
  const request = new Request("http://chess.test", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(name === null ? {} : { authorization: bearer(name) }) },
    body: JSON.stringify(body),
  });
  return chessRoomSeat(env, request, code);
}
const answerOf = async (response: Promise<Response>) => (await response).json();

describe("moving a seat to another phone (…/seat)", () => {
  it("needs a signed-in account", async () => {
    const s = await pair();
    for (const body of [{}, { take: true }]) {
      expect(await status(seatAs(s.env, s.code, null, body))).toEqual([401, "SIGN_IN_REQUIRED"]);
    }
    const unfinished: ChessHttpEnv = { ...s.env, player: async () => ({ status: "profile_incomplete" }) };
    expect(await status(seatAs(unfinished, s.code, "Ana"))).toEqual([403, "PROFILE_INCOMPLETE"]);
  });

  it("says which seat the account holds, and changes nothing by asking", async () => {
    const s = await pair();
    expect(await answerOf(seatAs(s.env, s.code, "Ana"))).toEqual({ seat: { side: "HOME" } });
    expect(await answerOf(seatAs(s.env, s.code.toLowerCase(), "LUIS"))).toEqual({ seat: { side: "AWAY" } });
    // Only `true` takes: anything else is still a question.
    expect(await answerOf(seatAs(s.env, s.code, "Ana", { take: "true" }))).toEqual({ seat: { side: "HOME" } });
    for (const token of [s.home, s.away]) expect((await readChessRoom(s.env, s.get(token))).status).toBe(200);
  });

  it("asking does not keep a room alive", async () => {
    const s = await pair();
    s.clock.now += 23 * 60 * 60_000;
    expect(await answerOf(seatAs(s.env, s.code, "Ana"))).toEqual({ seat: { side: "HOME" } });
    s.clock.now += 2 * 60 * 60_000;
    expect(await answerOf(seatAs(s.env, s.code, "Ana"))).toEqual({ seat: null });
    expect(await status(seatAs(s.env, s.code, "Ana", { take: true }))).toEqual([404, "SEAT_NOT_FOUND"]);
  });

  it("gives the seat a new token, and the old one stops working", async () => {
    const s = await pair();
    const response = await seatAs(s.env, s.code, "Ana", { take: true });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ side: "HOME", state: { code: s.code, you: "HOME", status: "PLAYING" } });
    expect(body.token).not.toBe(s.home);
    expect(await status(readChessRoom(s.env, s.get(s.home)))).toEqual([401, "INVALID_TOKEN"]);
    expect((await readChessRoom(s.env, s.get(body.token))).status).toBe(200);
    expect((await readChessRoom(s.env, s.get(s.away))).status).toBe(200); // the rival's seat is untouched
    // Taking it again replaces that one too.
    const again = await answerOf(seatAs(s.env, s.code, "Ana", { take: true }));
    expect(await status(readChessRoom(s.env, s.get(body.token)))).toEqual([401, "INVALID_TOKEN"]);
    expect((await readChessRoom(s.env, s.get(again.token))).status).toBe(200);
  });

  it("finds nothing for somebody who is not in the room, or a room that is not there", async () => {
    const s = await pair();
    expect(await answerOf(seatAs(s.env, s.code, "Eva"))).toEqual({ seat: null });
    expect(await status(seatAs(s.env, s.code, "Eva", { take: true }))).toEqual([404, "SEAT_NOT_FOUND"]);
    for (const code of ["ZZZZZZ", "not a code"]) {
      expect(await answerOf(seatAs(s.env, code, "Ana"))).toEqual({ seat: null });
      expect(await status(seatAs(s.env, code, "Ana", { take: true }))).toEqual([404, "SEAT_NOT_FOUND"]);
    }
    for (const token of [s.home, s.away]) expect((await readChessRoom(s.env, s.get(token))).status).toBe(200);
  });

  it("never matches by a name another account may also carry", async () => {
    const s = await pair();
    const shared: ChessHttpEnv = {
      ...s.env,
      player: async (header) => {
        const account = await testPlayers(header);
        return account.status === "player" ? { ...account, nameMayBeShared: true as const } : account;
      },
    };
    expect(await answerOf(seatAs(shared, s.code, "Ana"))).toEqual({ seat: null });
    expect(await status(seatAs(shared, s.code, "Ana", { take: true }))).toEqual([404, "SEAT_NOT_FOUND"]);
    expect((await readChessRoom(s.env, s.get(s.home))).status).toBe(200);
    // Negative control: the same account without that doubt does hold the seat.
    expect(await answerOf(seatAs(s.env, s.code, "Ana"))).toEqual({ seat: { side: "HOME" } });
  });
});
