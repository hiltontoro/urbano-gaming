import { withPartyEnv } from "@/lib/party/http/env";
import { impostorCommand } from "@/lib/party/http/handlers";

/** POST /api/party/impostor/[command] — one Impostor match command (see IMPOSTOR_COMMANDS). */
export async function POST(request: Request, { params }: { params: { command: string } }) {
  return withPartyEnv((env) => impostorCommand(env, request, params.command));
}
