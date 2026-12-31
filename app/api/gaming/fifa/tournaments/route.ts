import { NextResponse } from "next/server";
import { createFifaTournament, listFifaTournaments, readFifaTournamentInput } from "@/lib/gaming/fifa/commands";
import { fifaFailure, fifaRequest, jsonBody } from "@/lib/gaming/fifa/http";
import { approveOwnEarlyStart, startFailure, withStart } from "@/lib/gaming/organizers/commands";
import { buildOrganizerRepo, isUrbanoMember } from "@/lib/gaming/organizers/build";
import { SupabaseGamingRepository } from "@/lib/gaming/db/supabaseGamingRepository";

export const dynamic = "force-dynamic";

/** GET — what Competitions lists for the signed-in account (listFifaTournaments). */
export async function GET(request: Request) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  try {
    const member = await context.member();
    const lists = await listFifaTournaments(context.repo, { authUserId: context.authUserId, gamingMemberId: member?.gamingMemberId ?? null });
    // The organizer goes out by display name, never by account id.
    const members = new SupabaseGamingRepository(context.url, context.serviceKey);
    const names = new Map<string, Promise<string | null>>();
    const nameOf = (authUserId: string) => {
      if (!names.has(authUserId)) names.set(authUserId, members.resolveGamingMemberByAuthUserId(authUserId).then((m) => m?.displayName ?? null));
      return names.get(authUserId)!;
    };
    const shown = (list: typeof lists.open) =>
      Promise.all(list.map(async ({ hostAuthUserId, ...rest }) => ({ ...rest, organizerName: await nameOf(hostAuthUserId) })));
    return NextResponse.json({ organized: await shown(lists.organized), requested: await shown(lists.requested), joined: await shown(lists.joined), open: await shown(lists.open) });
  } catch (err) {
    return fifaFailure(err, "LIST_FIFA_TOURNAMENTS");
  }
}

/** POST — a virtual organizer opens a tournament. Body: { name, playerLimit, entryMode?, startsAt }. */
export async function POST(request: Request) {
  const context = await fifaRequest(request);
  if ("refusal" in context) return context.refusal;
  const body = await jsonBody(request);
  if (!body) return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });

  try {
    const member = await context.member();
    const organizers = buildOrganizerRepo({ url: context.url, serviceKey: context.serviceKey });
    if (!member || !(await organizers.kindsOf(member.gamingMemberId)).includes("VIRTUAL")) {
      return NextResponse.json({ error: "FIFA tournaments are created by virtual organizers.", code: "ORGANIZER_REQUIRED" }, { status: 403 });
    }
    // Everything is checked before an early-start approval is spent.
    const { name } = readFifaTournamentInput(body);
    await approveOwnEarlyStart(organizers, { gamingMemberId: member.gamingMemberId, kind: "VIRTUAL", name, startsAt: body.startsAt },
      isUrbanoMember({ url: context.url, serviceKey: context.serviceKey }, member.gamingMemberId));
    const tournament = await withStart(organizers, member.gamingMemberId, "VIRTUAL", body.startsAt, (startsAt) =>
      createFifaTournament(context.repo, context.authUserId, body, { startsAt })
    );
    return NextResponse.json({ code: tournament.code }, { status: 201 });
  } catch (err) {
    return startFailure(err) ?? fifaFailure(err, "CREATE_FIFA_TOURNAMENT");
  }
}
