import { withDuelEnv } from "@/lib/duel/http/env";
import { listCategories } from "@/lib/duel/http/handlers";

/** GET /api/duel/categories: the categories that can be chosen right now. */
export const dynamic = "force-dynamic";

export async function GET() {
  return withDuelEnv((env) => listCategories(env));
}
