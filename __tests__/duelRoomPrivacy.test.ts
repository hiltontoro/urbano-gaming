import { describe, expect, it } from "vitest";

import { InMemoryDuelRepository } from "../lib/duel/db/inMemoryDuelRepository";
import { DUEL_TOKEN_HEADER, answerDuelRound, readDuelRoom, type DuelHttpEnv } from "../lib/duel/http/handlers";
import { DuelService } from "../lib/duel/service";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";
import { evaluateStatement } from "./helpers/duelMathStatements";
import { testPlayers } from "./helpers/players";

/**
 * Twin worlds. Two duels that are identical in every way except ONE secret are
 * played side by side, and the whole response body a player receives is
 * compared. Before the round is resolved the bodies must be byte for byte the
 * same, so nothing in them can depend on that secret. After it is resolved they
 * must differ, which proves the comparison can see it.
 */

interface Secrets {
  /** Which of the four options is the right one, for every question in the bank. */
  correctIndex?: number;
  /** What the rival picks in the first round; null: nothing. */
  rival?: number | null;
  /** The words of the questions, to tell a not yet opened one apart. */
  wording?: string;
  /** The category played; the arithmetic is generated, so it has no options to shuffle. */
  category?: string;
  /** Chance for the whole world: which operation the arithmetic draws. */
  chance?: number;
  /** What the rival writes in the first arithmetic round, given that round's right answer. */
  rivalWrites?: (right: number) => number | null;
  /** The questions carry a picture each and all read the same, like a set of flags. */
  pictures?: boolean;
}

const letters = ["alfa", "bravo", "charlie", "delta"];

// With chance fixed at zero the shuffle is the same every time, and the bank's
// first option lands last. Each case below states whether the rival turns out
// right in each twin, and that is checked, so no case can quietly compare two
// worlds in which the secret never made a difference.
const RIGHT = 3;
const WRONG = 1;
const OTHER_WRONG = 2;

async function world({
  correctIndex = 0,
  rival = null,
  wording = "inventada",
  category = "historia",
  chance = 0,
  rivalWrites,
  pictures = false,
}: Secrets = {}) {
  const clock = { now: Date.UTC(2030, 0, 1) };
  let ids = 0;
  const newId = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
  // Chance is fixed, so both twins draw and shuffle identically.
  const repo = new InMemoryDuelRepository(new InMemoryRoomStore(), { now: () => clock.now, newId, random: () => chance });
  repo.addQuestions(
    Array.from({ length: 10 }, (_, i) => ({
      id: `q-${i}`,
      category: "historia",
      prompt: pictures ? `Figura ${wording}` : `Pregunta ${wording} ${i}`,
      options: letters.map((l) => `${l}-${i}`),
      correctIndex,
      image: pictures ? `figura000${i}.svg` : null,
    }))
  );
  let tokens = 0;
  const service = new DuelService({
    repo,
    newId,
    newRoomCode: () => "GEMELA",
    newToken: () => `token-${++tokens}`,
  });
  const env: DuelHttpEnv = { service, player: testPlayers };
  const home = await service.createRoom({ displayName: "Ana", category });
  const away = await service.joinRoom({ roomCode: "GEMELA", displayName: "Luis" });
  await service.confirm(home.token);
  const started = await service.confirm(away.token);

  const request = (token: string, body?: unknown) =>
    new Request("http://localhost/api/duel/room", {
      method: body === undefined ? "GET" : "POST",
      headers: { [DUEL_TOKEN_HEADER]: token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const sees = async (token: string) => (await readDuelRoom(env, request(token))).text();
  const state = async (token: string) => (JSON.parse(await sees(token)) as any).state;
  const answer = async (token: string, answerValue: number) => {
    const open = (await state(token)).match.round;
    const response = await answerDuelRound(env, request(token, { roundId: open.id, answer: answerValue }));
    expect(response.status).toBe(200);
    return response.text();
  };

  const opensAt = started.match!.round!.opensAt;
  return {
    clock,
    home: home.token,
    away: away.token,
    sees,
    state,
    answer,
    opensAt,
    /** Round 1 opens, and the rival does whatever this world's rival does. */
    async play() {
      clock.now = opensAt + 2_000;
      if (rival !== null) await answer(away.token, rival);
      if (rivalWrites) {
        const written = rivalWrites(evaluateStatement((await state(away.token)).match.round.prompt));
        if (written !== null) await answer(away.token, written);
      }
      clock.now = opensAt + 3_000;
    },
    closeRound() {
      clock.now = opensAt + 17_000;
    },
  };
}

async function twins(a: Secrets, b: Secrets) {
  const pair = await Promise.all([world(a), world(b)]);
  await Promise.all(pair.map((w) => w.play()));
  return pair;
}

describe("nothing about the secret leaves the server before the round is resolved", () => {
  it.each<[string, Secrets, Secrets, [boolean | null, boolean | null]]>([
    ["which option is correct", { correctIndex: 0 }, { correctIndex: 1 }, [null, null]],
    ["which wrong option the rival picked", { rival: WRONG }, { rival: OTHER_WRONG }, [false, false]],
    ["whether the rival has answered at all", { rival: RIGHT }, { rival: null }, [true, null]],
    ["whether the rival picked the right one", { rival: RIGHT }, { rival: WRONG }, [true, false]],
    ["whether the same pick was right", { correctIndex: 0, rival: 0 }, { correctIndex: 1, rival: 0 }, [false, true]],
  ])("%s", async (_, first, second, rivalRight) => {
    const [a, b] = await twins(first, second);

    expect(await a.sees(a.home)).toBe(await b.sees(b.home));

    // The response to the player's own answer, while the rival is still to answer.
    // That answer is right in the first world and wrong in the second.
    const rivalSilent = [first, second].every((s) => s.rival === undefined);
    if (rivalSilent) expect(await a.answer(a.home, RIGHT)).toBe(await b.answer(b.home, RIGHT));

    a.closeRound();
    b.closeRound();
    expect(await a.sees(a.home)).not.toBe(await b.sees(b.home));
    const outcome = async (w: typeof a) => (await w.state(w.home)).match.resolved[0].answers.AWAY?.correct ?? null;
    expect([await outcome(a), await outcome(b)]).toEqual(rivalRight);
  });

  it("sends an open round with exactly the fields a player needs", async () => {
    const [a] = await twins({ rival: 1 }, {});
    const view = await a.state(a.home);
    expect(Object.keys(view).sort()).toEqual(
      ["category", "code", "match", "players", "questionCount", "serverNow", "status", "you"]
    );
    expect(Object.keys(view.match).sort()).toEqual(
      ["category", "number", "resolved", "round", "score", "status", "winner"]
    );
    expect(Object.keys(view.match.round).sort()).toEqual(
      ["answerType", "closesAt", "id", "image", "number", "opensAt", "options", "phase", "prompt", "state", "yourAnswer"]
    );
    expect(view.match).toMatchObject({ score: { HOME: 0, AWAY: 0 }, winner: null, resolved: [] });
    expect(view.match.round.yourAnswer).toBeNull();
    for (const player of view.players) {
      expect(Object.keys(player).sort()).toEqual(
        ["confirmed", "displayName", "rematchRequested", "seriesWins", "side"]
      );
    }
  });

  it("shows the same to a rival who has not answered about the creator's answer", async () => {
    const [a, b] = await twins({}, {});
    await a.answer(a.home, RIGHT);
    await b.answer(b.home, WRONG);
    expect(await a.sees(a.away)).toBe(await b.sees(b.away));
    a.closeRound();
    b.closeRound();
    expect(await a.sees(a.away)).not.toBe(await b.sees(b.away));
  });

  it("shows nothing of a question before it opens, the first or any later one", async () => {
    const [a, b] = await Promise.all([world({ wording: "norte" }), world({ wording: "sur" })]);
    // Round 1, still counting down.
    expect(await a.sees(a.home)).toBe(await b.sees(b.home));
    expect((await a.state(a.home)).match.round).toEqual({
      state: "PENDING",
      number: 1,
      phase: "STANDARD",
      opensAt: a.opensAt,
      closesAt: a.opensAt + 15_000,
    });
    a.clock.now = a.opensAt;
    b.clock.now = b.opensAt;
    expect(await a.sees(a.home)).not.toBe(await b.sees(b.home));

    // Round 2, drawn and stored as soon as round 1 resolves, but not yet shown.
    a.clock.now = a.opensAt + 17_000;
    const between = await a.state(a.home);
    expect(between.match.resolved).toHaveLength(1);
    expect(between.match.round).toEqual({
      state: "PENDING",
      number: 2,
      phase: "STANDARD",
      opensAt: expect.any(Number),
      closesAt: expect.any(Number),
    });
    const shown = JSON.stringify(between);
    // Question 0 was round 1; round 2 drew another, whose number must not appear.
    expect(shown.match(/Pregunta norte \d/g)).toEqual([between.match.resolved[0].prompt]);
  });

  it("reveals the correct option and both choices once the round is resolved", async () => {
    const [a] = await twins({ correctIndex: 0, rival: 1 }, {});
    const before = await a.state(a.home);
    await a.answer(a.home, 0);
    const after = await a.state(a.home);
    const [round] = after.match.resolved;
    expect(round.id).toBe(before.match.round.id);
    expect(round.answers.AWAY.value).toBe(1);
    expect(round.answers.HOME.value).toBe(0);
    expect(round.options[round.correctAnswer]).toMatch(/^alfa-/);
    expect(await a.sees(a.away)).toContain('"correctAnswer"');
  });
});

describe("a question with a picture keeps its answer too", () => {
  const pictured = (secrets: Secrets = {}) => ({ pictures: true, ...secrets });

  it.each<[string, Secrets, Secrets]>([
    ["which option goes with the picture", { correctIndex: 0 }, { correctIndex: 1 }],
    ["whether the rival picked the right one", { rival: RIGHT }, { rival: WRONG }],
  ])("%s", async (_, first, second) => {
    const [a, b] = await twins(pictured(first), pictured(second));
    const shown = await a.sees(a.home);
    expect(shown).toBe(await b.sees(b.home));
    expect(shown).not.toMatch(/correct/i);
    const open = JSON.parse(shown).state.match.round;
    expect(open).toMatchObject({ state: "OPEN", prompt: "Figura inventada", image: expect.stringMatching(/^figura000\d\.svg$/) });
    expect(Object.keys(open).sort()).toEqual(
      ["answerType", "closesAt", "id", "image", "number", "opensAt", "options", "phase", "prompt", "state", "yourAnswer"]
    );

    a.closeRound();
    b.closeRound();
    expect(await a.sees(a.home)).not.toBe(await b.sees(b.home));
    const [round] = (await a.state(a.home)).match.resolved;
    expect(round.image).toBe(open.image);
    expect(typeof round.correctAnswer).toBe("number");
  });

  it("sends neither the picture nor its name before the question opens, the first or any later one", async () => {
    const a = await world(pictured());
    const counting = await a.sees(a.home);
    expect(counting).not.toMatch(/figura000|image|Figura/);
    a.clock.now = a.opensAt + 17_000;
    const between = await a.state(a.home);
    expect(between.match.round).toMatchObject({ state: "PENDING", number: 2 });
    expect(between.match.round).not.toHaveProperty("image");
    // Only the picture of the round already played.
    expect(JSON.stringify(between).match(/figura000\d\.svg/g)).toEqual([between.match.resolved[0].image]);
  });
});

describe("the arithmetic keeps its answer from the screen as well", () => {
  const MATH = "matematicas";
  const math = (secrets: Secrets = {}) => ({ category: MATH, ...secrets });

  it.each<[string, (right: number) => number | null, (right: number) => number | null, [boolean | null, boolean | null]]>([
    ["whether the rival wrote the right number", (r) => r, (r) => r + 1, [true, false]],
    ["which wrong number the rival wrote", (r) => r + 1, (r) => r - 7, [false, false]],
    ["whether the rival has answered at all", (r) => r, () => null, [true, null]],
  ])("%s", async (_, first, second, rivalRight) => {
    const [a, b] = await twins(math({ rivalWrites: first }), math({ rivalWrites: second }));
    expect(await a.sees(a.home)).toBe(await b.sees(b.home));

    const open = (await a.state(a.home)).match.round;
    expect(open).toMatchObject({ state: "OPEN", answerType: "NUMBER", options: null, image: null, yourAnswer: null });
    expect(Object.keys(open).sort()).toEqual(
      ["answerType", "closesAt", "id", "image", "number", "opensAt", "options", "phase", "prompt", "state", "yourAnswer"]
    );
    expect(await a.sees(a.home)).not.toMatch(/correct/);

    a.closeRound();
    b.closeRound();
    expect(await a.sees(a.home)).not.toBe(await b.sees(b.home));
    const outcome = async (w: typeof a) => (await w.state(w.home)).match.resolved[0].answers.AWAY?.correct ?? null;
    expect([await outcome(a), await outcome(b)]).toEqual(rivalRight);
  });

  it("does not tell a player, in the answer to their own, whether the number was right", async () => {
    // Two operations, 14 × 6 (84) and 33 + 29 + 18 (80). The same number is written in both:
    // right for the first, wrong for the second. Only the operation's own text may differ.
    const [a, b] = await Promise.all([world(math({ chance: 0 })), world(math({ chance: 0.999 }))]);
    await Promise.all([a.play(), b.play()]);
    const [one, two] = [(await a.state(a.home)).match.round.prompt, (await b.state(b.home)).match.round.prompt];
    expect([evaluateStatement(one), evaluateStatement(two)]).toEqual([84, 80]);

    const [fromA, fromB] = [await a.answer(a.home, 84), await b.answer(b.home, 84)];
    expect(JSON.parse(fromA).state.match.round.yourAnswer).toBe(84);
    const masked = (body: string, operation: string) => body.split(operation).join("<operation>");
    expect(masked(fromA, one)).toBe(masked(fromB, two));
    // The rival, who has not answered, sees the same about it in both.
    expect(masked(await a.sees(a.away), one)).toBe(masked(await b.sees(b.away), two));

    a.closeRound();
    b.closeRound();
    const outcome = async (w: typeof a) => (await w.state(w.home)).match.resolved[0].answers.HOME.correct;
    expect([await outcome(a), await outcome(b)]).toEqual([true, false]);
  });

  it("reveals the right number and both answers once the round is resolved", async () => {
    const [a] = await twins(math({ rivalWrites: (r) => r + 3 }), {});
    const open = (await a.state(a.home)).match.round;
    const right = evaluateStatement(open.prompt);
    await a.answer(a.home, right);
    const [round] = (await a.state(a.home)).match.resolved;
    expect(round).toMatchObject({
      id: open.id,
      answerType: "NUMBER",
      options: null,
      correctAnswer: right,
      answers: { HOME: { value: right, correct: true }, AWAY: { value: right + 3, correct: false } },
    });
  });
});
