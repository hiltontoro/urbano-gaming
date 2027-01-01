import type { PredictionsRepository } from "@/lib/gaming/predictions/db/predictionsRepository";
import { excludeFixtures } from "@/lib/gaming/predictions/fixtureExclusion";
import { hasLadderPrizes, maxLadderLevel, THREE_LEVEL_PREDICTION_CONTRACT } from "@/lib/gaming/predictions/prizeLadder";
import type { MatchRecord, PrizeQualificationDetailRecord } from "@/lib/gaming/predictions/types";
import { PUBLIC_CODE_PATTERN, assignPublicCodes } from "@/lib/gaming/redemption-station/publicCode";

import type { CanjeRepository } from "./db/canjeRepository";
import { CANJE_REFUSALS, CanjeError, REDEEM_REFUSAL_TEXT } from "./types";

export interface CanjeDeps {
  canjes: CanjeRepository;
  predictions: PredictionsRepository;
  now?: () => Date;
}

/** Winners of matches older than this are no longer listed (they stay in the records). */
const HISTORY_DAYS = 90;

const nowOf = (deps: CanjeDeps) => (deps.now ?? (() => new Date()))();
const oneLine = (text: string | null) => (text ?? "").normalize("NFC").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
const refuse = (code: keyof typeof CANJE_REFUSALS) => new CanjeError(CANJE_REFUSALS[code]![0], CANJE_REFUSALS[code]![1]);

export function cleanLabels(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 4 || !value.every((v) => typeof v === "string")) throw refuse("CANJE_PRIZES_INVALID");
  const labels = (value as string[]).map((v) => oneLine(v));
  while (labels.length > 0 && labels[labels.length - 1] === "") labels.pop();
  if (labels.some((label) => label === "" || [...label].length > 80)) throw refuse("CANJE_PRIZES_INVALID");
  return labels;
}

/** The code as a person types it: with or without "CL-", in any case. null if it cannot be one. */
export function cleanCode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const compact = value.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/^CL(?=.{6}$)/, "");
  const code = "CL-" + compact;
  return PUBLIC_CODE_PATTERN.test(code) ? code : null;
}

export interface CanjeMatchView {
  venueActivationId: string;
  matchId: string;
  title: string;
  kickoffAt: string;
  /** How many prize levels this match admits. */
  maxLevel: number;
  /** Level 1 is a raffle entry, not something handed over at the counter. */
  firstLevelIsRaffle: boolean;
  labels: string[];
  /** There are participations: the prizes can no longer change. */
  locked: boolean;
}

export interface CanjePrizeView {
  code: string;
  displayName: string;
  prizeLabel: string;
  match: string;
  status: "PENDING" | "REDEEMED" | "UNAVAILABLE";
  redeemedAt: string | null;
}

export interface CanjeVenueView {
  venueId: string;
  name: string;
  defaults: string[];
  matches: CanjeMatchView[];
  prizes: CanjePrizeView[];
}

function statusOf(q: PrizeQualificationDetailRecord): CanjePrizeView["status"] {
  if (q.redeemedAt !== null) return "REDEEMED";
  if (q.supersededAt !== null || q.fulfilledByPrizeQualificationId !== null || (q.heldAt !== null && q.releasedAt === null)) return "UNAVAILABLE";
  return "PENDING";
}

interface Listed {
  view: CanjePrizeView;
  venueId: string;
  prizeQualificationId: string;
}

/** The upcoming matches and the winners of the given businesses. Only what the counter needs: no e-mail, no phone, no internal ids of people. */
async function read(deps: CanjeDeps, venueIds: string[]): Promise<{ venues: CanjeVenueView[]; listed: Listed[] }> {
  const { predictions, canjes } = deps;
  const now = nowOf(deps).getTime();
  const since = now - HISTORY_DAYS * 24 * 3600_000;
  const matches = (await predictions.listMatches()).filter((m) => new Date(m.kickoffAt).getTime() >= since && hasLadderPrizes(m.predictionContract));
  const matchById = new Map(matches.map((m) => [m.matchId, m]));
  const activations = (await predictions.listVenueActivationsForMatches(matches.map((m) => m.matchId))).filter((a) => venueIds.includes(a.venueId));
  const tiers = await predictions.listPrizeTiersForActivations(activations.map((a) => a.venueActivationId));
  const teams = await predictions.getTeamsByIds(matches.flatMap((m) => [m.homeTeamId, m.awayTeamId]));
  const teamName = new Map(teams.map((t) => [t.teamId, t.name]));
  const title = (m: MatchRecord) => `${teamName.get(m.homeTeamId) ?? "Local"} vs ${teamName.get(m.awayTeamId) ?? "Visitante"}`;
  const defaults = await canjes.listVenuePrizes(venueIds);
  const upcoming = activations.filter((a) => {
    const match = matchById.get(a.matchId)!;
    return a.enabled && match.cancelledAt === null && new Date(match.kickoffAt).getTime() > now;
  });
  const locked = await canjes.activationsWithPredictions(upcoming.map((a) => a.venueActivationId));

  const details = (await Promise.all(activations.map((a) => predictions.listQualificationDetailsForActivation(a.venueActivationId)))).flat();
  const codes = assignPublicCodes(details.map((d) => d.prizeQualificationId));
  const tierById = new Map(tiers.map((t) => [t.prizeTierId, t]));
  const activationById = new Map(activations.map((a) => [a.venueActivationId, a]));
  const listed: Listed[] = details
    .filter((d) => {
      // a level-1 entry of the three-level contract is a raffle ticket: nothing to hand over
      const match = matchById.get(activationById.get(d.venueActivationId)!.matchId)!;
      return !(match.predictionContract === THREE_LEVEL_PREDICTION_CONTRACT && tierById.get(d.prizeTierId)?.ladderLevel === 1);
    })
    .map((d) => {
      const activation = activationById.get(d.venueActivationId)!;
      return {
        venueId: activation.venueId,
        prizeQualificationId: d.prizeQualificationId,
        view: {
          code: codes.get(d.prizeQualificationId)!,
          displayName: oneLine(d.memberDisplayName) || "Sin nombre",
          prizeLabel: oneLine(d.redeemedPrizeLabel ?? d.prizeLabel) || "Premio",
          match: title(matchById.get(activation.matchId)!),
          status: statusOf(d),
          redeemedAt: d.redeemedAt,
        },
      };
    })
    .sort((a, b) => a.view.displayName.localeCompare(b.view.displayName, "es") || a.view.code.localeCompare(b.view.code));

  const venues: CanjeVenueView[] = [];
  for (const venueId of venueIds) {
    const venue = await predictions.getVenueById(venueId);
    if (!venue) continue;
    venues.push({
      venueId,
      name: venue.name,
      defaults: defaults.filter((d) => d.venueId === venueId).sort((a, b) => a.ladderLevel - b.ladderLevel).map((d) => d.prizeLabel),
      matches: upcoming
        .filter((a) => a.venueId === venueId)
        .map((a) => {
          const match = matchById.get(a.matchId)!;
          return {
            venueActivationId: a.venueActivationId,
            matchId: a.matchId,
            title: title(match),
            kickoffAt: match.kickoffAt,
            maxLevel: maxLadderLevel(match.predictionContract),
            firstLevelIsRaffle: match.predictionContract === THREE_LEVEL_PREDICTION_CONTRACT,
            labels: tiers.filter((t) => t.venueActivationId === a.venueActivationId && t.ladderLevel !== null).sort((x, y) => x.ladderLevel! - y.ladderLevel!).map((t) => t.prizeLabel),
            locked: locked.has(a.venueActivationId),
          };
        })
        .sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt)),
      prizes: listed.filter((l) => l.venueId === venueId).map((l) => l.view),
    });
  }
  return { venues, listed };
}

async function venuesOfMember(deps: CanjeDeps, gamingMemberId: string): Promise<string[]> {
  if (await deps.canjes.isOperator(gamingMemberId)) {
    return excludeFixtures(await deps.predictions.listVenues(), "venues", (v) => v.venueId).map((v) => v.venueId);
  }
  const staff = await deps.canjes.listActiveStaffForMember(gamingMemberId);
  if (staff.length === 0) throw new CanjeError(403, "Esta cuenta no tiene acceso a ningún comercio. Pedilo a URBANO.");
  return [...new Set(staff.map((s) => s.venueId))];
}

// ---- the employee ---------------------------------------------------------------------------------------------------------------

export async function portalFor(deps: CanjeDeps, gamingMemberId: string): Promise<CanjeVenueView[]> {
  return (await read(deps, await venuesOfMember(deps, gamingMemberId))).venues;
}

export async function redeemByCode(deps: CanjeDeps, gamingMemberId: string, input: { code: unknown; confirm: unknown }) {
  if (input.confirm !== true) throw new CanjeError(400, "Confirmá que ya entregaste el premio.");
  const venueIds = await venuesOfMember(deps, gamingMemberId);
  const code = cleanCode(input.code);
  const found = code ? (await read(deps, venueIds)).listed.find((l) => l.view.code === code) : undefined;
  if (!found) throw new CanjeError(404, "Ese código no es un premio de tu comercio.");
  const result = await deps.canjes.redeem(gamingMemberId, found.prizeQualificationId);
  if (result.outcome === "REFUSED" || result.redeemedAt === null) {
    throw new CanjeError(409, REDEEM_REFUSAL_TEXT[result.refusal ?? "HELD"]);
  }
  return { outcome: result.outcome, prize: { ...found.view, status: "REDEEMED" as const, redeemedAt: result.redeemedAt } };
}

/** An employee (or URBANO) changes what one business offers on one match. Storage checks who, when and the freeze. */
export async function setMatchPrizes(deps: CanjeDeps, actorId: string, input: { venueActivationId: unknown; labels: unknown }) {
  if (typeof input.venueActivationId !== "string") throw refuse("CANJE_MATCH_NOT_FOUND");
  const labels = cleanLabels(input.labels);
  if (labels.length === 0) throw refuse("CANJE_PRIZES_INVALID");
  await deps.canjes.setActivationPrizes(actorId, input.venueActivationId, labels);
}

// ---- URBANO (the route has already required OPERATIONAL) ---------------------------------------------------------------------------

export async function adminOverview(deps: CanjeDeps, emailsOf: (gamingMemberIds: string[]) => Promise<Map<string, string>>) {
  const all = excludeFixtures(await deps.predictions.listVenues(), "venues", (v) => v.venueId);
  const { venues } = await read(deps, all.map((v) => v.venueId));
  const staff = await deps.canjes.listActiveStaffForVenues(all.map((v) => v.venueId));
  const emails = await emailsOf([...new Set(staff.map((s) => s.gamingMemberId))]);
  const now = nowOf(deps).getTime();
  const matches = excludeFixtures(await deps.predictions.listMatches(), "matches", (m) => m.matchId).filter(
    (m) => m.cancelledAt === null && new Date(m.kickoffAt).getTime() > now && hasLadderPrizes(m.predictionContract)
  );
  const teams = await deps.predictions.getTeamsByIds(matches.flatMap((m) => [m.homeTeamId, m.awayTeamId]));
  const teamName = new Map(teams.map((t) => [t.teamId, t.name]));
  return {
    matches: matches
      .sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt))
      .map((m) => ({ matchId: m.matchId, title: `${teamName.get(m.homeTeamId) ?? "Local"} vs ${teamName.get(m.awayTeamId) ?? "Visitante"}`, kickoffAt: m.kickoffAt })),
    venues: venues.map((v) => ({
      ...v,
      staff: staff.filter((s) => s.venueId === v.venueId).map((s) => ({ staffId: s.staffId, email: emails.get(s.gamingMemberId) ?? "(sin correo)" })),
    })),
  };
}

export async function setDefaults(deps: CanjeDeps, venueId: unknown, labels: unknown) {
  if (typeof venueId !== "string" || !(await deps.predictions.getVenueById(venueId))) throw refuse("CANJE_VENUE_NOT_FOUND");
  await deps.canjes.setVenuePrizes(venueId, cleanLabels(labels));
}

export async function grantAccess(deps: CanjeDeps, actorId: string, venueId: unknown, email: unknown) {
  if (typeof venueId !== "string") throw refuse("CANJE_VENUE_NOT_FOUND");
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(email.trim())) throw new CanjeError(400, "Escribí el correo de la cuenta.");
  await deps.canjes.grantStaff(actorId, venueId, email.trim());
}

export async function removeAccess(deps: CanjeDeps, actorId: string, venueId: unknown, staffId: unknown) {
  if (typeof venueId !== "string" || typeof staffId !== "string") throw new CanjeError(400, "Falta a quién quitar el acceso.");
  await deps.canjes.revokeStaff(actorId, venueId, staffId);
}

/** Puts a business on a match with its usual prizes (as many levels as the match admits). If it was already there, nothing changes. */
export async function addVenueToMatch(deps: CanjeDeps, actorId: string, venueId: unknown, matchId: unknown) {
  if (typeof venueId !== "string" || !(await deps.predictions.getVenueById(venueId))) throw refuse("CANJE_VENUE_NOT_FOUND");
  const match = typeof matchId === "string" ? await deps.predictions.getMatchById(matchId) : null;
  if (!match || !hasLadderPrizes(match.predictionContract)) throw new CanjeError(404, "Ese partido no está disponible.");
  if (match.cancelledAt !== null || new Date(match.kickoffAt).getTime() <= nowOf(deps).getTime()) throw refuse("CANJE_MATCH_CLOSED");
  const labels = (await deps.canjes.listVenuePrizes([venueId]))
    .sort((a, b) => a.ladderLevel - b.ladderLevel)
    .map((p) => p.prizeLabel)
    .slice(0, maxLadderLevel(match.predictionContract));
  if (labels.length === 0) throw new CanjeError(409, "Primero guardá los premios habituales del comercio.");
  const existing = (await deps.predictions.listVenueActivationsForMatch(match.matchId)).find((a) => a.venueId === venueId);
  if (existing?.enabled) throw new CanjeError(409, "El comercio ya está en ese partido: cambiá sus premios abajo.");
  // a business that was taken off comes back on the same activation; prizes people already accepted stay as they were
  const activation = existing
    ? await deps.predictions.setVenueActivationEnabled(existing.venueActivationId, true)
    : await deps.predictions.createVenueActivation({ matchId: match.matchId, venueId });
  if (existing && (await deps.canjes.activationsWithPredictions([activation.venueActivationId])).size > 0) return;
  await deps.canjes.setActivationPrizes(actorId, activation.venueActivationId, labels);
}

/** Takes a business off a match nobody has played at it yet. */
export async function removeVenueFromMatch(deps: CanjeDeps, venueActivationId: unknown) {
  const activation = typeof venueActivationId === "string" ? await deps.predictions.getVenueActivationById(venueActivationId) : null;
  if (!activation) throw refuse("CANJE_MATCH_NOT_FOUND");
  const match = await deps.predictions.getMatchById(activation.matchId);
  if (!match || new Date(match.kickoffAt).getTime() <= nowOf(deps).getTime()) throw new CanjeError(409, "Ese partido ya empezó: el comercio se queda.");
  if ((await deps.canjes.activationsWithPredictions([activation.venueActivationId])).size > 0) {
    throw new CanjeError(409, "Ya hay participaciones en este comercio: no se puede quitar del partido.");
  }
  await deps.predictions.setVenueActivationEnabled(activation.venueActivationId, false);
}
