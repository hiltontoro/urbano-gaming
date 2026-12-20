import { handleTeamNameAvailability } from "@/lib/gaming/competitions/lifetimeHttp";

export const dynamic = "force-dynamic";

/** GET ?name=… — whether a team name is free, for the create form. Creation itself still decides. */
export async function GET(request: Request) {
  return handleTeamNameAvailability(request);
}
