import { withPartyEnv } from "@/lib/party/http/env";
import { sumazoCommand } from "@/lib/party/http/handlers";

/** POST /api/party/sumazo/[command] — one Sumazo match command (see SUMAZO_COMMAND_NAMES). */
export async function POST(request: Request, { params }: { params: { command: string } }) {
  return withPartyEnv((env) => sumazoCommand(env, request, params.command));
}
