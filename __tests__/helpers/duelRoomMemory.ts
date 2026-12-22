import { randomUUID } from "node:crypto";

import { InMemoryDuelRepository } from "../../lib/duel/db/inMemoryDuelRepository";
import { InMemoryRoomStore } from "../../lib/rooms/db/inMemoryRoomRepository";

/** Invented questions only. The correct one is the first before shuffling and says "Cierta". */
export function fictitiousQuestions(category: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    category,
    prompt: `Pregunta ficticia ${i + 1} sobre ${category}`,
    options: [`Cierta ${i + 1}`, `Falsa ${i + 1}a`, `Falsa ${i + 1}b`, `Falsa ${i + 1}c`],
    correctIndex: 0,
  }));
}

/** An invented picture's file name; the number in it says which "Cierta" goes with it. */
export const pictureName = (n: number) => `figura${String(n).padStart(4, "0")}.svg`;

/** Invented questions with a picture each and, like a set of flags, the very same words. */
export function fictitiousImageQuestions(category: string, count: number) {
  return fictitiousQuestions(category, count).map((question, i) => ({
    ...question,
    prompt: "¿Qué figura es la de la imagen?",
    image: pictureName(i + 1),
  }));
}

/** The in-memory repository with a clock the test moves by hand. */
export function memoryDuelWorld() {
  const registry = new InMemoryRoomStore();
  const clock = { now: Date.UTC(2030, 0, 1) };
  const repo = new InMemoryDuelRepository(registry, { now: () => clock.now });
  const seed = (category: string, count: number) => repo.addQuestions(fictitiousQuestions(category, count));
  return {
    repo,
    registry,
    clock,
    seed,
    seedCategory(count: number): string {
      const category = `t_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      seed(category, count);
      return category;
    },
    seedImageCategory(count: number): string {
      const category = `t_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      repo.addQuestions(fictitiousImageQuestions(category, count));
      return category;
    },
    advance(ms: number): void {
      clock.now += ms;
    },
  };
}
