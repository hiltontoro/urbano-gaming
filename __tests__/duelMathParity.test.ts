import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { MATH_FIXTURE, drawFixtureChallenge, generateSuddenDeathChallenge } from "../lib/duel/mathRounds";
import { generateSuddenDeathChallenge as hostedSuddenDeath, selectMathDuelChallenges } from "../lib/session/mathDuelFixture";
import { SUDDEN_DEATH_FORMS, evaluateStatement, seededRandom, suddenDeathForm } from "./helpers/duelMathStatements";

/**
 * The arithmetic of the host-less duel is the hosted Math Duel's, copied. It exists three times: in
 * lib/session/mathDuelFixture.ts (untouched), in lib/duel/mathRounds.ts (the in-memory repository) and
 * in the duel migration (Postgres). Nothing here trusts a copy: every operation is worked out again.
 */

const migration = readFileSync(resolve(__dirname, "../supabase/migrations/20261222120000_duel_rooms_without_host.sql"), "utf8");

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** The hosted fixture is private to its module: ask for every position of it, one at a time. */
function hostedFixture(): Array<{ prompt: string; answer: number }> {
  return Array.from({ length: MATH_FIXTURE.length }, (_, k) => {
    // With this chance the first of the five picks is item k (a Fisher-Yates swap of position 0 with k).
    const [first] = selectMathDuelChallenges(() => (k + 0.5) / MATH_FIXTURE.length);
    return { prompt: squash(first.questionText), answer: first.correctAnswer };
  });
}

function sqlFixture(): Array<{ prompt: string; answer: number }> {
  const body = /create function public\.duel_math_fixture\(\)[\s\S]*?\$\$;/.exec(migration)?.[0] ?? "";
  return [...body.matchAll(/\('([^']+)', (\d+)\)/g)].map((m) => ({ prompt: m[1], answer: Number(m[2]) }));
}

describe("the standard operations", () => {
  it("are the hosted Math Duel's, in the in-memory copy and in the migration", () => {
    const hosted = hostedFixture();
    expect(hosted).toHaveLength(30);
    expect([...MATH_FIXTURE]).toEqual(hosted);
    expect(sqlFixture()).toEqual(hosted);
  });

  it("have the answer the operation gives, as an integer well inside 32 bits", () => {
    for (const { prompt, answer } of MATH_FIXTURE) {
      expect(evaluateStatement(prompt), prompt).toBe(answer);
      expect(Number.isInteger(answer)).toBe(true);
      expect(Math.abs(answer)).toBeLessThan(2 ** 31);
    }
    expect(new Set(MATH_FIXTURE.map((c) => c.prompt)).size).toBe(MATH_FIXTURE.length);
  });
});

describe("the sudden-death operations", () => {
  it("come in the five forms of the hosted generator, over its ranges, and no other", () => {
    const seen = new Set<string>();
    for (let ordinal = 1; ordinal <= 3000; ordinal++) {
      const { questionText, correctAnswer } = hostedSuddenDeath(`parity-${ordinal % 37}`, ordinal);
      const form = suddenDeathForm(questionText);
      expect(form, questionText).not.toBeNull();
      expect(evaluateStatement(questionText), questionText).toBe(correctAnswer);
      seen.add(form!);
    }
    expect([...seen].sort()).toEqual([...SUDDEN_DEATH_FORMS].sort());
  });

  it("are generated in the same five forms and ranges by the in-memory copy, with the right answer", () => {
    const random = seededRandom(20261209);
    const seen = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      const { prompt, answer } = generateSuddenDeathChallenge(random, new Set());
      const form = suddenDeathForm(prompt);
      expect(form, prompt).not.toBeNull();
      expect(evaluateStatement(prompt), prompt).toBe(answer);
      seen.add(form!);
    }
    expect([...seen].sort()).toEqual([...SUDDEN_DEATH_FORMS].sort());
  });

  it("avoid an operation the match already had", () => {
    const random = seededRandom(7);
    const taken = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const { prompt } = generateSuddenDeathChallenge(random, taken);
      expect(taken.has(prompt), prompt).toBe(false);
      taken.add(prompt);
    }
  });
});

describe("drawing a standard operation", () => {
  it("takes one the room has not seen, then the one used longest ago", () => {
    const random = seededRandom(3);
    const used = new Map<string, number>();
    const order: string[] = [];
    for (let i = 0; i < MATH_FIXTURE.length; i++) {
      const { prompt } = drawFixtureChallenge(used, random);
      expect(used.has(prompt)).toBe(false);
      used.set(prompt, 1000 + i);
      order.push(prompt);
    }
    expect(new Set(order).size).toBe(MATH_FIXTURE.length);
    expect(drawFixtureChallenge(used, random).prompt).toBe(order[0]);
  });
});

describe("the evaluator the tests rely on", () => {
  it("knows precedence, powers and exact division, and refuses what the duel never asks", () => {
    expect(evaluateStatement("19 + 24 × 2")).toBe(67);
    expect(evaluateStatement("6³ ÷ 4")).toBe(54);
    expect(evaluateStatement("8² − 5²")).toBe(39);
    expect(evaluateStatement("100 − 63")).toBe(37);
    expect(() => evaluateStatement("7 ÷ 2")).toThrow();
    expect(() => evaluateStatement("1 ÷ 0")).toThrow();
    expect(() => evaluateStatement("3 + ")).toThrow();
    expect(() => evaluateStatement("3 / 4")).toThrow();
  });
});
