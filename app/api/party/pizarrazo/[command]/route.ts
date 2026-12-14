import { withPartyEnv } from "@/lib/party/http/env";
import { pizarrazoCommand } from "@/lib/party/http/handlers";

/** POST /api/party/pizarrazo/[command] — one Pizarrazo match command (see PIZARRAZO_COMMANDS). */
export async function POST(request: Request, { params }: { params: { command: string } }) {
  return withPartyEnv((env) => pizarrazoCommand(env, request, params.command));
}
