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
export function drawQuestions(game: Game, count: number, deps: Deps): MultipleChoiceQuestion[] {
  const drawn: MultipleChoiceQuestion[] = [];
  for (let i = 0; i < count; i += 1) {
    let unused = deps.content.questions.filter((id) => !game.usedQuestions.includes(id));
    if (unused.length === 0) {
      game.usedQuestions = drawn.map((q) => q.id);
      unused = deps.content.questions.filter((id) => !game.usedQuestions.includes(id));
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
