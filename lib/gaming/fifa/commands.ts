import { randomInt, randomUUID } from "crypto";
import { generateRoomCode } from "../../session/roomCode";
import { buildBracket, FIFA_MAX_PLAYERS, FIFA_MIN_PLAYERS } from "./bracket";
import type { FifaPhotoStore, FifaRepository } from "./repository";
import {
  FifaAccessDeniedError,
  FifaCancelledError,
  FifaChangedError,
  FifaNotStartedError,
  FifaCodeCollisionError,
  FifaInputError,
  FifaMatchNotOpenError,
  FifaNotYourMatchError,
  FifaGamertagRequiredError,
  FifaPhotoNotFoundError,
  FifaRequestNotFoundError,
  FifaTooFewPlayersError,
  FifaTournamentNotFoundError,
  type FifaReport,
  type FifaResult,
  type FifaGamertag,
  type FifaTournamentRecord,
} from "./types";

const MAX_NAME_LENGTH = 80;
const MAX_CODE_RETRIES = 5;
const MAX_GOALS = 99;

/** What a new tournament is asked for, checked; throws FifaInputError. */
export function readFifaTournamentInput(input: { name?: unknown; playerLimit?: unknown; entryMode?: unknown }) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) throw new FifaInputError(`The name is needed, up to ${MAX_NAME_LENGTH} characters.`);
  const playerLimit = input.playerLimit;
  if (typeof playerLimit !== "number" || !Number.isInteger(playerLimit) || playerLimit < FIFA_MIN_PLAYERS || playerLimit > FIFA_MAX_PLAYERS) {
    throw new FifaInputError(`Players must be a whole number between ${FIFA_MIN_PLAYERS} and ${FIFA_MAX_PLAYERS}.`);
  }
  const entryMode = input.entryMode ?? "APPROVAL";
  if (entryMode !== "APPROVAL" && entryMode !== "DIRECT") throw new FifaInputError("Choose how players get in.");
  return { name, playerLimit, entryMode: entryMode as "APPROVAL" | "DIRECT" };
}

/** Who may create one, and how soon it may start, is decided by the caller (lib/gaming/organizers). */
export async function createFifaTournament(
  repo: FifaRepository,
  hostAuthUserId: string,
  input: { name?: unknown; playerLimit?: unknown; entryMode?: unknown },
  options: { startsAt?: string | null } = {}
): Promise<FifaTournamentRecord> {
  const { name, playerLimit, entryMode } = readFifaTournamentInput(input);
  for (let attempt = 0; attempt < MAX_CODE_RETRIES; attempt++) {
    const record: FifaTournamentRecord = {
      tournamentId: randomUUID(),
      code: generateRoomCode(),
      hostAuthUserId,
      name,
      playerLimit,
      entryMode,
      drawn: false,
      version: 0,
      createdAt: new Date().toISOString(),
      startsAt: options.startsAt ?? null,
      cancelledAt: null,
      cancelReason: null,
    };
    try {
      await repo.create(record);
      return record;
    } catch (err) {
      if (!(err instanceof FifaCodeCollisionError)) throw err;
    }
  }
  throw new Error("Failed to allocate a unique tournament code.");
}

export async function findFifaTournament(repo: FifaRepository, code: string): Promise<FifaTournamentRecord> {
  const tournament = await repo.getByCode(code.trim().toUpperCase());
  if (!tournament) throw new FifaTournamentNotFoundError();
  return tournament;
}

// PlayStation: 3-16, starts with a letter. Xbox: letters in any script, digits and spaces, maybe with its #number.
const GAMERTAG = {
  PS5: /^[A-Za-z][A-Za-z0-9_-]{2,15}$/,
  XBOX: /^\p{L}[\p{L}\p{M}\p{N} ]{0,15}(#\d{1,6})?$/u,
};

export async function saveFifaGamertag(
  repo: FifaRepository,
  gamingMemberId: string,
  input: { platform?: unknown; gamertag?: unknown }
): Promise<FifaGamertag> {
  if (input.platform !== "PS5" && input.platform !== "XBOX") throw new FifaInputError("Choose your console.");
  const gamertag = typeof input.gamertag === "string" ? input.gamertag.trim().replace(/ +/g, " ") : "";
  if (!GAMERTAG[input.platform].test(gamertag)) throw new FifaInputError("That gamertag is not valid for that console.");
  const saved = { platform: input.platform as FifaGamertag["platform"], gamertag };
  await repo.saveGamertag(gamingMemberId, saved);
  return saved;
}

export async function registerForFifaTournament(repo: FifaRepository, code: string, member: { gamingMemberId: string; displayName: string }) {
  const tournament = await findFifaTournament(repo, code);
  notCancelled(tournament);
  if (!(await repo.getGamertags([member.gamingMemberId])).has(member.gamingMemberId)) throw new FifaGamertagRequiredError();
  return repo.join({
    tournamentId: tournament.tournamentId,
    gamingMemberId: member.gamingMemberId,
    displayName: member.displayName.trim().slice(0, 40),
  });
}

export async function leaveFifaTournament(repo: FifaRepository, code: string, gamingMemberId: string) {
  const tournament = await findFifaTournament(repo, code);
  await repo.unregister({ tournamentId: tournament.tournamentId, gamingMemberId });
}

function notCancelled(tournament: FifaTournamentRecord) {
  if (tournament.cancelledAt) throw new FifaCancelledError();
}

async function ownTournament(repo: FifaRepository, code: string, hostAuthUserId: string) {
  const tournament = await findFifaTournament(repo, code);
  if (tournament.hostAuthUserId !== hostAuthUserId) throw new FifaAccessDeniedError();
  notCancelled(tournament);
  return tournament;
}

/** The organizer calls their own tournament off, until it has a champion. */
export async function cancelOwnFifaTournament(repo: FifaRepository, code: string, hostAuthUserId: string, reason: unknown) {
  const tournament = await ownTournament(repo, code, hostAuthUserId);
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why || why.length > 200) throw new FifaInputError("Write the reason, up to 200 characters.");
  if (tournament.drawn) {
    const [entries, results] = await Promise.all([repo.listEntries(tournament.tournamentId), repo.listResults(tournament.tournamentId)]);
    const bracket = buildBracket(entries.length, results);
    if (bracket.length && bracket[bracket.length - 1][0].winner !== null) throw new FifaInputError("A finished tournament stays finished.");
  }
  if (!(await repo.cancel({ tournamentId: tournament.tournamentId, reason: why }))) throw new FifaCancelledError();
}

/** The organizer accepts a request, or does not. */
export async function decideFifaRequest(repo: FifaRepository, code: string, hostAuthUserId: string, input: { requestId?: unknown; accept?: unknown }) {
  const tournament = await ownTournament(repo, code, hostAuthUserId);
  if (typeof input.requestId !== "string" || typeof input.accept !== "boolean") throw new FifaInputError("Choose a request and an answer.");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.requestId)) throw new FifaRequestNotFoundError();
  await repo.decideRequest({ tournamentId: tournament.tournamentId, requestId: input.requestId, accept: input.accept });
}

/** A real calendar day written YYYY-MM-DD. */
function isDay(value: string): boolean {
  if (!/^20\d\d-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** The organizer sets, moves or removes the day a round has to be played by. */
export async function setFifaDeadline(repo: FifaRepository, code: string, hostAuthUserId: string, input: { round?: unknown; dueOn?: unknown }) {
  const tournament = await ownTournament(repo, code, hostAuthUserId);
  const rounds = tournament.drawn ? buildBracket((await repo.listEntries(tournament.tournamentId)).length, []).length : 0;
  const { round, dueOn } = input;
  if (typeof round !== "number" || !Number.isInteger(round) || round < 1 || round > rounds) throw new FifaInputError("That round does not exist.");
  if (dueOn !== null && (typeof dueOn !== "string" || !isDay(dueOn))) throw new FifaInputError("Choose a date.");
  await repo.saveDeadline({ tournamentId: tournament.tournamentId, round, dueOn });
}

/**
 * What a player still has ahead in FIFA: the one match waiting for them in each tournament they are in, or that the draw is
 * still to come. A tournament they are out of, or have won, is not listed.
 */
export async function fifaAgenda(repo: FifaRepository, gamingMemberId: string) {
  const items = await Promise.all(
    (await repo.listByMember(gamingMemberId)).filter((t) => !t.cancelledAt).map(async (t) => {
      const item = { startsAt: t.startsAt, code: t.code, name: t.name, drawn: t.drawn, round: null as number | null, rounds: 0, opponent: null as string | null, console: null as FifaGamertag | null, dueOn: null as string | null };
      if (!t.drawn) return item;
      const [entries, results, deadlines] = await Promise.all([repo.listEntries(t.tournamentId), repo.listResults(t.tournamentId), repo.listDeadlines(t.tournamentId)]);
      const position = entries.find((e) => e.gamingMemberId === gamingMemberId)?.drawPosition ?? null;
      const bracket = buildBracket(entries.length, results);
      const match = bracket.flat().find((m) => !m.bye && !m.result && position !== null && (m.a === position || m.b === position));
      if (!match) return null;
      const other = entries.find((e) => e.drawPosition === (match.a === position ? match.b : match.a));
      return {
        ...item,
        round: match.round,
        rounds: bracket.length,
        opponent: other?.displayName ?? null,
        console: other ? (await repo.getGamertags([other.gamingMemberId])).get(other.gamingMemberId) ?? null : null,
        dueOn: deadlines.find((d) => d.round === match.round)?.dueOn ?? null,
      };
    })
  );
  return items.filter((item): item is NonNullable<typeof item> => item !== null);
}

/** Draws the bracket at random and closes registration. Asking again once it is done changes nothing. */
export async function drawFifaTournament(
  repo: FifaRepository,
  code: string,
  hostAuthUserId: string,
  options: { pick?: (exclusiveMax: number) => number; now?: number } = {}
) {
  const tournament = await ownTournament(repo, code, hostAuthUserId);
  if (tournament.drawn) return;
  if (tournament.startsAt && (options.now ?? Date.now()) < Date.parse(tournament.startsAt)) throw new FifaNotStartedError();
  const memberIds = (await repo.listEntries(tournament.tournamentId)).map((e) => e.gamingMemberId);
  if (memberIds.length < FIFA_MIN_PLAYERS) throw new FifaTooFewPlayersError();
  const pick = options.pick ?? ((max: number) => randomInt(max));
  for (let i = memberIds.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [memberIds[i], memberIds[j]] = [memberIds[j], memberIds[i]];
  }
  if (!(await repo.saveDraw({ tournamentId: tournament.tournamentId, version: tournament.version, memberIds }))) throw new FifaChangedError();
}

function goals(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_GOALS) {
    throw new FifaInputError(`Goals and penalties are whole numbers between 0 and ${MAX_GOALS}.`);
  }
  return value;
}

type ScoreInput = { round?: unknown; match?: unknown; goalsA?: unknown; goalsB?: unknown; penaltiesA?: unknown; penaltiesB?: unknown };
type Score = Pick<FifaResult, "goalsA" | "goalsB" | "penaltiesA" | "penaltiesB">;

/** A level score needs the penalties that decided it. */
function readScore(input: ScoreInput): Score {
  const goalsA = goals(input.goalsA);
  const goalsB = goals(input.goalsB);
  if (goalsA !== goalsB) return { goalsA, goalsB, penaltiesA: null, penaltiesB: null };
  const penaltiesA = goals(input.penaltiesA);
  const penaltiesB = goals(input.penaltiesB);
  if (penaltiesA === penaltiesB) throw new FifaInputError("Penalties cannot end level.");
  return { goalsA, goalsB, penaltiesA, penaltiesB };
}

const sameScore = (x: Score, y: Score) =>
  x.goalsA === y.goalsA && x.goalsB === y.goalsB && x.penaltiesA === y.penaltiesA && x.penaltiesB === y.penaltiesB;

/** The reports that are about this match as it is paired now. */
function reportsFor(reports: FifaReport[], round: number, match: number, a: string | undefined, b: string | undefined) {
  return reports.filter(
    (r) =>
      r.round === round &&
      r.match === match &&
      ((r.gamingMemberId === a && r.opponentMemberId === b) || (r.gamingMemberId === b && r.opponentMemberId === a))
  );
}

/** The organizer records a score, or corrects one while the winner's next match has not been played. */
export async function recordFifaResult(repo: FifaRepository, code: string, hostAuthUserId: string, input: ScoreInput) {
  const tournament = await ownTournament(repo, code, hostAuthUserId);
  const score = readScore(input);

  const [entries, results] = await Promise.all([repo.listEntries(tournament.tournamentId), repo.listResults(tournament.tournamentId)]);
  const bracket = tournament.drawn ? buildBracket(entries.length, results) : [];
  const match = bracket.flat().find((m) => m.round === input.round && m.match === input.match);
  if (!match || match.bye || match.a === null || match.b === null) throw new FifaMatchNotOpenError();
  const next = bracket[match.round]?.[Math.ceil(match.match / 2) - 1];
  if (next?.result) throw new FifaMatchNotOpenError();

  const result = { round: match.round, match: match.match, ...score };
  if (!(await repo.saveResult({ tournamentId: tournament.tournamentId, version: tournament.version, result }))) throw new FifaChangedError();
}

const REPORT_ATTEMPTS = 3;

/**
 * A player of the match sends the final score with its photo (the winner has to; the other may). Two equal reports make it the
 * result at once; two different ones leave it to the organizer. Sending again replaces one's own report while there is no result.
 */
export async function submitFifaReport(
  repo: FifaRepository,
  photos: FifaPhotoStore,
  code: string,
  gamingMemberId: string,
  input: ScoreInput,
  jpeg: Uint8Array
): Promise<{ confirmed: boolean }> {
  const score = readScore(input);
  let saved: string | null = null;
  try {
    for (let attempt = 0; attempt < REPORT_ATTEMPTS; attempt++) {
      const tournament = await findFifaTournament(repo, code);
      notCancelled(tournament);
      const [entries, results, reports] = await Promise.all([
        repo.listEntries(tournament.tournamentId),
        repo.listResults(tournament.tournamentId),
        repo.listReports(tournament.tournamentId),
      ]);
      const bracket = tournament.drawn ? buildBracket(entries.length, results) : [];
      const match = bracket.flat().find((m) => m.round === input.round && m.match === input.match);
      if (!match || match.bye || match.a === null || match.b === null || match.result) throw new FifaMatchNotOpenError();
      const idAt = (position: number) => entries.find((e) => e.drawPosition === position)!.gamingMemberId;
      const a = idAt(match.a);
      const b = idAt(match.b);
      if (gamingMemberId !== a && gamingMemberId !== b) throw new FifaNotYourMatchError();
      const opponentMemberId = gamingMemberId === a ? b : a;

      const about = reportsFor(reports, match.round, match.match, a, b);
      const previous = reports.find((r) => r.round === match.round && r.match === match.match && r.gamingMemberId === gamingMemberId);
      const theirs = about.find((r) => r.gamingMemberId === opponentMemberId);
      const confirmed = theirs !== undefined && sameScore(theirs, score);

      if (saved === null) {
        const path = `${tournament.tournamentId}/${match.round}-${match.match}/${gamingMemberId}-${randomUUID()}.jpg`;
        await photos.save(path, jpeg);
        saved = path;
      }
      const report = { round: match.round, match: match.match, ...score, gamingMemberId, opponentMemberId, photoPath: saved };
      if (await repo.saveReport({ tournamentId: tournament.tournamentId, version: tournament.version, report, confirm: confirmed })) {
        if (previous) await photos.remove(previous.photoPath).catch((err) => console.error("REMOVE_FIFA_PHOTO failed:", err));
        saved = null;
        return { confirmed };
      }
    }
    throw new FifaChangedError();
  } finally {
    // A photo that ended up in no report is not kept.
    if (saved !== null) await photos.remove(saved).catch((err) => console.error("REMOVE_FIFA_PHOTO failed:", err));
  }
}

/** A report's photo, for the organizer and the two players of that match only. */
export async function readFifaPhoto(
  repo: FifaRepository,
  photos: FifaPhotoStore,
  code: string,
  viewer: { authUserId: string; gamingMemberId: string | null },
  input: { round: number; match: number; side: string }
): Promise<Uint8Array> {
  const tournament = await findFifaTournament(repo, code);
  const [entries, results, reports] = await Promise.all([
    repo.listEntries(tournament.tournamentId),
    repo.listResults(tournament.tournamentId),
    repo.listReports(tournament.tournamentId),
  ]);
  const match = buildBracket(entries.length, results).flat().find((m) => m.round === input.round && m.match === input.match);
  const idAt = (position: number | null | undefined) => entries.find((e) => e.drawPosition === position)?.gamingMemberId;
  const a = match && match.a !== null ? idAt(match.a) : undefined;
  const b = match && match.b !== null ? idAt(match.b) : undefined;
  const isPlayer = viewer.gamingMemberId !== null && (viewer.gamingMemberId === a || viewer.gamingMemberId === b);
  if (tournament.hostAuthUserId !== viewer.authUserId && !isPlayer) throw new FifaNotYourMatchError();
  const wanted = input.side === "A" ? a : input.side === "B" ? b : undefined;
  const report = reportsFor(reports, input.round, input.match, a, b).find((r) => r.gamingMemberId === wanted);
  const photo = report ? await photos.load(report.photoPath) : null;
  if (!photo) throw new FifaPhotoNotFoundError();
  return photo;
}

/** What Competitions lists: the ones this account organizes, those it signed up for, and the others still taking names. */
export async function listFifaTournaments(repo: FifaRepository, viewer: { authUserId: string; gamingMemberId: string | null }) {
  const [organized, joined, asked, open] = await Promise.all([
    repo.listByHost(viewer.authUserId),
    viewer.gamingMemberId ? repo.listByMember(viewer.gamingMemberId) : Promise.resolve([]),
    viewer.gamingMemberId ? repo.listRequestsByMember(viewer.gamingMemberId) : Promise.resolve([]),
    repo.listOpen(),
  ]);
  const brief = async (t: FifaTournamentRecord) => ({
    code: t.code,
    name: t.name,
    playerLimit: t.playerLimit,
    registeredCount: (await repo.listEntries(t.tournamentId)).length,
    hostAuthUserId: t.hostAuthUserId,
    drawn: t.drawn,
    entryMode: t.entryMode,
    startsAt: t.startsAt,
    cancelled: t.cancelledAt !== null,
  });
  const mine = new Set([...joined, ...asked.map((r) => r.tournament)].map((t) => t.tournamentId));
  return {
    // How many are waiting for this organizer's answer; none can be answered after the draw.
    organized: await Promise.all(
      organized.map(async (t) => ({
        ...(await brief(t)),
        pendingCount: t.drawn || t.cancelledAt ? 0 : (await repo.listRequests(t.tournamentId)).filter((r) => r.status === "PENDING").length,
      }))
    ),
    requested: await Promise.all(asked.map(async (r) => ({ ...(await brief(r.tournament)), requestStatus: r.status }))),
    joined: await Promise.all(joined.map(brief)),
    open: await Promise.all(open.filter((t) => !mine.has(t.tournamentId)).map(brief)),
  };
}

/** What a caller is shown. The organizer and the players see the bracket; anyone else only the numbers. */
export async function viewFifaTournament(repo: FifaRepository, code: string, viewer: { authUserId: string; gamingMemberId: string | null }) {
  const tournament = await findFifaTournament(repo, code);
  const entries = await repo.listEntries(tournament.tournamentId);
  const isOrganizer = tournament.hostAuthUserId === viewer.authUserId;
  const mine = entries.find((e) => e.gamingMemberId === viewer.gamingMemberId) ?? null;
  const results = tournament.drawn ? await repo.listResults(tournament.tournamentId) : [];
  const reports = tournament.drawn ? await repo.listReports(tournament.tournamentId) : [];
  const deadlines = tournament.drawn ? await repo.listDeadlines(tournament.tournamentId) : [];
  const ids = new Map(entries.map((e) => [e.drawPosition, e.gamingMemberId]));
  // Gamertags go to the two players of a match and to the organizer, to find each other on the console.
  const asked = await repo.listRequests(tournament.tournamentId);
  const myRequest = mine ? null : asked.find((r) => r.gamingMemberId === viewer.gamingMemberId) ?? null;
  // None can be answered after the draw.
  const requests = tournament.drawn ? [] : asked;
  const gamertags = await repo.getGamertags([
    ...entries.map((e) => e.gamingMemberId),
    ...requests.map((r) => r.gamingMemberId),
    ...(viewer.gamingMemberId ? [viewer.gamingMemberId] : []),
  ]);
  const bracket = tournament.drawn ? buildBracket(entries.length, results) : [];
  const names = new Map(entries.map((e) => [e.drawPosition, e.displayName]));
  const name = (position: number | null) => (position === null ? null : names.get(position) ?? null);
  const champion = bracket.length ? bracket[bracket.length - 1][0].winner : null;
  const myPosition = mine?.drawPosition ?? null;

  return {
    code: tournament.code,
    name: tournament.name,
    status: tournament.cancelledAt ? "CANCELLED" : !tournament.drawn ? "REGISTRATION" : champion !== null ? "FINISHED" : "PLAYING",
    startsAt: tournament.startsAt,
    cancelReason: tournament.cancelledAt ? tournament.cancelReason : null,
    playerLimit: tournament.playerLimit,
    registeredCount: entries.length,
    registered: mine !== null,
    entryMode: tournament.entryMode,
    requestStatus: myRequest?.status ?? null,
    // Only the organizer sees who is asking.
    requests: isOrganizer
      ? requests.map((r) => ({ requestId: r.requestId, name: r.displayName, status: r.status, console: gamertags.get(r.gamingMemberId) ?? null }))
      : null,
    organizer: isOrganizer,
    hasGamertag: viewer.gamingMemberId !== null && gamertags.has(viewer.gamingMemberId),
    winnerName: name(champion),
    // One per round, in order.
    deadlines: isOrganizer || mine ? bracket.map((_, i) => deadlines.find((d) => d.round === i + 1)?.dueOn ?? null) : null,
    players: isOrganizer || mine ? entries.map((e) => e.displayName) : null,
    rounds:
      isOrganizer || mine
        ? bracket.map((matches) =>
            matches.map((m) => {
              const next = bracket[m.round]?.[Math.ceil(m.match / 2) - 1];
              const playing = myPosition !== null && (m.a === myPosition || m.b === myPosition);
              const a = m.a === null ? undefined : ids.get(m.a);
              const b = m.b === null ? undefined : ids.get(m.b);
              const about = reportsFor(reports, m.round, m.match, a, b);
              const sent =
                isOrganizer || playing
                  ? about
                      .map((r) => ({
                        side: r.gamingMemberId === a ? "A" : "B",
                        goalsA: r.goalsA,
                        goalsB: r.goalsB,
                        penaltiesA: r.penaltiesA,
                        penaltiesB: r.penaltiesB,
                      }))
                      .sort((x, y) => x.side.localeCompare(y.side))
                  : [];
              return {
                round: m.round,
                match: m.match,
                a: name(m.a),
                b: name(m.b),
                bye: m.bye,
                mine: playing,
                mySide: !playing ? null : m.a === myPosition ? "A" : "B",
                reports: sent,
                consoles: (isOrganizer || playing) && !m.bye ? [(a && gamertags.get(a)) || null, (b && gamertags.get(b)) || null] : null,
                disputed: !m.result && about.length === 2 && !sameScore(about[0], about[1]),
                canReport: playing && !m.bye && m.a !== null && m.b !== null && !m.result,
                winner: m.winner === null ? null : m.winner === m.a ? "A" : "B",
                score: m.result && {
                  goalsA: m.result.goalsA,
                  goalsB: m.result.goalsB,
                  penaltiesA: m.result.penaltiesA,
                  penaltiesB: m.result.penaltiesB,
                },
                canRecord: isOrganizer && !m.bye && m.a !== null && m.b !== null && !next?.result,
              };
            })
          )
        : null,
  };
}
