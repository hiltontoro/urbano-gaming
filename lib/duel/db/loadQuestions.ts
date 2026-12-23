import type { SupabaseClient } from "@supabase/supabase-js";

import type { QuestionRow } from "../questionFile";

/**
 * Writes questions into the bank with the server's key, in one request (all or
 * nothing). A question already there (same category, text and picture) has its
 * options and correct answer replaced and keeps its id and its `active` flag, so
 * loading again never brings back one that was switched off. Nothing is deleted.
 */
export async function loadQuestions(client: SupabaseClient, questions: QuestionRow[]): Promise<number> {
  if (questions.length === 0) return 0;
  const { error } = await client.from("duel_questions").upsert(questions, { onConflict: "category,prompt,image" });
  if (error) throw error;
  return questions.length;
}
