import { withVsEnv } from "@/lib/vs/http/env";
import { answerNextGame } from "@/lib/vs/http/handlers";

export async function POST(request: Request) {
  return withVsEnv((env) => answerNextGame(env, request));
}
