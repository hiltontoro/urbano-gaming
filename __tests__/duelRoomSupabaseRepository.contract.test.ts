import { randomUUID } from "node:crypto";

import { loadEnv } from "vite";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it, vi } from "vitest";

import { GET as categoriesRoute } from "../app/api/duel/categories/route";
import { POST as answerRoute } from "../app/api/duel/room/answer/route";
import { POST as confirmRoute } from "../app/api/duel/room/confirm/route";
import { POST as rematchRoute } from "../app/api/duel/room/rematch/route";
import { POST as reportRoute } from "../app/api/duel/room/report/route";
import { GET as readRoute } from "../app/api/duel/room/route";
import { POST as joinRoute } from "../app/api/duel/rooms/[code]/join/route";
import { POST as createRoute } from "../app/api/duel/rooms/route";
import { MATH_CATEGORY_KEY } from "../lib/duel/categories";
import { loadQuestions } from "../lib/duel/db/loadQuestions";
import { SupabaseDuelRepository } from "../lib/duel/db/supabaseDuelRepository";
import { DUEL_TOKEN_HEADER } from "../lib/duel/http/handlers";
import { MATH_FIXTURE } from "../lib/duel/mathRounds";
import { SupabasePokerRepository } from "../lib/gaming/poker/db/supabasePokerRepository";
import { SupabaseRoomRepository } from "../lib/rooms/db/supabaseRoomRepository";
import { resolveRoom } from "../lib/rooms/resolveRoom";
import { SupabaseSessionRepository } from "../lib/session/db/supabaseSessionRepository";
import { evaluateStatement, suddenDeathForm } from "./helpers/duelMathStatements";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { describeDuelRepositoryContract, duelCode, liveRoundOf, seatKeys } from "./helpers/duelRoomRepositoryContract";
import { fictitiousImageQuestions, fictitiousQuestions } from "./helpers/duelRoomMemory";
import { signedAs, testPlayers } from "./helpers/players";

// Creating and joining ask for an account. These tests exercise the routes against the database, not the sign-in,
// which has its own tests (playRequiresAccount): the accounts here are stand-ins.
vi.mock("../lib/gaming/playerAccount", async (original) => ({
  ...(await original<typeof import("../lib/gaming/playerAccount")>()),
  supabasePlayerResolver: () => testPlayers,
}));

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) {
  throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for contract tests.");
}

// A match is many round trips.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const repo = new SupabaseDuelRepository(supabaseUrl, serviceKey);
const rooms = new SupabaseRoomRepository(supabaseUrl, serviceKey);

const roomCodes: string[] = [];
const categories: string[] = [];
const sessionIds: string[] = [];
const promptsToDelete: string[] = [];

/** Remembers every code it is asked to create, so the rooms can be removed afterwards. */
const recordingRepo = new Proxy(repo, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver);
    if (typeof value !== "function") return value;
    if (prop === "createRoom") {
      return (input: Parameters<SupabaseDuelRepository["createRoom"]>[0]) => {
        roomCodes.push(input.roomCode);
        return target.createRoom(input);
      };
    }
    return value.bind(target);
  },
}) as SupabaseDuelRepository;

function ok<T extends { error: unknown }>(result: T): T {
  if (result.error) throw result.error;
  return result;
}

const freshCategory = () => `t_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

async function seed(category: string, count: number, pictures = false): Promise<void> {
  const questions = pictures ? fictitiousImageQuestions(category, count) : fictitiousQuestions(category, count);
  const rows = questions.map((q) => ({
    category: q.category,
    prompt: q.prompt,
    options: q.options,
    correct_index: q.correctIndex,
    image: "image" in q ? (q.image as string) : null,
  }));
  ok(await admin.from("duel_questions").insert(rows));
}

async function seedCategory(count: number): Promise<string> {
  const category = freshCategory();
  categories.push(category);
  await seed(category, count);
  return category;
}

async function seedImageCategory(count: number): Promise<string> {
  const category = freshCategory();
  categories.push(category);
  await seed(category, count, true);
  return category;
}

/** Moves everything the room remembers `ms` into the past: for that room, `ms` has gone by. */
async function elapse(roomId: string, ms: number): Promise<void> {
  const back = (value: string | null) => (value === null ? null : new Date(Date.parse(value) - ms).toISOString());
  const rounds = ok(
    await admin.from("duel_room_rounds").select("round_id, opens_at, closes_at, resolved_at").eq("duel_room_id", roomId)
  ).data!;
  const answers = rounds.length
    ? ok(
        await admin
          .from("duel_room_answers")
          .select("round_id, side, answered_at")
          .in("round_id", rounds.map((r) => r.round_id))
      ).data!
    : [];
  const room = ok(await admin.from("duel_rooms").select("last_activity_at").eq("duel_room_id", roomId).single()).data!;
  await Promise.all([
    ...rounds.map(async (r) =>
      ok(
        await admin
          .from("duel_room_rounds")
          .update({ opens_at: back(r.opens_at), closes_at: back(r.closes_at), resolved_at: back(r.resolved_at) })
          .eq("round_id", r.round_id)
      )
    ),
    ...answers.map(async (a) =>
      ok(
        await admin
          .from("duel_room_answers")
          .update({ answered_at: back(a.answered_at) })
          .eq("round_id", a.round_id)
          .eq("side", a.side)
      )
    ),
    (async () =>
      ok(
        await admin.from("duel_rooms").update({ last_activity_at: back(room.last_activity_at) }).eq("duel_room_id", roomId)
      ))(),
  ]);
}

async function issueSessionCode(code: string): Promise<void> {
  const sessionId = randomUUID();
  const now = new Date().toISOString();
  ok(
    await admin.rpc("create_session_atomically", {
      p_session_id: sessionId,
      p_room_code: code,
      p_host_token: `duel-room-contract-${randomUUID()}`,
      p_state: "LOBBY_OPEN",
      p_state_version: 1,
      p_pause_reason: null,
      p_created_at: now,
      p_updated_at: now,
      p_event_type: "SESSION_CREATED",
      p_event_payload: {},
      p_predecessor_session_id: null,
    })
  );
  sessionIds.push(sessionId);
}

afterAll(async () => {
  if (roomCodes.length > 0) {
    const mine = (await admin.from("duel_rooms").select("duel_room_id").in("room_code", roomCodes)).data ?? [];
    const ids = mine.map((r) => r.duel_room_id as string);
    if (ids.length > 0) {
      ok(await admin.from("duel_question_reports").delete().in("duel_room_id", ids));
      // Players, matches, rounds, answers and the registry rows go with the room.
      ok(await admin.from("duel_rooms").delete().in("duel_room_id", ids));
    }
  }
  if (categories.length > 0) ok(await admin.from("duel_questions").delete().in("category", categories));
  if (promptsToDelete.length > 0) ok(await admin.from("duel_questions").delete().in("prompt", promptsToDelete));
  if (sessionIds.length > 0) {
    ok(await admin.from("rooms").delete().in("session_id", sessionIds));
    ok(await admin.from("session_events").delete().in("session_id", sessionIds));
    ok(await admin.from("sessions").delete().in("session_id", sessionIds));
  }
});

describeDuelRepositoryContract("Supabase", () => ({
  repo: recordingRepo,
  seedCategory,
  seedImageCategory,
  elapse,
  async registryLookup(code) {
    const row = await rooms.findByRoomCode(code);
    return row ? { runtimeType: row.runtimeType, runtimeId: row.runtimeId } : null;
  },
  occupyCode: issueSessionCode,
  async reportCount(roomId) {
    const result = ok(
      await admin.from("duel_question_reports").select("report_id", { count: "exact", head: true }).eq("duel_room_id", roomId)
    );
    return result.count ?? 0;
  },
}));

// ---------------------------------------------------------------------------
// What only the database can promise.
// ---------------------------------------------------------------------------

async function playingRoom() {
  const category = await seedCategory(12);
  const roomId = randomUUID();
  const roomCode = duelCode();
  const home = seatKeys();
  const away = seatKeys();
  await recordingRepo.createRoom({ roomId, roomCode, category, questionCount: 5, displayName: "Local", tokenHash: home.tokenHash });
  await repo.joinRoom({ roomCode, displayName: "Visita", tokenHash: away.tokenHash });
  await repo.confirm(roomId, "HOME");
  await repo.confirm(roomId, "AWAY");
  const round = liveRoundOf(await repo.readRoom(roomId));
  const match = ok(await admin.from("duel_room_matches").select("match_id").eq("duel_room_id", roomId).single()).data!;
  return { roomId, roomCode, category, home, away, round, matchId: match.match_id as string };
}

describe("duel room storage backstops (constraints under the rules)", () => {
  it("refuses a third seat, a repeated seat, a repeated name and a second answer", async () => {
    const { roomId, round } = await playingRoom();
    const player = (side: string, name: string) =>
      admin.from("duel_room_players").insert({
        duel_room_id: roomId,
        side,
        display_name: name,
        display_name_key: name.toLowerCase(),
        token_hash: seatKeys().tokenHash,
      });
    expect((await player("THIRD", "Otra")).error?.code).toBe("23514");
    expect((await player("AWAY", "Otra")).error?.code).toBe("23505");
    ok(await admin.from("duel_room_players").delete().eq("duel_room_id", roomId).eq("side", "AWAY"));
    expect((await player("AWAY", "Local")).error?.code).toBe("23505");

    const answer = { round_id: round.id, side: "HOME", answer: 1, is_correct: false, answered_at: new Date().toISOString() };
    ok(await admin.from("duel_room_answers").insert(answer));
    expect((await admin.from("duel_room_answers").insert({ ...answer, answer: 2 })).error?.code).toBe("23505");
  });

  it("keeps the bank to four texts and a correct one among them", async () => {
    const category = freshCategory();
    categories.push(category);
    const base = { category, prompt: "Pregunta inventada de forma", options: ["a", "b", "c", "d"], correct_index: 0 };
    const refused = async (patch: Record<string, unknown>) =>
      (await admin.from("duel_questions").insert({ ...base, ...patch })).error?.code;
    expect(await refused({ options: ["a", "b", "c"] })).toBe("23514");
    expect(await refused({ options: ["a", "b", "c", 4] })).toBe("23514");
    expect(await refused({ options: { a: 1 } })).toBe("23514");
    expect(await refused({ correct_index: 4 })).toBe("23514");
    expect(await refused({ category: "Con Espacios" })).toBe("23514");
    ok(await admin.from("duel_questions").insert(base));
    expect((await admin.from("duel_questions").insert(base)).error?.code).toBe("23505");
  });

  it("keeps a room to 5, 10, 15 or 20 questions, whoever writes to the table", async () => {
    const { roomId } = await playingRoom();
    for (const count of [0, 4, 7, 11, 16, 25]) {
      const update = await admin.from("duel_rooms").update({ question_count: count }).eq("duel_room_id", roomId);
      expect(update.error?.code, String(count)).toBe("23514");
      const insert = await admin
        .from("duel_rooms")
        .insert({ room_code: duelCode(), category: MATH_CATEGORY_KEY, question_count: count });
      expect(insert.error?.code, String(count)).toBe("23514");
    }
    for (const count of [10, 15, 20]) {
      ok(await admin.from("duel_rooms").update({ question_count: count }).eq("duel_room_id", roomId));
      expect((await repo.readRoom(roomId)).room.questionCount).toBe(count);
    }
  });

  it("keeps a picture to an opaque file name, in the bank and in a round", async () => {
    const category = freshCategory();
    categories.push(category);
    const base = { category, options: ["a", "b", "c", "d"], correct_index: 0 };
    const refused = [
      "hn.svg", "toyota.svg", "honduras.svg", "abcdefgh.svg", "a1b2.svg", `${"a1".repeat(33)}.svg`,
      "A1B2C3D4.svg", "a1b2-c3d4.svg", "a1b2c3d4.jpg", "a1b2c3d4.SVG", "a1b2c3d4", "../a1b2c3d4.svg",
      "img/a1b2c3d4.svg", "/duel/img/a1b2c3d4.svg", "https://example.test/a1b2c3d4.svg", "a1b2c3d4.svg?x=1",
      "a1b2c3d4.svg\n", "a1b2c3d4.svg.exe", "",
    ];
    for (const image of refused) {
      const insert = await admin.from("duel_questions").insert({ ...base, prompt: `Inventada ${image}`, image });
      expect(insert.error?.code, JSON.stringify(image)).toBe("23514");
    }
    for (const image of ["a1b2c3d4.svg", "0f9e8d7c6b5a.png", "figura0001.webp", null]) {
      ok(await admin.from("duel_questions").insert({ ...base, prompt: "Inventada con figura", image }));
    }

    const { matchId, round } = await playingRoom();
    const opens = new Date();
    const stored = {
      match_id: matchId,
      duel_room_id: (await admin.from("duel_room_matches").select("duel_room_id").eq("match_id", matchId).single()).data!
        .duel_room_id as string,
      number: 9,
      phase: "STANDARD",
      answer_type: "CHOICE",
      question_id: round.questionId,
      prompt: "Inventada",
      options: ["a", "b", "c", "d"],
      correct_answer: 0,
      opens_at: opens.toISOString(),
      closes_at: new Date(opens.getTime() + 15_000).toISOString(),
      resolved_at: opens.toISOString(),
    };
    for (const image of ["hn.svg", "../a1b2c3d4.svg"]) {
      expect((await admin.from("duel_room_rounds").insert({ ...stored, image })).error?.code, image).toBe("23514");
    }
    const numeric = { ...stored, answer_type: "NUMBER", question_id: null, options: null };
    expect((await admin.from("duel_room_rounds").insert({ ...numeric, image: "a1b2c3d4.svg" })).error?.code).toBe("23514");
    ok(await admin.from("duel_room_rounds").insert({ ...stored, image: "a1b2c3d4.svg" }));
  });

  it("keeps a room code pointing at exactly one runtime", async () => {
    const { roomId } = await playingRoom();
    const code = duelCode();
    await issueSessionCode(code);
    const both = await admin.from("rooms").update({ duel_room_id: roomId }).eq("room_code", code);
    expect(both.error?.code).toBe("23514");
  });

  it("admits a numeric round with no options and no bank question, answered as a number, with the same tables", async () => {
    // The shape the generated arithmetic uses, written by hand here.
    const { roomId, matchId, round } = await playingRoom();
    const opens = new Date(Date.now() - 1_000);
    const numeric = {
      match_id: matchId,
      duel_room_id: roomId,
      number: 1,
      phase: "STANDARD",
      answer_type: "NUMBER",
      question_id: null,
      prompt: "7 x 13",
      options: null,
      correct_answer: 91,
      opens_at: opens.toISOString(),
      closes_at: new Date(opens.getTime() + 15_000).toISOString(),
    };
    expect((await admin.from("duel_room_rounds").insert({ ...numeric, number: 9, options: ["91"] })).error?.code).toBe(
      "23514"
    );
    ok(await admin.from("duel_room_rounds").delete().eq("round_id", round.id));
    const inserted = ok(await admin.from("duel_room_rounds").insert(numeric).select("round_id").single()).data!;

    await repo.submitAnswer(roomId, "HOME", inserted.round_id as string, 91);
    await repo.submitAnswer(roomId, "AWAY", inserted.round_id as string, -91);
    const { room } = await repo.readRoom(roomId);
    expect(room.match!.score).toEqual({ HOME: 1, AWAY: 0 });
    expect(room.match!.rounds[0]).toMatchObject({ answerType: "NUMBER", options: null, correctAnswer: 91, questionId: null });
    await expect(repo.reportQuestion(roomId, "HOME", inserted.round_id as string)).rejects.toMatchObject({
      code: "NOT_REPORTABLE",
    });
  });

  it("keeps the mix and the arithmetic out of the bank, and a numeric round free of any bank question", async () => {
    const base = { prompt: "Pregunta inventada reservada", options: ["a", "b", "c", "d"], correct_index: 0 };
    for (const reserved of ["sorprendeme", MATH_CATEGORY_KEY]) {
      expect((await admin.from("duel_questions").insert({ ...base, category: reserved })).error?.code, reserved).toBe("23514");
    }

    const { roomId, matchId, round } = await playingRoom();
    const opens = new Date(Date.now() - 1_000);
    const numeric = {
      match_id: matchId,
      duel_room_id: roomId,
      number: 9,
      phase: "STANDARD",
      answer_type: "NUMBER",
      question_id: round.questionId,
      prompt: "7 × 13",
      options: null,
      correct_answer: 91,
      opens_at: opens.toISOString(),
      closes_at: new Date(opens.getTime() + 15_000).toISOString(),
    };
    expect((await admin.from("duel_room_rounds").insert(numeric)).error?.code).toBe("23514");
  });

  it("generates in the database the operations the hosted Math Duel asks, each with the answer it gives", async () => {
    const fixture = ok(await admin.rpc("duel_math_fixture")).data as Array<{ prompt: string; answer: number }>;
    expect(fixture).toEqual(MATH_FIXTURE.map(({ prompt, answer }) => ({ prompt, answer })));

    const seen = new Set<string>();
    const sample = async (): Promise<void> => {
      const [row] = ok(await admin.rpc("duel_math_sudden_death")).data as Array<{ prompt: string; answer: number }>;
      const form = suddenDeathForm(row.prompt);
      expect(form, row.prompt).not.toBeNull();
      expect(evaluateStatement(row.prompt), row.prompt).toBe(row.answer);
      seen.add(form!);
    };
    for (let batch = 0; batch < 10; batch++) await Promise.all(Array.from({ length: 40 }, sample));
    expect(seen.size).toBe(5);
  });

  it("voids rather than hangs when the bank runs out of active questions mid-match", async () => {
    const { roomId, category, round } = await playingRoom();
    ok(await admin.from("duel_questions").update({ active: false }).eq("category", category));
    await elapse(roomId, round.opensAt - Date.now() + 500);
    await repo.submitAnswer(roomId, "HOME", round.id, 0);
    await repo.submitAnswer(roomId, "AWAY", round.id, 0);
    const { room } = await repo.readRoom(roomId);
    expect(room.match).toMatchObject({ status: "VOIDED", winner: null });
  });

  it("keeps a report when its room's content is erased", async () => {
    const { roomId, round } = await playingRoom();
    await elapse(roomId, round.opensAt - Date.now() + 500);
    await repo.reportQuestion(roomId, "AWAY", round.id);
    await elapse(roomId, 25 * 60 * 60 * 1000);
    await repo.purgeIdleRooms();
    const reports = ok(await admin.from("duel_question_reports").select("question_id, side").eq("duel_room_id", roomId)).data!;
    expect(reports).toEqual([{ question_id: round.questionId, side: "AWAY" }]);
    for (const table of ["duel_room_players", "duel_room_matches", "duel_room_rounds"]) {
      const left = ok(await admin.from(table).select("duel_room_id").eq("duel_room_id", roomId)).data!;
      expect(left, table).toEqual([]);
    }
    const bare = ok(await admin.from("duel_rooms").select("status, closed_at").eq("duel_room_id", roomId).single()).data!;
    expect(bare.status).toBe("CLOSED");
    expect(bare.closed_at).not.toBeNull();
  });

  it("counts more questions than one REST page holds", async () => {
    const category = await seedCategory(1_100);
    expect((await repo.activeQuestionCounts()).get(category)).toBe(1_100);
  });
});

describe("the room registry", () => {
  it("resolves a duel code as DUEL_ROOM", async () => {
    const { roomId, roomCode } = await playingRoom();
    const resolved = await resolveRoom(
      {
        rooms,
        sessions: new SupabaseSessionRepository(supabaseUrl, serviceKey),
        poker: new SupabasePokerRepository(supabaseUrl, serviceKey),
      },
      roomCode
    );
    expect(resolved).toEqual({ roomCode, runtimeType: "DUEL_ROOM", runtimeId: roomId });
  });
});

describe("loading the bank", () => {
  it("adds and replaces a question, keeping the id and whether it was switched off", async () => {
    const category = freshCategory();
    categories.push(category);
    const first = {
      category, prompt: "Pregunta inventada de carga", options: ["a", "b", "c", "d"], correct_index: 0, image: null,
    };
    await loadQuestions(admin, [first]);
    const read = async () =>
      ok(await admin.from("duel_questions").select("question_id, options, correct_index, active").eq("category", category))
        .data!;
    const [before] = await read();
    expect(before.active).toBe(true);
    ok(await admin.from("duel_questions").update({ active: false }).eq("question_id", before.question_id));

    await loadQuestions(admin, [
      { ...first, options: ["e", "f", "g", "h"], correct_index: 3 },
      { ...first, prompt: "Otra pregunta inventada de carga" },
    ]);
    const after = await read();
    expect(after).toHaveLength(2);
    expect(after.find((q) => q.question_id === before.question_id)).toMatchObject({
      options: ["e", "f", "g", "h"],
      correct_index: 3,
      active: false,
    });
  });
});

describe("telling questions apart", () => {
  it("is by category, words and picture: the same words with another picture are another question", async () => {
    const category = freshCategory();
    categories.push(category);
    const base = { category, prompt: "¿De qué figura se trata?", options: ["a", "b", "c", "d"], correct_index: 0 };
    const stored = async () =>
      ok(await admin.from("duel_questions").select("image, correct_index").eq("category", category).order("image")).data!;

    const entries = [{ ...base, image: "figura0001.svg" }, { ...base, image: "figura0002.svg" }, { ...base, image: null }];
    await loadQuestions(admin, entries);
    await loadQuestions(admin, entries.map((q) => ({ ...q, correct_index: 2 })));
    // Loading again replaces each of the three; none is added, the one without a picture included.
    expect(await stored()).toEqual([
      { image: "figura0001.svg", correct_index: 2 },
      { image: "figura0002.svg", correct_index: 2 },
      { image: null, correct_index: 2 },
    ]);
    for (const image of ["figura0001.svg", null]) {
      expect((await admin.from("duel_questions").insert({ ...base, image })).error?.code, String(image)).toBe("23505");
    }
  });
});

describe("the arithmetic through the routes against the database", () => {
  const request = (method: "GET" | "POST", token?: string, body?: unknown) =>
    new Request("http://localhost/api/duel", {
      method,
      headers: { "content-type": "application/json", ...signedAs(body), ...(token ? { [DUEL_TOKEN_HEADER]: token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (response: Response) => ({ status: response.status, body: (await response.json()) as any });

  it("is listed whatever the bank holds, and a typed number is scored", async () => {
    vi.stubEnv("SUPABASE_URL", supabaseUrl);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    try {
      const listed = await json(await categoriesRoute());
      expect(listed.body.categories).toContainEqual({ key: "matematicas", label: "Matemáticas" });

      const created = await json(await createRoute(request("POST", undefined, { displayName: "Ana", category: "matematicas" })));
      expect(created.status).toBe(201);
      const code = created.body.state.code as string;
      roomCodes.push(code);
      const joined = await json(
        await joinRoute(request("POST", undefined, { displayName: "Luis" }), { params: { code } })
      );
      const home = created.body.token as string;
      const away = joined.body.token as string;
      await confirmRoute(request("POST", home));
      const started = await json(await confirmRoute(request("POST", away)));
      expect(started.body.state.match.category).toEqual({ key: "matematicas", label: "Matemáticas" });

      const roomId = (await rooms.findByRoomCode(code))!.runtimeId;
      await elapse(roomId, started.body.state.match.round.opensAt - started.body.state.serverNow + 100);
      const open = (await json(await readRoute(request("GET", home)))).body.state.match.round;
      expect(open).toMatchObject({ state: "OPEN", answerType: "NUMBER", options: null, yourAnswer: null });
      // Before the round is over the view holds the operation and nothing of its answer.
      expect(Object.keys(open).sort()).toEqual(
        ["answerType", "closesAt", "id", "image", "number", "opensAt", "options", "phase", "prompt", "state", "yourAnswer"]
      );
      const right = evaluateStatement(open.prompt);

      // What is not a whole number that fits is refused before it reaches the database.
      for (const answer of [1.5, "84", null, 2_147_483_648, -2_147_483_649, 1e21]) {
        expect(await json(await answerRoute(request("POST", home, { roundId: open.id, answer }))), String(answer)).toEqual({
          status: 400,
          body: { error: "INVALID_ANSWER" },
        });
      }
      expect((await json(await answerRoute(request("POST", home, { roundId: open.id, answer: right })))).status).toBe(200);
      const resolved = await json(await answerRoute(request("POST", away, { roundId: open.id, answer: right + 1 })));
      expect(resolved.body.state.match.resolved[0]).toMatchObject({
        answerType: "NUMBER",
        prompt: open.prompt,
        options: null,
        correctAnswer: right,
        answers: { HOME: { value: right, correct: true }, AWAY: { value: right + 1, correct: false } },
      });
      expect(await json(await reportRoute(request("POST", home, { roundId: open.id })))).toEqual({
        status: 409,
        body: { error: "NOT_REPORTABLE" },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the routes against the database", () => {
  const request = (method: string, token?: string, body?: unknown) =>
    new Request("http://localhost/api/duel", {
      method,
      headers: { ...signedAs(body), ...(token ? { [DUEL_TOKEN_HEADER]: token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (response: Response) => ({ status: response.status, body: (await response.json()) as any });

  it("plays ten questions with pictures, the picture arriving with its words and the answer only afterwards", async () => {
    vi.stubEnv("SUPABASE_URL", supabaseUrl);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    try {
      const prompt = `¿Qué figura es? ${randomUUID()}`;
      promptsToDelete.push(prompt);
      await loadQuestions(
        admin,
        fictitiousImageQuestions("banderas", 10).map((q) => ({
          category: q.category,
          prompt,
          options: q.options,
          correct_index: 0,
          image: q.image,
        }))
      );
      expect((await json(await categoriesRoute())).body.categories).toContainEqual({ key: "banderas", label: "Banderas" });

      for (const questionCount of [7, "10", null]) {
        expect(
          await json(await createRoute(request("POST", undefined, { displayName: "Ana", category: "banderas", questionCount })))
        ).toEqual({ status: 400, body: { error: "INVALID_QUESTION_COUNT" } });
      }
      const created = await json(
        await createRoute(request("POST", undefined, { displayName: "Ana", category: "banderas", questionCount: 10 }))
      );
      expect(created.status).toBe(201);
      expect(created.body.state.questionCount).toBe(10);
      const code = created.body.state.code as string;
      roomCodes.push(code);
      expect((await repo.previewRoom(code)).questionCount).toBe(10);
      const joined = await json(await joinRoute(request("POST", undefined, { displayName: "Luis" }), { params: { code } }));
      const home = created.body.token as string;
      const away = joined.body.token as string;
      await confirmRoute(request("POST", home));
      const started = await json(await confirmRoute(request("POST", away)));
      expect(started.body.state.match.round).not.toHaveProperty("image");

      const roomId = (await rooms.findByRoomCode(code))!.runtimeId;
      await elapse(roomId, started.body.state.match.round.opensAt - started.body.state.serverNow + 100);
      const body = await (await readRoute(request("GET", home))).text();
      const open = JSON.parse(body).state.match.round;
      expect(open).toMatchObject({ state: "OPEN", prompt, image: expect.stringMatching(/^figura\d{4}\.svg$/) });
      expect(body).not.toMatch(/correct/i);

      await answerRoute(request("POST", home, { roundId: open.id, answer: 0 }));
      const resolved = await json(await answerRoute(request("POST", away, { roundId: open.id, answer: 1 })));
      const [first] = resolved.body.state.match.resolved;
      expect(first.image).toBe(open.image);
      expect(first.options[first.correctAnswer]).toBe(`Cierta ${Number(open.image.slice(6, 10))}`);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("plays from the category list to a first resolved round", async () => {
    vi.stubEnv("SUPABASE_URL", supabaseUrl);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
    try {
      // A real category key, with invented questions that are removed afterwards.
      const questions = fictitiousQuestions("tecnologia", 10).map((q) => ({
        category: q.category,
        prompt: `${q.prompt} ${randomUUID()}`,
        options: q.options,
        correct_index: 0,
        image: null,
      }));
      promptsToDelete.push(...questions.map((q) => q.prompt));
      await loadQuestions(admin, questions);

      const listed = await json(await categoriesRoute());
      expect(listed.status).toBe(200);
      expect(listed.body.categories).toContainEqual({ key: "tecnologia", label: "Tecnología" });

      const created = await json(await createRoute(request("POST", undefined, { displayName: "Ana", category: "tecnologia" })));
      expect(created.status).toBe(201);
      const code = created.body.state.code as string;
      roomCodes.push(code);
      const joined = await json(
        await joinRoute(request("POST", undefined, { displayName: "Luis" }), { params: { code: code.toLowerCase() } })
      );
      expect(joined.status).toBe(201);
      const home = created.body.token as string;
      const away = joined.body.token as string;

      expect((await json(await confirmRoute(request("POST", home)))).status).toBe(200);
      const started = await json(await confirmRoute(request("POST", away)));
      expect(started.body.state.match.round).toEqual({
        state: "PENDING",
        number: 1,
        phase: "STANDARD",
        opensAt: expect.any(Number),
        closesAt: expect.any(Number),
      });

      const roomId = (await rooms.findByRoomCode(code))!.runtimeId;
      await elapse(roomId, started.body.state.match.round.opensAt - started.body.state.serverNow + 100);
      const open = (await json(await readRoute(request("GET", home)))).body.state.match.round;
      expect(open.state).toBe("OPEN");
      expect(open.options).toHaveLength(4);

      const mine = await json(await answerRoute(request("POST", home, { roundId: open.id, answer: 0 })));
      expect(mine.status).toBe(200);
      expect(mine.body.state.match.round.yourAnswer).toBe(0);
      const rival = (await json(await readRoute(request("GET", away)))).body.state.match;
      expect(rival.round.yourAnswer).toBeNull();
      expect(JSON.stringify(rival)).not.toMatch(/correct|"answers"/);

      const again = await json(await answerRoute(request("POST", home, { roundId: open.id, answer: 1 })));
      expect(again).toEqual({ status: 409, body: { error: "ALREADY_ANSWERED" } });

      const resolved = await json(await answerRoute(request("POST", away, { roundId: open.id, answer: 1 })));
      expect(resolved.body.state.match.resolved).toHaveLength(1);
      expect(resolved.body.state.match.resolved[0].answers).toEqual({
        HOME: { value: 0, correct: expect.any(Boolean) },
        AWAY: { value: 1, correct: expect.any(Boolean) },
      });

      expect(await json(await reportRoute(request("POST", home, { roundId: open.id })))).toEqual({
        status: 200,
        body: { reported: true },
      });
      expect(await json(await rematchRoute(request("POST", home, { matchNumber: 1 })))).toEqual({
        status: 409,
        body: { error: "MATCH_IN_PROGRESS" },
      });
      expect(await json(await answerRoute(request("POST", home, { roundId: "no-es-un-uuid", answer: 0 })))).toEqual({
        status: 404,
        body: { error: "ROUND_NOT_FOUND" },
      });
      expect((await json(await readRoute(request("GET", "token-inventado")))).status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
