import { afterEach, describe, expect, it, vi } from "vitest";

import * as joinModule from "../app/api/cruza/rooms/[code]/join/route";
import * as previewModule from "../app/api/cruza/rooms/[code]/route";
import * as createModule from "../app/api/cruza/rooms/route";
import * as playModule from "../app/api/cruza/room/play/route";
import * as rematchModule from "../app/api/cruza/room/rematch/route";
import * as resignModule from "../app/api/cruza/room/resign/route";
import * as readModule from "../app/api/cruza/room/route";
import { InMemoryCruzaRepository } from "../lib/cruza/db/inMemoryCruzaRepository";
import {
  CRUZA_TOKEN_HEADER,
  createCruzaRoom,
  joinCruzaRoom,
  playCruzaTurn,
  previewCruzaRoom,
  readCruzaRoom,
  requestCruzaRematch,
  resignCruzaMatch,
  type CruzaHttpEnv,
} from "../lib/cruza/http/handlers";
import { CruzaService } from "../lib/cruza/service";
import { resolveRoom } from "../lib/rooms/resolveRoom";
import { InMemoryRoomRepository, InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { samplePuzzles } from "./helpers/cruzaSamplePuzzles";
import { signedAs, testPlayers } from "./helpers/players";

function setup(puzzles = samplePuzzles()) {
  const registry = new InMemoryRoomStore();
  const clock = { now: Date.UTC(2030, 0, 1) };
  // random() is 0: HOME starts, the first puzzle is picked and hands draw the first letter.
  const repo = new InMemoryCruzaRepository(registry, { now: () => clock.now, random: () => 0, puzzles });
  const env: CruzaHttpEnv = { service: new CruzaService({ repo, random: () => 0 }), player: testPlayers, logError: () => {} };
  const post = (body: unknown, token?: string) =>
    new Request("http://cruza.test", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...signedAs(body), ...(token ? { [CRUZA_TOKEN_HEADER]: token } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const get = (token?: string) =>
    new Request("http://cruza.test", { headers: token ? { [CRUZA_TOKEN_HEADER]: token } : {} });
  return { registry, clock, env, post, get, puzzles };
}

async function pair() {
  const s = setup();
  const home = await (await createCruzaRoom(s.env, s.post({ displayName: "Ana", turnSeconds: 60 }))).json();
  const code = home.state.code as string;
  const away = await (await joinCruzaRoom(s.env, s.post({ displayName: "Luis" }), code)).json();
  return { ...s, code, home: home.token as string, away: away.token as string };
}

async function status(response: Promise<Response>) {
  const r = await response;
  return [r.status, (await r.json()).error];
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("cruza routes", () => {
  it("the shared entry code leads to the cruza room", async () => {
    const { registry, code } = await pair();
    const resolved = await resolveRoom(
      { rooms: new InMemoryRoomRepository(registry), sessions: {} as never, poker: {} as never },
      code
    );
    expect(resolved.runtimeType).toBe("CRUZA_ROOM");
  });

  it("plays a turn and never sends an answer, a token or the rival's hand", async () => {
    const s = await pair();
    s.clock.now += 3_000;
    const response = await playCruzaTurn(
      s.env,
      s.post({ matchNumber: 1, turnNumber: 1, letters: [{ cell: 5, letter: "J" }, { cell: 0, letter: "L" }] }, s.home)
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.text();
    const state = JSON.parse(body).state;
    expect(state).toMatchObject({ you: "HOME", status: "PLAYING" });
    expect(state.match).toMatchObject({ turn: "AWAY", turnNumber: 2, scores: { HOME: 1, AWAY: 0 }, rivalHand: 2 });
    expect(state.match.last).toEqual({ side: "HOME", cells: [5], words: [], wrong: 1, points: 1, missed: false });
    expect(state.match.cells.filter((c: { letter: string | null }) => c.letter)).toHaveLength(1);
    expect(body).not.toContain(s.home);
    expect(body).not.toContain(s.away);
    expect(body).not.toMatch(/token|hash|answer|racks|history|puzzle|OJO|SOL|OSO/i);
    const rival = await (await readCruzaRoom(s.env, s.get(s.away))).json();
    expect(rival.state.match.hand).toBe("SS");
  });

  it("only the token says who is playing, and bad input is named", async () => {
    const s = await pair();
    const play = (body: Record<string, unknown>, token = s.home) => status(playCruzaTurn(s.env, s.post(body, token)));
    const turn = { matchNumber: 1, turnNumber: 1, letters: [] as unknown };
    expect(await play(turn)).toEqual([409, "NOT_YOUR_TURN"]); // the opening pause
    s.clock.now += 3_000;
    expect(await status(readCruzaRoom(s.env, s.get()))).toEqual([401, "INVALID_TOKEN"]);
    expect(await status(readCruzaRoom(s.env, s.get("inventado")))).toEqual([401, "INVALID_TOKEN"]);
    expect(await status(playCruzaTurn(s.env, s.post("{", s.home)))).toEqual([400, "INVALID_BODY"]);
    expect(await play({ ...turn, matchNumber: undefined })).toEqual([409, "STALE_MATCH"]);
    expect(await play({ ...turn, turnNumber: 7 })).toEqual([409, "STALE_TURN"]);
    expect(await play(turn, s.away)).toEqual([409, "NOT_YOUR_TURN"]);
    for (const letters of [undefined, "J", [{ cell: 5 }], [{ cell: "5", letter: "J" }], [{ cell: 5, letter: "JO" }], [{ cell: 5, letter: "j" }], [{ cell: 0, letter: "S" }], [null]]) {
      expect(await play({ ...turn, letters })).toEqual([400, "INVALID_LETTERS"]);
    }
    expect(await status(requestCruzaRematch(s.env, s.post({ matchNumber: 1 }, s.home)))).toEqual([409, "MATCH_IN_PROGRESS"]);
    expect(await status(createCruzaRoom(s.env, s.post({ displayName: "  ", turnSeconds: 60 })))).toEqual([400, "INVALID_NAME"]);
    for (const turnSeconds of [undefined, 30, "60", 600]) {
      expect(await status(createCruzaRoom(s.env, s.post({ displayName: "Eva", turnSeconds })))).toEqual([400, "INVALID_TIME"]);
    }
    expect(await status(joinCruzaRoom(s.env, s.post({ displayName: "Eva" }), s.code))).toEqual([409, "ROOM_FULL"]);
    expect(await status(previewCruzaRoom(s.env, "NOPE1"))).toEqual([404, "ROOM_NOT_FOUND"]);
  });

  it("resigns and plays again on another crossword, the other one starting", async () => {
    const s = await pair();
    expect(await (await previewCruzaRoom(s.env, s.code)).json()).toEqual({ challenger: "Ana", open: false, turnSeconds: 60 });
    let body = await (await resignCruzaMatch(s.env, s.post({ matchNumber: 1 }, s.home))).json();
    expect(body.state.match).toMatchObject({ title: "Muestra uno", winner: "AWAY", endReason: "RESIGN" });
    await requestCruzaRematch(s.env, s.post({ matchNumber: 1 }, s.home));
    body = await (await requestCruzaRematch(s.env, s.post({ matchNumber: 1 }, s.away))).json();
    expect(body.state.match).toMatchObject({ number: 2, title: "Muestra dos", turn: "AWAY", status: "PLAYING" });
  });

  it("says so when no crossword is loaded, before making a room", async () => {
    const s = setup([] as never);
    expect(await status(createCruzaRoom(s.env, s.post({ displayName: "Ana", turnSeconds: 60 })))).toEqual([503, "NO_PUZZLES"]);
  });

  it("every route is wired, never cached, and refuses to run without its server settings", async () => {
    expect(readModule.dynamic).toBe("force-dynamic");
    expect(previewModule.dynamic).toBe("force-dynamic");
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const request = () => new Request("http://cruza.test", { method: "POST", body: "{}" });
    const responses = [
      await createModule.POST(request()),
      await previewModule.GET(request(), { params: { code: "A" } }),
      await joinModule.POST(request(), { params: { code: "A" } }),
      await readModule.GET(request()),
      await playModule.POST(request()),
      await resignModule.POST(request()),
      await rematchModule.POST(request()),
    ];
    for (const response of responses) expect(response.status).toBe(500);
  });
});
