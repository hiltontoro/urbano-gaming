import { withVsEnv } from "@/lib/vs/http/env";
import { proposeNextGame, readNextGame } from "@/lib/vs/http/handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withVsEnv((env) => readNextGame(env, request));
}

export async function POST(request: Request) {
  return withVsEnv((env) => proposeNextGame(env, request));
}
