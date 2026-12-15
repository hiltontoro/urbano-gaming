import { pick } from "./core";
import type { Deps, Game, MultipleChoiceQuestion } from "./types";

/**
 * Multiple-choice questions (the Duel and the quick-questions challenge).
 *
 * The engine knows a question only by its identifier; its words live in the
 * story pack, where the FIRST option of each is the right one. What a phone
 * shows is shuffled by `order`, which therefore never leaves the server: it
 * would give the answer away.
 */

export const CHOICES_PER_QUESTION = 4;

/** Where the right answer ended up once the options were shuffled. */
export function rightChoice(question: Pick<MultipleChoiceQuestion, "order">): number {
  return question.order.indexOf(0);
}

export function isChoice(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < CHOICES_PER_QUESTION;
}

/** Draws `count` questions, none repeated until all have been asked. */
export function drawQuestions(game: Game, count: number, deps: Deps, pool: readonly string[] = deps.content.questions): MultipleChoiceQuestion[] {
  const drawn: MultipleChoiceQuestion[] = [];
  for (let i = 0; i < count; i += 1) {
    let unused = pool.filter((id) => !game.usedQuestions.includes(id));
    if (unused.length === 0) {
      game.usedQuestions = game.usedQuestions.filter((id) => !pool.includes(id)).concat(drawn.map((q) => q.id));
      unused = pool.filter((id) => !game.usedQuestions.includes(id));
    }
    const id = pick(unused, deps.rng);
    game.usedQuestions.push(id);
    const order = Array.from({ length: CHOICES_PER_QUESTION }, (_, n) => n);
    for (let n = order.length - 1; n > 0; n -= 1) {
      const other = Math.min(n, Math.floor(deps.rng() * (n + 1)));
      [order[n], order[other]] = [order[other], order[n]];
    }
    drawn.push({ id, order });
  }
  return drawn;
}

/**
 * Sums, takes and times. The identifier IS the question ("M-x-7-8"), so the
 * story pack can word it; as with the others, its first option is the right one.
 */
export function drawMath(count: number, deps: Deps): MultipleChoiceQuestion[] {
  const between = (low: number, high: number) => low + Math.min(high - low, Math.floor(deps.rng() * (high - low + 1)));
  return Array.from({ length: count }, () => {
    const op = ["a", "s", "x"][between(0, 2)];
    const [a, b] = op === "a" ? [between(14, 68), between(13, 59)] : op === "s" ? [between(50, 99), between(12, 49)] : [between(3, 12), between(6, 15)];
    const order = Array.from({ length: CHOICES_PER_QUESTION }, (_, n) => n);
    for (let n = order.length - 1; n > 0; n -= 1) {
      const other = Math.min(n, Math.floor(deps.rng() * (n + 1)));
      [order[n], order[other]] = [order[other], order[n]];
    }
    return { id: `M-${op}-${a}-${b}`, order };
  });
}
