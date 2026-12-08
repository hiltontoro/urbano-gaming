import { withPartyEnv } from "@/lib/party/http/env";
import { matchCommand } from "@/lib/party/http/handlers";

/** POST /api/party/match/[command] — one Papelitos match command (see MATCH_COMMANDS). */
export async function POST(request: Request, { params }: { params: { command: string } }) {
  return withPartyEnv((env) => matchCommand(env, request, params.command));
}
