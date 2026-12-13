import { pick } from "./core";
import type { DuelQuestion } from "./types";

/** A quick arithmetic question and its answer (the Duel, DU-2, and the Lightning Math challenge). */
export function makeQuestion(rng: () => number): { question: DuelQuestion; key: number } {
  const between = (low: number, high: number) => low + Math.min(high - low, Math.floor(rng() * (high - low + 1)));
  const op = pick(["+", "-", "x"] as const, rng);
  if (op === "x") {
    const a = between(2, 12);
    const b = between(2, 12);
    return { question: { a, b, op }, key: a * b };
  }
  const x = between(10, 99);
  const y = between(10, 99);
  if (op === "+") return { question: { a: x, b: y, op }, key: x + y };
  const a = Math.max(x, y);
  const b = Math.min(x, y);
  return { question: { a, b, op }, key: a - b };
}

/** The answer to a question; the client never receives it, this is for the server and for tests. */
export function duelKey(question: Pick<DuelQuestion, "a" | "b" | "op">): number {
  if (question.op === "+") return question.a + question.b;
  if (question.op === "-") return question.a - question.b;
  return question.a * question.b;
}
