/**
 * A drawing handed in by a player, as data: never a picture file and never
 * markup. It is a list of strokes, each one `[colour, x1, y1, x2, y2, …]`
 * on a square of 1000 by 1000. Anything else is refused.
 */

export const DRAWING_COLOURS = 6;
export const DRAWING_SIZE = 1000;
const MAX_CHARACTERS = 60_000;
const MAX_STROKES = 500;
const MAX_NUMBERS = 10_000;

/** The drawing written the one way it is stored, or "" when it is not a drawing. */
export function cleanDrawing(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_CHARACTERS) return "";
  let strokes: unknown;
  try {
    strokes = JSON.parse(value);
  } catch {
    return "";
  }
  if (!Array.isArray(strokes) || strokes.length === 0 || strokes.length > MAX_STROKES) return "";
  const whole = (n: unknown, max: number) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max;
  let numbers = 0;
  for (const stroke of strokes) {
    if (!Array.isArray(stroke) || stroke.length < 3 || stroke.length % 2 !== 1) return "";
    if (!whole(stroke[0], DRAWING_COLOURS - 1)) return "";
    if (!stroke.slice(1).every((n) => whole(n, DRAWING_SIZE))) return "";
    numbers += stroke.length;
    if (numbers > MAX_NUMBERS) return "";
  }
  return JSON.stringify(strokes);
}
