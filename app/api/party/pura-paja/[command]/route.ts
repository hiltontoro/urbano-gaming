import { withPartyEnv } from "@/lib/party/http/env";
import { puraPajaCommand } from "@/lib/party/http/handlers";

/** POST /api/party/pura-paja/[command] — one Pura Paja match command (see PURA_PAJA_COMMAND_NAMES). */
export async function POST(request: Request, { params }: { params: { command: string } }) {
  return withPartyEnv((env) => puraPajaCommand(env, request, params.command));
}
