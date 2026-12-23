/**
 * Loads the duel's question bank from a private file into a database ON THIS
 * MACHINE. Without --apply it only reads the file and says what it would load.
 *
 *   SUPABASE_URL=http://127.0.0.1:<port> SUPABASE_SERVICE_ROLE_KEY=<local key> \
 *   npx tsx scripts/loadDuelQuestions.ts <path to the private file> [--apply]
 *
 * It reads only those two variables from the environment, refuses anything that
 * is not on loopback, and prints counts, never question text. The file format
 * is described in lib/duel/questionFile.ts.
 */
import { readFileSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";

import { loadQuestions } from "../lib/duel/db/loadQuestions";
import { assertLoopbackSupabaseUrl, parseQuestionFile } from "../lib/duel/questionFile";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const paths = args.filter((a) => a !== "--apply");
  if (paths.length !== 1 || paths[0].startsWith("--")) {
    throw new Error("Usage: loadDuelQuestions.ts <path to the question file> [--apply]");
  }

  const { questions, problems } = parseQuestionFile(readFileSync(paths[0], "utf8"));
  if (problems.length > 0) {
    console.error(problems.slice(0, 50).join("\n"));
    throw new Error(`Nothing was loaded: ${problems.length} problem(s) in the file.`);
  }
  const perCategory: Record<string, number> = {};
  for (const q of questions) perCategory[q.category] = (perCategory[q.category] ?? 0) + 1;

  if (!apply) {
    console.log(JSON.stringify({ mode: "plan only (nothing written)", total: questions.length, perCategory }, null, 2));
    return;
  }

  const url = process.env.SUPABASE_URL;
  assertLoopbackSupabaseUrl(url);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required.");
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const loaded = await loadQuestions(client, questions);
  console.log(JSON.stringify({ mode: "applied", total: loaded, perCategory }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "The load failed.");
  process.exit(1);
});
