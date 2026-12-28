import { withCruzaEnv } from "@/lib/cruza/http/env";
import { previewCruzaRoom } from "@/lib/cruza/http/handlers";

/** GET /api/cruza/rooms/[code]: the challenger's name, the turn time and whether there is room. */
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: { params: { code: string } }) {
  return withCruzaEnv((env) => previewCruzaRoom(env, params.code));
}
