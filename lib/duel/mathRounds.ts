/**
 * The arithmetic of the "Matemáticas" duel, for the in-memory repository.
 *
 * It is the Math Duel's own content and difficulty (lib/session/mathDuelFixture.ts, which
 * stays exactly as it is): a fixed set of "a little tricky" operations for the five standard
 * rounds, and five bounded templates for sudden death, which has no cap. Nothing else was
 * invented: only integer arithmetic a person can do in fifteen seconds without a calculator,
 * and division is always exact.
 *
 * Postgres writes the same thing again in the duel_rooms_without_host migration, because the
 * next round opens inside duel_advance_room, in the same transaction. Change them together:
 * __tests__/duelMathParity.test.ts compares the fixture and the templates of the three copies.
 *
 * Every answer is an integer far inside 32 bits and is stored with its round, never worked out
 * again later.
 */

export interface MathChallenge {
  /** The operation as shown, without an equals sign. */
  prompt: string;
  answer: number;
}

/** In the same order as the hosted fixture. */
export const MATH_FIXTURE: readonly MathChallenge[] = [
  { prompt: "14 × 6", answer: 84 },
  { prompt: "23 + 58", answer: 81 },
  { prompt: "144 ÷ 12", answer: 12 },
  { prompt: "9 × 9 − 17", answer: 64 },
  { prompt: "37 + 26 + 15", answer: 78 },
  { prompt: "100 − 63", answer: 37 },
  { prompt: "7 × 13", answer: 91 },
  { prompt: "8² − 5²", answer: 39 },
  { prompt: "156 ÷ 4", answer: 39 },
  { prompt: "12 × 11 − 40", answer: 92 },
  { prompt: "6 × 7 + 8 × 3", answer: 66 },
  { prompt: "225 ÷ 15", answer: 15 },
  { prompt: "19 + 24 × 2", answer: 67 },
  { prompt: "13²", answer: 169 },
  { prompt: "84 − 29", answer: 55 },
  { prompt: "15 × 4 − 18", answer: 42 },
  { prompt: "72 ÷ 8 + 11", answer: 20 },
  { prompt: "9 × 12", answer: 108 },
  { prompt: "48 + 37 − 22", answer: 63 },
  { prompt: "16 × 5", answer: 80 },
  { prompt: "11² − 21", answer: 100 },
  { prompt: "132 ÷ 6", answer: 22 },
  { prompt: "27 + 15 × 3", answer: 72 },
  { prompt: "17 × 6 − 30", answer: 72 },
  { prompt: "9 × 9 + 9", answer: 90 },
  { prompt: "210 ÷ 7", answer: 30 },
  { prompt: "45 − 18 + 26", answer: 53 },
  { prompt: "14 × 8", answer: 112 },
  { prompt: "6³ ÷ 4", answer: 54 },
  { prompt: "33 + 29 + 18", answer: 80 },
];

/** An integer in [from, from + count). */
function pick(random: () => number, from: number, count: number): number {
  return from + Math.floor(random() * count);
}

/** The five templates of the hosted sudden death, each over its own bounded ranges. */
const SUDDEN_DEATH_TEMPLATES: ReadonlyArray<(random: () => number) => MathChallenge> = [
  (random) => {
    const a = pick(random, 12, 76);
    const b = pick(random, 2, 11);
    return { prompt: `${a} × ${b}`, answer: a * b };
  },
  (random) => {
    const a = pick(random, 20, 180);
    const b = pick(random, 10, 90);
    return { prompt: `${a} + ${b}`, answer: a + b };
  },
  (random) => {
    const a = pick(random, 50, 150);
    const b = pick(random, 5, a - 4);
    return { prompt: `${a} − ${b}`, answer: a - b };
  },
  (random) => {
    const b = pick(random, 2, 11);
    const q = pick(random, 4, 20);
    return { prompt: `${b * q} ÷ ${b}`, answer: q };
  },
  (random) => {
    const a = pick(random, 6, 15);
    const b = pick(random, 6, 15);
    const c = pick(random, 2, 20);
    return { prompt: `${a} × ${b} − ${c}`, answer: a * b - c };
  },
];

/**
 * A fixture operation the room has not seen; once all have been seen, the one used longest
 * ago. `lastUsed` maps an operation's text to when its latest round opened.
 */
export function drawFixtureChallenge(lastUsed: ReadonlyMap<string, number>, random: () => number): MathChallenge {
  const unseen = MATH_FIXTURE.filter((c) => !lastUsed.has(c.prompt));
  if (unseen.length > 0) return unseen[Math.floor(random() * unseen.length)];
  return MATH_FIXTURE.reduce((oldest, c) => (lastUsed.get(c.prompt)! < lastUsed.get(oldest.prompt)! ? c : oldest));
}

/** A sudden-death operation that is not among `taken` (the match's own), if chance allows within a few tries. */
export function generateSuddenDeathChallenge(random: () => number, taken: ReadonlySet<string>): MathChallenge {
  let challenge = SUDDEN_DEATH_TEMPLATES[0](random);
  for (let attempt = 0; attempt < 50; attempt++) {
    challenge = SUDDEN_DEATH_TEMPLATES[Math.floor(random() * SUDDEN_DEATH_TEMPLATES.length)](random);
    if (!taken.has(challenge.prompt)) break;
  }
  return challenge;
}
