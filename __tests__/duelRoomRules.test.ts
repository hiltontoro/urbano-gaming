import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { BANK_CATEGORIES, DUEL_CATEGORIES, MATH_CATEGORY_KEY, MIX_CATEGORY_KEY, offeredCategories } from "../lib/duel/categories";
import { loadQuestions } from "../lib/duel/db/loadQuestions";
import { translateDuelError } from "../lib/duel/db/supabaseDuelRepository";
import { assertLoopbackSupabaseUrl, parseQuestionFile } from "../lib/duel/questionFile";
import {
  DEFAULT_QUESTION_COUNT,
  DUEL_RULES,
  assertQuestionCount,
  cleanPlayerName,
  confirmPlayer,
  createRoomState,
  drawQuestion,
  isCategoryOffered,
  joinRoomState,
  playerNameKey,
  shuffleOptions,
  type BankQuestion,
} from "../lib/duel/rules";
import { DuelError } from "../lib/duel/types";
import { InMemoryPokerRepository } from "../lib/gaming/poker/db/inMemoryPokerRepository";
import { InMemoryRoomRepository } from "../lib/rooms/db/inMemoryRoomRepository";
import { resolveRoom } from "../lib/rooms/resolveRoom";
import { RoomCodeRegistryCollisionError } from "../lib/rooms/types";
import { InMemorySessionRepository } from "../lib/session/db/inMemorySessionRepository";
import { fictitiousQuestions, memoryDuelWorld } from "./helpers/duelRoomMemory";
import { duelCode, liveRoundOf, seatKeys } from "./helpers/duelRoomRepositoryContract";

const refusal = (code: string) => expect.objectContaining({ code });

/** Both seated and confirmed, on a clock the test holds. Round 1 has not opened yet. */
async function confirmedRoom() {
  const world = memoryDuelWorld();
  const category = world.seedCategory(12);
  const roomId = "room-1";
  const roomCode = duelCode();
  await world.repo.createRoom({ roomId, roomCode, category, questionCount: 5, displayName: "Ana", tokenHash: seatKeys().tokenHash });
  await world.repo.joinRoom({ roomCode, displayName: "Luis", tokenHash: seatKeys().tokenHash });
  await world.repo.confirm(roomId, "HOME");
  const confirmedAt = world.clock.now;
  await world.repo.confirm(roomId, "AWAY");
  const round = liveRoundOf(await world.repo.readRoom(roomId));
  const at = (time: number) => {
    world.clock.now = time;
  };
  return { world, roomId, roomCode, round, confirmedAt, at };
}

describe("duel timings, to the millisecond", () => {
  it("are the specified ones", () => {
    expect(DUEL_RULES).toMatchObject({
      countdownMs: 3_000,
      roundMs: 15_000,
      graceMs: 1_000,
      revealMs: 4_000,
      questionCounts: [5, 10, 15, 20],
      idleRoomMs: 86_400_000,
    });
  });

  it("opens round 1 three seconds after the second confirmation and closes it fifteen later", async () => {
    const { round, confirmedAt } = await confirmedRoom();
    expect(round.opensAt).toBe(confirmedAt + 3_000);
    expect(round.closesAt).toBe(round.opensAt + 15_000);
  });

  it("refuses an answer one millisecond early and takes it on the dot", async () => {
    const { world, roomId, round, at } = await confirmedRoom();
    at(round.opensAt - 1);
    await expect(world.repo.submitAnswer(roomId, "HOME", round.id, 0)).rejects.toEqual(refusal("ROUND_NOT_OPEN"));
    at(round.opensAt);
    await world.repo.submitAnswer(roomId, "HOME", round.id, 0);
    expect(liveRoundOf(await world.repo.readRoom(roomId)).answers).toHaveLength(1);
  });

  it("takes an answer at the last millisecond of the grace", async () => {
    const { world, roomId, round, at } = await confirmedRoom();
    at(round.closesAt + 1_000);
    // Not yet resolved: the grace is still running.
    expect((await world.repo.readRoom(roomId)).room.match!.rounds[0].resolvedAt).toBeNull();
    await world.repo.submitAnswer(roomId, "HOME", round.id, 0);
    expect((await world.repo.readRoom(roomId)).room.match!.rounds[0].answers).toHaveLength(1);
  });

  it("refuses an answer one millisecond after the grace, with the round resolved at its own time", async () => {
    const { world, roomId, round, at } = await confirmedRoom();
    at(round.closesAt + 1_001);
    await expect(world.repo.submitAnswer(roomId, "HOME", round.id, 0)).rejects.toEqual(refusal("ROUND_CLOSED"));
    const { match } = (await world.repo.readRoom(roomId)).room;
    expect(match!.rounds[0]).toMatchObject({ resolvedAt: round.closesAt + 1_000, answers: [] });
    expect(match!.rounds[1].opensAt).toBe(round.closesAt + 1_000 + 4_000);
  });
});

describe("the number of questions", () => {
  it("is 5 unless another is chosen, and only 5, 10, 15 or 20", () => {
    expect(DEFAULT_QUESTION_COUNT).toBe(5);
    for (const count of [5, 10, 15, 20]) expect(() => assertQuestionCount(count)).not.toThrow();
    for (const count of [0, 4, 6, 7, 11, 16, 25, "5", "10", null, undefined, 10.5]) {
      expect(() => assertQuestionCount(count), String(count)).toThrowError(refusal("INVALID_QUESTION_COUNT"));
    }
  });

  it("is the same list in the database, in its guard and in the function that creates the room", () => {
    const sql = readFileSync(resolve(__dirname, "../supabase/migrations/20261230120000_duel_rooms_15_20_questions.sql"), "utf8");
    const lists = [...sql.matchAll(/question_count (?:not )?in \(([\d, ]+)\)/g)].map((m) => m[1].split(", ").map(Number));
    expect(lists).toEqual([[...DUEL_RULES.questionCounts], [...DUEL_RULES.questionCounts]]);
  });
});

describe("player names", () => {
  it("are trimmed, collapsed and composed", () => {
    expect(cleanPlayerName("  Ana   María  ")).toBe("Ana María");
    expect(cleanPlayerName("José")).toBe("José");
  });

  it("hold one to forty characters, counted as people see them", () => {
    expect(cleanPlayerName("a".repeat(40))).toHaveLength(40);
    expect(Array.from(cleanPlayerName("\u{1F3B2}".repeat(40)))).toHaveLength(40);
    for (const bad of ["", "   ", "a".repeat(41), "mal\u0007", "\ud800", 7, null, undefined]) {
      expect(() => cleanPlayerName(bad), JSON.stringify(bad)).toThrow(DuelError);
    }
  });

  it("are the same name whatever the case", () => {
    expect(playerNameKey("ÁNA")).toBe(playerNameKey("ána"));
    expect(playerNameKey("Ana")).not.toBe(playerNameKey("Anna"));
  });
});

describe("categories on offer", () => {
  const offered = (counts: Record<string, number>) =>
    offeredCategories(new Map(Object.entries(counts))).map((c) => c.key);

  it("needs ten active questions", () => {
    expect(offered({ historia: 9 })).toEqual([MATH_CATEGORY_KEY]);
    expect(offered({ historia: 10 })).toEqual([MIX_CATEGORY_KEY, MATH_CATEGORY_KEY, "historia"]);
  });

  it("offers the mix when the whole bank adds up to ten", () => {
    expect(offered({ historia: 5, ciencia: 5 })).toEqual([MIX_CATEGORY_KEY, MATH_CATEGORY_KEY]);
  });

  it("offers Banderas like any other category of the bank, and names Cine y series", () => {
    expect(offered({ banderas: 9 })).toEqual([MATH_CATEGORY_KEY]);
    expect(offered({ banderas: 10 })).toEqual([MIX_CATEGORY_KEY, MATH_CATEGORY_KEY, "banderas"]);
    const labels = new Map(DUEL_CATEGORIES.map((c) => [c.key, c.label]));
    expect(labels.get("banderas")).toBe("Banderas");
    expect(labels.get("cine_tv")).toBe("Cine y series");
    expect(labels.has("logos")).toBe(false);
    expect(DUEL_CATEGORIES).toHaveLength(17);
    expect(BANK_CATEGORIES).toHaveLength(15);
    expect(new Set(DUEL_CATEGORIES.map((c) => c.key)).size).toBe(17);
  });

  it("always offers the arithmetic, with an empty bank too", () => {
    expect(offered({})).toEqual([MATH_CATEGORY_KEY]);
    expect(offeredCategories(new Map()).map((c) => c.label)).toEqual(["Matemáticas"]);
    expect(isCategoryOffered([], MATH_CATEGORY_KEY)).toBe(true);
    expect(isCategoryOffered([], MIX_CATEGORY_KEY)).toBe(false);
  });
});

describe("choosing a question", () => {
  const bank: BankQuestion[] = fictitiousQuestions("historia", 4).map((q, i) => ({ ...q, id: `q${i}`, active: i !== 3 }));
  const never = () => 0;

  it("takes one not yet seen, then the one used longest ago, never a switched-off one", () => {
    expect(drawQuestion(bank, "historia", new Map([["q0", 10]]), never)!.id).toBe("q1");
    expect(drawQuestion(bank, "historia", new Map([["q0", 30], ["q1", 10], ["q2", 20]]), never)!.id).toBe("q1");
    expect(drawQuestion(bank, "ciencia", new Map(), never)).toBeNull();
    expect(drawQuestion(bank, MIX_CATEGORY_KEY, new Map(), () => 0.999)!.id).toBe("q2");
  });

  it("moves the correct mark with its option when shuffling", () => {
    const options = ["a", "b", "c", "d"];
    let seed = 7;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const places = new Set<number>();
    for (let i = 0; i < 60; i++) {
      const shuffled = shuffleOptions(options, 2, random);
      expect([...shuffled.options].sort()).toEqual(options);
      expect(shuffled.options[shuffled.correctIndex]).toBe("c");
      places.add(shuffled.correctIndex);
    }
    expect([...places].sort()).toEqual([0, 1, 2, 3]);
  });
});

describe("the rules leave their input alone", () => {
  it("returns a new room from every transition", () => {
    const bank = fictitiousQuestions("historia", 10).map((q, i) => ({ ...q, id: `q${i}`, active: true }));
    const created = createRoomState({ id: "r", code: "ABC234", category: "historia", questionCount: 5, displayName: "Ana", now: 1_000 });
    const untouched = JSON.stringify(created);
    const joined = joinRoomState(created, "Luis", 2_000);
    const afterJoin = JSON.stringify(joined);
    confirmPlayer(joined, "HOME", 3_000, { bank: () => bank, newId: () => "id", random: () => 0 });
    expect(JSON.stringify(created)).toBe(untouched);
    expect(JSON.stringify(joined)).toBe(afterJoin);
  });
});

describe("the room registry knows a duel room", () => {
  it("resolves its code as DUEL_ROOM", async () => {
    const { world, roomId, roomCode } = await confirmedRoom();
    const result = await resolveRoom(
      {
        rooms: new InMemoryRoomRepository(world.registry),
        sessions: new InMemorySessionRepository(world.registry),
        poker: new InMemoryPokerRepository(world.registry),
      },
      roomCode
    );
    expect(result).toEqual({ roomCode, runtimeType: "DUEL_ROOM", runtimeId: roomId });
  });
});

describe("database failures", () => {
  it("are recognised by their exact name", () => {
    expect(translateDuelError({ code: "P0001", message: "DUEL_ROOM_FULL" })).toEqual(refusal("ROOM_FULL"));
    expect(translateDuelError({ code: "P0001", message: "DUEL_ROOM_FULL and more" })).toBeNull();
    expect(translateDuelError({ code: "P0001", message: "SOMETHING_ELSE" })).toBeNull();
    expect(translateDuelError({ code: "42501", message: "DUEL_ROOM_FULL" })).toBeNull();
  });

  it("include a number of questions the database refuses", () => {
    expect(translateDuelError({ code: "P0001", message: "DUEL_INVALID_QUESTION_COUNT" })).toEqual(
      refusal("INVALID_QUESTION_COUNT")
    );
  });

  it("turns a number that does not fit in 32 bits into a refused answer", () => {
    expect(translateDuelError({ code: "22003", message: "integer out of range" })).toEqual(refusal("INVALID_ANSWER"));
    expect(translateDuelError({ code: "22003", message: "value out of range" })).toEqual(refusal("INVALID_ANSWER"));
  });

  it("turns a taken code into the registry's own collision, so another is drawn", () => {
    for (const index of ["rooms_room_code_unique", "duel_rooms_room_code_unique"]) {
      const error = translateDuelError({ code: "23505", message: `duplicate key value violates "${index}"` });
      expect(error).toBeInstanceOf(RoomCodeRegistryCollisionError);
    }
    expect(translateDuelError({ code: "23505", message: 'violates "duel_room_answers_pkey"' })).toEqual(
      refusal("ALREADY_ANSWERED")
    );
    expect(translateDuelError({ code: "23505", message: 'violates "something_else"' })).toBeNull();
  });
});

describe("the private question file", () => {
  const entry = (patch: Record<string, unknown> = {}) => ({
    n: 1,
    categoria: "Cine y series",
    dificultad: "inventada",
    pregunta: "  Pregunta   inventada de prueba ",
    opciones: ["Uno", "Dos", "Tres", "Cuatro"],
    correcta: 2,
    ...patch,
  });
  const parse = (entries: unknown) => parseQuestionFile(JSON.stringify(entries));

  it("reads a category by its label or its key and ignores other fields", () => {
    const parsed = parseQuestionFile(
      "﻿" + JSON.stringify([entry(), entry({ categoria: "refranes", pregunta: "Otra inventada" })])
    );
    expect(parsed.problems).toEqual([]);
    expect(parsed.questions).toEqual([
      {
        category: "cine_tv",
        prompt: "Pregunta inventada de prueba",
        options: ["Uno", "Dos", "Tres", "Cuatro"],
        correct_index: 2,
        image: null,
      },
      { category: "refranes", prompt: "Otra inventada", options: ["Uno", "Dos", "Tres", "Cuatro"], correct_index: 2, image: null },
    ]);
  });

  it("takes a category by its label, by its key and by a label it had before", () => {
    for (const [given, key] of [["Cine y series", "cine_tv"], ["cine y tv", "cine_tv"], ["cine_tv", "cine_tv"], ["Banderas", "banderas"],
      ["Completá el refrán", "refranes"], ["Completa el refrán", "refranes"], ["refranes", "refranes"]]) {
      expect(parse([entry({ categoria: given })]).questions.map((q) => q.category), given).toEqual([key]);
    }
  });

  it("takes an optional picture by its opaque file name", () => {
    const parsed = parse([
      entry({ categoria: "banderas", imagen: "a1b2c3d4.svg" }),
      entry({ categoria: "banderas", imagen: "0f9e8d7c6b5a.png" }),
      entry({ categoria: "banderas", imagen: "figura0001.webp" }),
      entry({ categoria: "banderas", imagen: null }),
    ]);
    // The same words four times: each picture makes it another question.
    expect(parsed.problems).toEqual([]);
    expect(parsed.questions.map((q) => q.image)).toEqual(["a1b2c3d4.svg", "0f9e8d7c6b5a.png", "figura0001.webp", null]);
    expect(parse([entry({ imagen: "a1b2c3d4.svg" }), entry({ imagen: "a1b2c3d4.svg" })]).problems).toEqual([
      "entry 2: repeats an earlier question of the same category",
    ]);
  });

  it.each([
    ["a country code", "hn.svg"],
    ["a brand", "toyota.svg"],
    ["a word long enough, with no digit", "honduras.svg"],
    ["a name that is too short", "a1b2.svg"],
    ["a path", "img/a1b2c3d4.svg"],
    ["a way up", "../a1b2c3d4.svg"],
    ["an absolute path", "/duel/img/a1b2c3d4.svg"],
    ["an address", "https://example.test/a1b2c3d4.svg"],
    ["capitals", "A1B2C3D4.svg"],
    ["a dash", "a1b2-c3d4.svg"],
    ["another extension", "a1b2c3d4.jpg"],
    ["no extension", "a1b2c3d4"],
    ["a space around it", " a1b2c3d4.svg"],
    ["an empty name", ""],
    ["something that is not text", 7],
  ])("loads nothing when a picture is %s", (_, imagen) => {
    const parsed = parse([entry({ pregunta: "Una que está bien" }), entry({ imagen })]);
    expect(parsed.questions).toEqual([]);
    expect(parsed.problems).toEqual([expect.stringMatching(/^entry 2: "imagen" must be an opaque file name/)]);
    if (typeof imagen === "string" && imagen.length > 0) expect(parsed.problems[0]).not.toContain(imagen);
  });

  it.each([
    ["an unknown category", { categoria: "Astrología" }],
    ["the mix, which holds no questions of its own", { categoria: "Sorprendeme" }],
    ["the arithmetic, which is generated and holds no questions", { categoria: "Matemáticas" }],
    ["the arithmetic by its key", { categoria: "matematicas" }],
    ["no text", { pregunta: "   " }],
    ["a text that is too long", { pregunta: "p".repeat(301) }],
    ["three options", { opciones: ["Uno", "Dos", "Tres"] }],
    ["a repeated option", { opciones: ["Uno", "uno", "Tres", "Cuatro"] }],
    ["an option that is not text", { opciones: ["Uno", "Dos", "Tres", 4] }],
    ["a correct answer out of range", { correcta: 4 }],
    ["a correct answer that is text", { correcta: "2" }],
  ])("loads nothing when one entry has %s", (_, patch) => {
    const parsed = parse([entry({ pregunta: "Una que está bien" }), entry(patch)]);
    expect(parsed.questions).toEqual([]);
    expect(parsed.problems.length).toBeGreaterThan(0);
    expect(parsed.problems.every((p) => p.startsWith("entry 2: "))).toBe(true);
  });

  it("names entries by position only, never by their text", () => {
    const parsed = parse([entry({ pregunta: "TEXTO-PRIVADO", correcta: 9 }), entry({ opciones: ["SECRETO"] })]);
    expect(parsed.problems.join(" ")).not.toMatch(/TEXTO-PRIVADO|SECRETO/);
  });

  it("refuses a repeated question, a file that is not a list and one that is not JSON", () => {
    expect(parse([entry(), entry()]).problems).toEqual(["entry 2: repeats an earlier question of the same category"]);
    expect(parse({}).problems).toHaveLength(1);
    expect(parse([]).problems).toHaveLength(1);
    expect(parseQuestionFile("{").problems).toEqual(["the file is not valid JSON"]);
  });

  it("is loaded into this machine only", () => {
    for (const url of ["http://127.0.0.1:54321", "http://localhost:54321"]) {
      expect(() => assertLoopbackSupabaseUrl(url)).not.toThrow();
    }
    for (const url of [
      undefined,
      "",
      "https://example.supabase.co",
      "http://127.0.0.1.example.com",
      "http://localhost@example.com",
      "ftp://localhost",
    ]) {
      expect(() => assertLoopbackSupabaseUrl(url), String(url)).toThrow();
    }
  });

  it("is written in one upsert by category, text and picture, without touching whether a question is active", async () => {
    const calls: unknown[] = [];
    const client = {
      from: (table: string) => ({
        upsert: async (rows: unknown, options: unknown) => {
          calls.push({ table, rows, options });
          return { error: null };
        },
      }),
    } as never;
    const { questions } = parse([entry()]);
    expect(await loadQuestions(client, [])).toBe(0);
    expect(await loadQuestions(client, questions)).toBe(1);
    expect(calls).toEqual([
      { table: "duel_questions", rows: questions, options: { onConflict: "category,prompt,image" } },
    ]);
    expect(Object.keys(questions[0])).not.toContain("active");
  });
});
