import type { FifaRepository } from "../fifa/repository";
import type { OrganizerRepository } from "./repository";
import { isOrganizerKind, OrganizerInputError } from "./types";

/** What URBANO's tab in the Admin Portal reads and does. The route has already checked that the caller is URBANO. */
export interface OrganizerAdminDeps {
  organizers: OrganizerRepository;
  fifa: Pick<FifaRepository, "listStanding" | "cancel">;
  /** Soccer competitions without a champion that are not cancelled. */
  listCompetitions(): Promise<{ competitionId: string; name: string; state: string; organizerGamingMemberId: string; startsAt?: string }[]>;
  cancelCompetition(input: { competitionId: string; actorId: string; reason: string }): Promise<void>;
  findMember(username: string): Promise<{ gamingMemberId: string; displayName: string } | null>;
  nameOf(gamingMemberId: string): Promise<string | null>;
  nameOfAccount(authUserId: string): Promise<string | null>;
}

export async function organizerOverview(deps: OrganizerAdminDeps) {
  const [requests, permissions, fifa, competitions] = await Promise.all([
    deps.organizers.listRequests({ status: "PENDING" }),
    deps.organizers.listPermissions(),
    deps.fifa.listStanding(),
    deps.listCompetitions(),
  ]);
  const names = new Map<string, Promise<string>>();
  const named = (key: string, read: () => Promise<string | null>) => {
    if (!names.has(key)) names.set(key, read().then((name) => name ?? "Sin nombre"));
    return names.get(key)!;
  };
  const member = (id: string) => named("m" + id, () => deps.nameOf(id));
  const organizers = new Map<string, string[]>();
  for (const p of permissions) organizers.set(p.gamingMemberId, [...(organizers.get(p.gamingMemberId) ?? []), p.kind]);
  return {
    requests: await Promise.all(
      requests.map(async (r) => ({ requestId: r.requestId, who: await member(r.gamingMemberId), kind: r.kind, name: r.name, startsAt: r.startsAt }))
    ),
    organizers: await Promise.all([...organizers].map(async ([id, kinds]) => ({ username: await member(id), kinds }))),
    tournaments: [
      ...(await Promise.all(
        fifa.map(async (t) => ({
          type: "FIFA" as const,
          id: t.tournamentId,
          name: t.name,
          who: await named("a" + t.hostAuthUserId, () => deps.nameOfAccount(t.hostAuthUserId)),
          startsAt: t.startsAt,
          createdAt: t.createdAt,
        }))
      )),
      ...(await Promise.all(
        competitions.map(async (c) => ({
          type: "SOCCER" as const,
          id: c.competitionId,
          name: c.name,
          who: await member(c.organizerGamingMemberId),
          startsAt: c.startsAt ?? null,
          createdAt: null,
        }))
      )),
    ],
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: unknown) => {
  if (typeof value !== "string" || !UUID.test(value)) throw new OrganizerInputError("That is no longer there.");
  return value;
};

export async function organizerAction(deps: OrganizerAdminDeps, actorId: string, input: Record<string, unknown>) {
  if (input.action === "DECIDE") {
    if (typeof input.accept !== "boolean") throw new OrganizerInputError("Choose an answer.");
    if (!(await deps.organizers.decideRequest({ requestId: id(input.requestId), accept: input.accept, decidedBy: actorId }))) {
      throw new OrganizerInputError("That request was already answered.");
    }
    return;
  }
  if (input.action === "GRANT" || input.action === "REVOKE") {
    if (!isOrganizerKind(input.kind)) throw new OrganizerInputError("Choose virtual or in person.");
    const username = typeof input.username === "string" ? input.username.trim() : "";
    const member = username ? await deps.findMember(username) : null;
    if (!member) throw new OrganizerInputError("There is no account with that username.");
    if (input.action === "GRANT") await deps.organizers.grant({ gamingMemberId: member.gamingMemberId, kind: input.kind, grantedBy: actorId });
    else await deps.organizers.revoke({ gamingMemberId: member.gamingMemberId, kind: input.kind });
    return;
  }
  if (input.action === "CANCEL") {
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (!reason || reason.length > 200) throw new OrganizerInputError("Write the reason, up to 200 characters.");
    if (input.type === "FIFA") {
      if (!(await deps.fifa.cancel({ tournamentId: id(input.id), reason }))) throw new OrganizerInputError("That tournament was already cancelled.");
    } else if (input.type === "SOCCER") {
      await deps.cancelCompetition({ competitionId: id(input.id), actorId, reason });
    } else throw new OrganizerInputError("Choose a tournament.");
    return;
  }
  throw new OrganizerInputError("Unknown action.");
}
