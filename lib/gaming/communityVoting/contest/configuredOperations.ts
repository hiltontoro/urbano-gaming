import { CommunityVotingError, isUuidLike } from "../types";
import { prepareStationPhoto } from "../rounds/operations";
import { parseCaptureFields } from "../rounds/photoCapture";
import type { PhotoCaptureResult } from "../rounds/photoCapture";
import type { OperatorContext } from "../rounds/types";
import { parseConfigPatch } from "./contestConfig";
import { legacyDefinition } from "./definitions";
import type { ContestDefinition } from "./definitions";
import { SCHEDULE_FIELDS, describeInstant, resolveSchedule } from "./localTime";
import type { LocalScheduleInput, ResolvedInstant, ResolvedSchedule } from "./localTime";
import type { OperatorContestFacts, SupabaseContestRepository } from "./supabaseContestRepository";
import type { ContestEntryMedia } from "./definitions";

/**
 * Operator operations of a CONFIGURED contest: the definition, the draft edit, the one schedule (with its preview in the contest's zone), and the
 * capture of a station photograph. Thin, like every operation of the module: each validates the SHAPE of a request, converts what only this layer can
 * convert (local times in the contest's zone), and hands ONE atomic operation to the repository. The database is the authority for every rule
 * (host token, designated operator, completeness, the freeze at the opening, the single schedule, retention).
 *
 * RETENTION IS FIXED for every configured contest: seven periods of 24 hours after the last scheduled voting close. It is shown, never configured.
 */

const invalid = (message: string) => new CommunityVotingError("INVALID_REQUEST", message);
function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid("A JSON object body is required.");
  return body as Record<string, unknown>;
}

export const RETENTION = { periods: 7, periodHours: 24, basis: "LAST_SCHEDULED_VOTING_CLOSE" } as const;
const RETENTION_MS = RETENTION.periods * RETENTION.periodHours * 3_600_000;

/** The deletion date for a given last close: the same arithmetic the database uses (exact hours, never calendar days). */
export function retentionDueFrom(votingClosesAtIso: string): string {
  return new Date(Date.parse(votingClosesAtIso) + RETENTION_MS).toISOString();
}

// ---------------------------------------------------------------- the definition

export interface ContestBody {
  contestId: string;
  legacy: boolean;
  name: string | null;
  timeZone: string;
  /** What the entries are made of. Present for a configured contest only: the historical contest's answer has no such field, exactly as before. */
  entryMedia?: ContestEntryMedia;
  categories: Array<{ categoryKey: string; displayName: string; position: number; kind: "INDIVIDUAL" | "GROUP"; prompt: string | null; instanceId: string | null }>;
  purpose: "LIVE" | "REHEARSAL";
  frozen: boolean;
  complete: boolean;
  missing: string[];
  registrationOpened: boolean;
  retention: typeof RETENTION;
  retentionDueAt: string | null;
  schedule: ScheduleView | null;
}

export interface ScheduleView {
  zone: string;
  status: "TENTATIVE" | "CONFIRMED";
  instants: Partial<Record<(typeof SCHEDULE_FIELDS)[number], ResolvedInstant>>;
  votingCrossesMidnight: boolean | null;
}

/** The saved schedule as the operator reads it: each instant in the contest's zone (date, time, offset, UTC). Null while nothing is saved. */
function scheduleView(saved: OperatorContestFacts["schedule"], zone: string): ScheduleView | null {
  if (!saved || SCHEDULE_FIELDS.every((f) => saved[f] === null)) return null;
  const instants: ScheduleView["instants"] = {};
  for (const f of SCHEDULE_FIELDS) if (saved[f]) instants[f] = describeInstant(saved[f] as string, zone);
  const opens = instants.votingOpensAt;
  const closes = instants.votingClosesAt;
  return { zone, status: saved.status, instants, votingCrossesMidnight: opens && closes ? closes.date > opens.date : null };
}

async function contestBody(repo: SupabaseContestRepository, ctx: OperatorContext): Promise<ContestBody> {
  const found = await repo.readOperatorContest(ctx);
  if (found.legacy) {
    // The historical contest has no editable configuration: its definition is the constants', frozen by construction.
    const def = legacyDefinition(found.contestId);
    const refs = await repo.readContestCategories(found.contestId);
    const instanceOf = new Map(refs.map((r) => [r.categoryKey, r.instanceId]));
    return {
      contestId: def.contestId,
      legacy: true,
      name: null,
      timeZone: def.timeZone,
      categories: def.categories.map((c) => ({ categoryKey: c.key, displayName: c.name.es, position: c.position, kind: c.kind, prompt: c.prompt?.es ?? null, instanceId: instanceOf.get(c.key) ?? null })),
      purpose: refs[0]?.purpose ?? "LIVE",
      frozen: true,
      complete: refs.length === def.categories.length,
      missing: [],
      registrationOpened: refs[0]?.registrationOpened === true,
      retention: RETENTION,
      retentionDueAt: null,
      schedule: null,
    };
  }
  const { definition, operator } = found;
  return {
    contestId: definition.contestId,
    legacy: false,
    name: definition.name,
    timeZone: definition.timeZone,
    entryMedia: definition.entryMedia,
    categories: definition.categories.map((c) => ({ categoryKey: c.key, displayName: c.name.es, position: c.position, kind: c.kind, prompt: c.prompt?.es ?? null, instanceId: operator.instanceIds[c.key] ?? null })),
    purpose: operator.purpose,
    frozen: operator.frozen,
    complete: operator.complete,
    missing: operator.missing,
    registrationOpened: operator.registrationOpened,
    retention: RETENTION,
    retentionDueAt: operator.retentionDueAt,
    schedule: scheduleView(operator.schedule, definition.timeZone),
  };
}

/** GET …/operator/config — the definition of the contest this round belongs to (a legacy contest answers with its constants, `legacy: true`, `frozen: true`). */
export async function getOperatorConfig(repo: SupabaseContestRepository, ctx: OperatorContext) {
  return { contest: await contestBody(repo, ctx) };
}

/** PUT …/operator/config — the edit of a DRAFT. Registers the act; the database refuses it once registration has opened. Answers like the GET. */
export async function saveOperatorConfig(repo: SupabaseContestRepository, ctx: OperatorContext, body: unknown) {
  const patch = parseConfigPatch(asObject(body));
  const before = await repo.readOperatorContest(ctx);
  if (before.legacy) throw new CommunityVotingError("WRONG_ROUND", "A legacy contest has no editable configuration.");
  await repo.saveContestConfig({ ...ctx, name: patch.name, timeZone: patch.timeZone, categories: patch.categories });
  return { contest: await contestBody(repo, ctx) };
}

// ---------------------------------------------------------------- the schedule

export interface SchedulePreview {
  zone: string;
  instants: ResolvedSchedule["instants"];
  votingCrossesMidnight: boolean;
  localDates: ResolvedSchedule["localDates"];
  retentionDueAt: string;
  /** The deletion date, in the contest's zone (the same instant the database will compute). */
  retentionDue: ResolvedInstant;
}

function previewOf(resolved: ResolvedSchedule): SchedulePreview {
  const dueAt = retentionDueFrom(resolved.instants.votingClosesAt.utc);
  return { zone: resolved.zone, instants: resolved.instants, votingCrossesMidnight: resolved.votingCrossesMidnight, localDates: resolved.localDates, retentionDueAt: dueAt, retentionDue: describeInstant(dueAt, resolved.zone) };
}

async function zoneOf(repo: SupabaseContestRepository, ctx: OperatorContext): Promise<string> {
  const found = await repo.readOperatorContest(ctx);
  if (found.legacy) throw new CommunityVotingError("WRONG_ROUND", "A legacy contest keeps its schedule per category.");
  return found.definition.timeZone;
}

/** The times a person reviewed are meant in one zone. If the contest's zone is another by now, nothing is converted with it behind their back. */
function requireSameZone(reviewed: string, current: string): void {
  if (reviewed !== current) throw new CommunityVotingError("TIME_ZONE_CHANGED", "The time zone of the contest changed. Review the schedule again.");
}

/**
 * GET …/operator/contest-schedule. Without parameters: the SAVED schedule in the contest's zone. With the four proposed local times as parameters
 * (`YYYY-MM-DDTHH:mm`, the offset optional; a `+` must be percent-encoded): a PREVIEW that saves nothing — each instant's local date and time, zone,
 * offset and UTC instant, whether the voting crosses local midnight, and the date the contest's data will be deleted. A preview may say the zone the
 * person is looking at (`timeZone`): if the contest's zone is another by now, it answers TIME_ZONE_CHANGED instead of converting with it.
 */
export async function getContestSchedule(repo: SupabaseContestRepository, ctx: OperatorContext, query: URLSearchParams) {
  const proposed = SCHEDULE_FIELDS.filter((f) => query.has(f));
  if (proposed.length === 0) {
    if ([...query.keys()].length > 0) throw invalid("Unknown parameter.");
    const found = await repo.readOperatorContest(ctx);
    if (found.legacy) throw new CommunityVotingError("WRONG_ROUND", "A legacy contest keeps its schedule per category.");
    return { schedule: scheduleView(found.operator.schedule, found.definition.timeZone), retentionDueAt: found.operator.retentionDueAt };
  }
  for (const key of query.keys()) if (key !== "timeZone" && !(SCHEDULE_FIELDS as readonly string[]).includes(key)) throw invalid("Unknown parameter.");
  if (proposed.length !== SCHEDULE_FIELDS.length) throw invalid("A preview needs all four times: registrationOpensAt, contestantCutoffAt, votingOpensAt, votingClosesAt.");
  const zone = await zoneOf(repo, ctx);
  const reviewed = query.get("timeZone");
  if (reviewed !== null) requireSameZone(reviewed, zone);
  const input = Object.fromEntries(SCHEDULE_FIELDS.map((f) => [f, query.get(f)])) as LocalScheduleInput;
  return { preview: previewOf(resolveSchedule(input, zone)) };
}

/**
 * PUT …/operator/contest-schedule — the contest's ONE schedule, in one transaction, for every category. The four times are local to the zone the person
 * reviewed them in, which the request says in `timeZone` (the preview's format), and ALL are required. A zone that is no longer the contest's answers
 * TIME_ZONE_CHANGED here, and the database refuses it again under its locks if it changes between this read and the write. It opens nothing; the
 * database refuses it once registration has opened.
 */
export async function saveContestSchedule(repo: SupabaseContestRepository, ctx: OperatorContext, body: unknown) {
  const b = asObject(body);
  for (const key of Object.keys(b)) if (key !== "status" && key !== "timeZone" && !(SCHEDULE_FIELDS as readonly string[]).includes(key)) throw invalid(`${key} is not part of the schedule.`);
  if (b.status !== "TENTATIVE" && b.status !== "CONFIRMED") throw invalid("status must be TENTATIVE or CONFIRMED.");
  if (typeof b.timeZone !== "string" || b.timeZone === "") throw invalid("timeZone must say the zone the times were reviewed in.");
  const zone = await zoneOf(repo, ctx);
  requireSameZone(b.timeZone, zone);
  const resolved = resolveSchedule(b as LocalScheduleInput, zone);
  const saved = await repo.saveContestSchedule({
    ...ctx,
    registrationOpensAt: resolved.instants.registrationOpensAt.utc,
    contestantCutoffAt: resolved.instants.contestantCutoffAt.utc,
    votingOpensAt: resolved.instants.votingOpensAt.utc,
    votingClosesAt: resolved.instants.votingClosesAt.utc,
    status: b.status,
    expectedTimeZone: zone,
  });
  return { schedule: { ...previewOf(resolved), status: saved.status, updatedAt: saved.updatedAt }, retentionDueAt: saved.retentionDueAt };
}

// ---------------------------------------------------------------- the capture of a station photograph

/**
 * POST …/operator/entries/[entryId]/photo of a CONFIGURED contest: the photograph is CAPTURED, not merely uploaded. The body is the legacy
 * `{ fullImage, thumbImage }` plus `captureId` (created once per intentional capture) and `expectedPhotoId` (the photograph the client believed was
 * current, or null). The server fingerprints what it received BEFORE re-encoding it and rebuilds both renditions without metadata; the database answers a
 * repeat of an applied capture from its ledger, writing nothing. `repo` must be the concrete repository: the capture is not part of the shared interface.
 */
export async function captureEntryPhoto(repo: SupabaseContestRepository, ctx: OperatorContext, entryId: unknown, body: unknown): Promise<PhotoCaptureResult> {
  const b = asObject(body);
  if (!isUuidLike(entryId)) throw new CommunityVotingError("ENTRY_NOT_FOUND", "This event has no such entry.");
  const fields = parseCaptureFields(b);
  const photo = prepareStationPhoto(b);
  return repo.captureEntryPhoto({ ...ctx, entryId, ...fields, ...photo });
}

export type { ContestDefinition };
