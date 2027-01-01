/**
 * The shape of the private question file read by scripts/loadDuelQuestions.ts.
 * The file is never part of this repository.
 *
 * A JSON array; each entry:
 *   {
 *     "categoria": "<category label or key>",
 *     "pregunta":  "<up to 300 characters>",
 *     "opciones":  ["<up to 120 characters>", x4, all different],
 *     "correcta":  0 | 1 | 2 | 3,
 *     "imagen":    "<file name>"          optional
 *   }
 * Any other field is ignored.
 *
 * "imagen" is only the name of a file placed by hand (or by another script) in
 * public/duel/img/; this loader copies nothing. Its shape is in ./images.ts. A
 * question is told apart by category, text and picture, so many may share the
 * same words ("¿De qué país es esta bandera?") with a picture each.
 *
 * All or nothing: one bad entry and nothing is loaded. Problems name entries by
 * position only, so no question text ends up in a log.
 */

import { BANK_CATEGORIES } from "./categories";
import { isImageName } from "./images";
import { hasUnsafeCharacters } from "./rules";

export const MAX_PROMPT_LENGTH = 300;
export const MAX_OPTION_LENGTH = 120;

export interface QuestionRow {
  category: string;
  prompt: string;
  options: string[];
  correct_index: number;
  image: string | null;
}

export interface ParsedQuestionFile {
  questions: QuestionRow[];
  problems: string[];
}

/** Labels a category had before: files written with them still load. */
const FORMER_LABELS: Record<string, string> = { "cine y tv": "cine_tv", "completa el refrán": "refranes" };

function categoryKeyOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const given = raw.trim().normalize("NFC").toLowerCase();
  const wanted = Object.prototype.hasOwnProperty.call(FORMER_LABELS, given) ? FORMER_LABELS[given] : given;
  const found = BANK_CATEGORIES.find((c) => c.key === wanted || c.label.toLowerCase() === wanted);
  return found ? found.key : null;
}

function text(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.replace(/\s+/g, " ").trim().normalize("NFC");
  if (value.length === 0 || Array.from(value).length > max || hasUnsafeCharacters(value)) return null;
  return value;
}

export function parseQuestionFile(source: string): ParsedQuestionFile {
  let data: unknown;
  try {
    // A file saved with a byte-order mark is still the same file.
    data = JSON.parse(source.charCodeAt(0) === 0xfeff ? source.slice(1) : source);
  } catch {
    return { questions: [], problems: ["the file is not valid JSON"] };
  }
  if (!Array.isArray(data) || data.length === 0) {
    return { questions: [], problems: ["the file must be a non-empty JSON array"] };
  }

  const questions: QuestionRow[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();

  data.forEach((raw, i) => {
    const at = `entry ${i + 1}`;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      problems.push(`${at}: not an object`);
      return;
    }
    const entry = raw as Record<string, unknown>;
    const category = categoryKeyOf(entry.categoria);
    const prompt = text(entry.pregunta, MAX_PROMPT_LENGTH);
    const rawOptions = Array.isArray(entry.opciones) ? entry.opciones : [];
    const options = rawOptions.map((o) => text(o, MAX_OPTION_LENGTH));
    const correct = entry.correcta;
    const image = entry.imagen ?? null;

    const before = problems.length;
    if (!category) problems.push(`${at}: unknown "categoria"`);
    if (!prompt) problems.push(`${at}: "pregunta" is missing, too long or has control characters`);
    if (rawOptions.length !== 4 || options.some((o) => o === null)) {
      problems.push(`${at}: "opciones" must be four non-empty texts`);
    } else if (new Set(options.map((o) => o!.toLowerCase())).size !== 4) {
      problems.push(`${at}: "opciones" repeats an option`);
    }
    if (typeof correct !== "number" || !Number.isInteger(correct) || correct < 0 || correct > 3) {
      problems.push(`${at}: "correcta" must be 0, 1, 2 or 3`);
    }
    if (image !== null && !isImageName(image)) {
      problems.push(`${at}: "imagen" must be an opaque file name (8 to 64 of a-z and 0-9, with a digit, then .svg, .png or .webp)`);
    }
    if (problems.length > before) return;

    const identity = `${category}\n${prompt}\n${image ?? ""}`;
    if (seen.has(identity)) {
      problems.push(`${at}: repeats an earlier question of the same category`);
      return;
    }
    seen.add(identity);
    questions.push({
      category: category!,
      prompt: prompt!,
      options: options as string[],
      correct_index: correct as number,
      image: image as string | null,
    });
  });

  return { questions: problems.length > 0 ? [] : questions, problems };
}

/** The bank is loaded into a database on this machine only (stage 1 of the duel). */
export function assertLoopbackSupabaseUrl(candidate: string | undefined): asserts candidate is string {
  let hostname = "";
  try {
    const url = new URL(candidate ?? "");
    if (url.protocol === "http:" || url.protocol === "https:") hostname = url.hostname;
  } catch {
    hostname = "";
  }
  if (hostname !== "localhost" && hostname !== "127.0.0.1") {
    throw new Error("SUPABASE_URL must point to this machine (localhost or 127.0.0.1).");
  }
}
