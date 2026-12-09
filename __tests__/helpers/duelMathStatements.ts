/**
 * Reading an arithmetic round the way a person would, so tests can check the stored answer against
 * the operation shown and not against a value the generator itself produced.
 */

const INT32_MAX = 2_147_483_647;

/**
 * Works out an operation as shown ("9 × 9 − 17", "6³ ÷ 4", "8² − 5²") with the usual precedence:
 * powers, then × and ÷, then + and −. Throws for anything it does not recognise, for a division
 * that is not exact and for a result outside 32 bits, because the duel only asks those.
 */
export function evaluateStatement(statement: string): number {
  const tokens = statement.match(/\d+|[+−×÷²³]/g) ?? [];
  if (tokens.join("") !== statement.replace(/\s+/g, "")) throw new Error(`not an operation: ${statement}`);
  let at = 0;

  const bounded = (value: number): number => {
    if (!Number.isInteger(value) || Math.abs(value) > INT32_MAX) throw new Error(`out of range: ${statement}`);
    return value;
  };
  const power = (): number => {
    const token = tokens[at++];
    if (token === undefined || !/^\d+$/.test(token)) throw new Error(`a number was expected in: ${statement}`);
    let value = Number(token);
    if (tokens[at] === "²") {
      at++;
      value = value ** 2;
    } else if (tokens[at] === "³") {
      at++;
      value = value ** 3;
    }
    return bounded(value);
  };
  const term = (): number => {
    let value = power();
    while (tokens[at] === "×" || tokens[at] === "÷") {
      const op = tokens[at++];
      const right = power();
      if (op === "×") value = bounded(value * right);
      else {
        if (right === 0 || value % right !== 0) throw new Error(`not an exact division: ${statement}`);
        value = value / right;
      }
    }
    return value;
  };
  let value = term();
  while (tokens[at] === "+" || tokens[at] === "−") {
    const op = tokens[at++];
    const right = term();
    value = bounded(op === "+" ? value + right : value - right);
  }
  if (at !== tokens.length) throw new Error(`left over in: ${statement}`);
  return value;
}

/**
 * The five forms the hosted Math Duel's sudden death produces, with the ranges of its code
 * (lib/session/mathDuelFixture.ts). Returns the form's name, or null when the operation is none of them.
 */
export function suddenDeathForm(statement: string): string | null {
  const within = (n: number, from: number, to: number) => n >= from && n <= to;
  let m = /^(\d+) × (\d+)$/.exec(statement);
  if (m && within(+m[1], 12, 87) && within(+m[2], 2, 12)) return "product";
  m = /^(\d+) \+ (\d+)$/.exec(statement);
  if (m && within(+m[1], 20, 199) && within(+m[2], 10, 99)) return "sum";
  m = /^(\d+) − (\d+)$/.exec(statement);
  if (m && within(+m[1], 50, 199) && within(+m[2], 5, +m[1])) return "difference";
  m = /^(\d+) ÷ (\d+)$/.exec(statement);
  if (m && within(+m[2], 2, 12) && +m[1] % +m[2] === 0 && within(+m[1] / +m[2], 4, 23)) return "quotient";
  m = /^(\d+) × (\d+) − (\d+)$/.exec(statement);
  if (m && within(+m[1], 6, 20) && within(+m[2], 6, 20) && within(+m[3], 2, 21)) return "product minus";
  return null;
}

export const SUDDEN_DEATH_FORMS = ["product", "sum", "difference", "quotient", "product minus"] as const;

/** A small seeded generator, so a test that samples is the same every run. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
