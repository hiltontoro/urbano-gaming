import { withPartyEnv } from "@/lib/party/http/env";
import { confesionesCommand } from "@/lib/party/http/handlers";

/** POST /api/party/confesiones/[command] — one Confesiones match command (see CONFESIONES_COMMAND_NAMES). */
export async function POST(request: Request, { params }: { params: { command: string } }) {
  return withPartyEnv((env) => confesionesCommand(env, request, params.command));
}
