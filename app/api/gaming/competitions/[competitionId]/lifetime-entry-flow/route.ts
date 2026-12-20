import { handleReadRegistrationState } from "@/lib/gaming/competitions/lifetimeEntryHttp";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: { competitionId: string } }) {
  return handleReadRegistrationState(request, context?.params?.competitionId);
}
