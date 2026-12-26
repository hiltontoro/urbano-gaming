import { withLineaEnv } from "@/lib/linea/http/env";
import { previewLineaRoom } from "@/lib/linea/http/handlers";

/** GET /api/linea/rooms/[code]: the challenger's name and whether there is room. */
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: { params: { code: string } }) {
  return withLineaEnv((env) => previewLineaRoom(env, params.code));
}
