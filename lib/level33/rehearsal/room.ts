import { createHash, randomBytes, randomInt } from "node:crypto";
import { STANDARD_BOARD } from "../board";
import { STANDARD_CONTENT } from "../content";
import {
  answerDuel,
  answerQuiz,
  chooseDuelOpponent,
  chooseOption,
  chooseRoute,
  chooseTruthOrDare,
  createGame,
  finishTruthOrDare,
  hideEntry,
  markPresent,
  pickOption,
  replaceDecree,
  replaceTruthOrDareCard,
  roll,
  setNoAlcohol,
  stopRoulette,
  skipWait,
  startClock,
  readyDuel,
  startChallenge,
  submitEntry,
  submitSelfie,
  removeSelfie,
  takeShot,
  tapClock,
  tick,
  turnAdultModeOff,
  voteEntry,
  voteTruthOrDare,
} from "../game";
import { projectGame } from "../projection";
import type { GameView } from "../projection";
import { MAX_PLAYERS, MIN_PLAYERS, ROUND_OPTIONS } from "../rules";
import { Level33Error } from "../types";
import type { Game } from "../types";
import {
  awardText,
  challengeName,
  choiceText,
  decreeText,
  promptOptions,
  promptText,
  questionText,
  sectorText,
  statementText,
  truthOrDareText,
} from "./texts";

/**
 * URBANO Level 33 — the room of the LOCAL REHEARSAL.
 *
 * It lives in the memory of one process: no database, no Room Registry, no
 * account. It exists so the game can be played on phones in one house
 * before the real room (a later slice) is built, and it is switched off
 * unless LEVEL33_REHEARSAL=1 (see `isRehearsalEnabled`).
 *
 * What it already does the way the real room must: a member proves who
 * they are with a token of which only the hash is kept; a phone never
 * receives the Game, only `projectGame` for that member; host actions are
 * checked here, since the engine does not know who the host is.
 */

export const isRehearsalEnabled = (): boolean => process.env.LEVEL33_REHEARSAL === "1";

export interface RoomSettings {
  rounds: number;
  adultMode: boolean;
  spice: number;
  finalAwards: boolean;
  stealDuels: boolean;
}

/** Faces to tell the pieces apart on the board. */
export const AVATARS = ["🐶", "🐰", "🦁", "🐸", "🐵", "🦄", "🐙", "🦖", "🦧", "🐬", "👽", "💩", "🌝", "💰", "🔑", "👹", "👻", "🤖", "🎃", "🦊"] as const;

interface Member {
  id: string;
  name: string;
  avatar: string;
  tokenHash: string;
  noAlcohol: boolean;
}

export interface Room {
  code: string;
  hostId: string;
  members: Member[];
  settings: RoomSettings;
  game: Game | null;
  createdAt: number;
  /** Selfies by member id, in this process's memory only: never written to disk or to any service. */
  photos: Map<string, { image: string; version: number }>;
}

export type RoomStore = Map<string, Room>;

export type RoomErrorCode = "NOT_FOUND" | "UNAUTHORIZED" | "FORBIDDEN" | "BAD_INPUT" | "ROOM_FULL" | "ALREADY_STARTED" | "NAME_TAKEN";

export class RoomError extends Error {
  readonly code: RoomErrorCode;
  constructor(code: RoomErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "RoomError";
    this.code = code;
  }
}

const hash = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");
const newToken = (): string => randomBytes(32).toString("base64url");
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // nothing that reads like something else

function newCode(store: RoomStore): string {
  for (;;) {
    const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(0, ALPHABET.length)]).join("");
    if (!store.has(code)) return code;
  }
}

/** RM-2: 1 to 40 visible characters, one line. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const oneLine = raw
    .normalize("NFC")
    .replace(new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202f\\u2060-\\u206f\\ufeff]", "g"), " ")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(oneLine).slice(0, 40).join("").trim();
}

const DEFAULT_SETTINGS: RoomSettings = { rounds: 10, adultMode: false, spice: 2, finalAwards: true, stealDuels: true };

function addMember(room: Room, rawName: unknown): { memberId: string; token: string } {
  const name = cleanName(rawName);
  if (name.length === 0) throw new RoomError("BAD_INPUT", "a name is needed");
  if (room.members.some((m) => m.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new RoomError("NAME_TAKEN");
  if (room.members.length >= MAX_PLAYERS) throw new RoomError("ROOM_FULL");
  const token = newToken();
  const memberId = `m${room.members.length + 1}-${randomBytes(4).toString("hex")}`;
  const avatar = AVATARS.find((a) => !room.members.some((m) => m.avatar === a)) ?? AVATARS[0];
  room.members.push({ id: memberId, name, avatar, tokenHash: hash(token), noAlcohol: false });
  return { memberId, token };
}

export function createRoom(store: RoomStore, name: unknown, now: number): { code: string; memberId: string; token: string } {
  const room: Room = { code: newCode(store), hostId: "", members: [], settings: { ...DEFAULT_SETTINGS }, game: null,
    photos: new Map(), createdAt: now };
  const joined = addMember(room, name);
  room.hostId = joined.memberId;
  store.set(room.code, room);
  return { code: room.code, ...joined };
}

function roomOf(store: RoomStore, code: unknown): Room {
  const room = typeof code === "string" ? store.get(code.toUpperCase()) : undefined;
  if (!room) throw new RoomError("NOT_FOUND");
  return room;
}

const MAX_PHOTO_CHARACTERS = 200_000;

/** A small JPEG the phone re-encoded itself (which also drops the camera's metadata), or nothing. */
export function cleanPhoto(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_PHOTO_CHARACTERS || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new RoomError("BAD_INPUT", "photo");
  }
  return value;
}

/** One selfie, for members of its room only. */
export function readPhoto(store: RoomStore, code: unknown, token: unknown, memberId: unknown): { image: string } {
  const room = roomOf(store, code);
  memberOf(room, token);
  const photo = typeof memberId === "string" ? room.photos.get(memberId) : undefined;
  if (!photo) throw new RoomError("NOT_FOUND");
  return { image: photo.image };
}

export function joinRoom(store: RoomStore, code: unknown, name: unknown): { code: string; memberId: string; token: string } {
  const room = roomOf(store, code);
  if (room.game) throw new RoomError("ALREADY_STARTED"); // RM-3
  return { code: room.code, ...addMember(room, name) };
}

function memberOf(room: Room, token: unknown): Member {
  if (typeof token !== "string" || token.length === 0) throw new RoomError("UNAUTHORIZED");
  const tokenHash = hash(token);
  const member = room.members.find((m) => m.tokenHash === tokenHash);
  if (!member) throw new RoomError("UNAUTHORIZED");
  return member;
}

function requireHost(room: Room, member: Member): void {
  if (member.id !== room.hostId) throw new RoomError("FORBIDDEN", "only the host can do that");
}

// ---------------------------------------------------------------------------
// The view one member gets
// ---------------------------------------------------------------------------

export interface RoomView {
  code: string;
  members: { id: string; name: string; avatar: string }[];
  avatars: readonly string[];
  settings: RoomSettings;
  you: { id: string; name: string; isHost: boolean; noAlcohol: boolean };
  started: boolean;
  board: typeof STANDARD_BOARD;
  wheels: typeof STANDARD_CONTENT.roulette;
  game: GameView | null;
  /** Which members have a selfie, and which version of it: the pictures are fetched one by one. */
  photos: Record<string, number>;
  /** Provisional rehearsal texts for what is on the table right now. */
  texts: Record<string, unknown>;
}

function textsFor(view: GameView, stored: Game): Record<string, unknown> {
  const texts: Record<string, unknown> = {};
  const event = view.turn?.event;
  if (event?.kind === "TRUTH_OR_DARE" && event.cardId) texts.card = truthOrDareText(event.cardId);
  if (event?.kind === "CHOICE") texts.choice = choiceText(event.cardId);
  const challenge = view.challenge;
  if (challenge) {
    texts.challengeName = challengeName(challenge.id);
    texts.prompt = promptText(challenge.id, challenge.promptId);
    if (challenge.mechanic === "MATCH_PICK" && !challenge.optionPlayers) texts.options = promptOptions(challenge.id, challenge.promptId, challenge.options);
    if (challenge.mechanic === "QUIZ") {
      const asked = stored.challenge?.mechanic === "QUIZ" ? stored.challenge.questions[challenge.index] : undefined;
      const q = challenge.questions[challenge.index];
      if (q && asked?.kind === "CHOICE") texts.question = questionText(asked.id, asked.order);
      if (q?.kind === "TRUE_FALSE") texts.statement = statementText(q.promptId);
    }
  }
  const open = view.turn?.event;
  if (open?.kind === "DUEL" && open.questions?.[open.index] && stored.turn?.event?.kind === "DUEL") {
    const asked = stored.turn.event.questions[open.index];
    texts.question = questionText(asked.id, asked.order);
  }
  if (view.lastChallenge?.id) texts.lastChallengeName = challengeName(view.lastChallenge.id);
  if (view.lastEvent?.kind === "ROULETTE") texts.lastSector = sectorText(view.lastEvent.sectorId);
  if (view.lastEvent?.kind === "TRUTH_OR_DARE" && view.lastEvent.cardId) texts.lastCard = truthOrDareText(view.lastEvent.cardId);
  if (view.lastDecree) texts.decree = decreeText(view.lastDecree.id, view.lastDecree.criterion, view.lastDecree.adult);
  if (view.result) texts.awards = view.result.awards.map((a) => awardText(a.id));
  return texts;
}

/** Applies whatever is overdue and returns what this member may see. */
export function readRoom(store: RoomStore, code: unknown, token: unknown, now: number): RoomView {
  const room = roomOf(store, code);
  const member = memberOf(room, token);
  if (room.game) room.game = tick(room.game, now);
  const game = room.game ? projectGame(room.game, member.id, now) : null;
  return {
    code: room.code,
    members: room.members.map((m) => ({ id: m.id, name: m.name, avatar: m.avatar })),
    avatars: AVATARS,
    settings: { ...room.settings },
    you: { id: member.id, name: member.name, isHost: member.id === room.hostId, noAlcohol: member.noAlcohol },
    started: room.game !== null,
    board: STANDARD_BOARD,
    wheels: STANDARD_CONTENT.roulette,
    game,
    photos: Object.fromEntries(Array.from(room.photos, ([id, photo]) => [id, photo.version])),
    texts: game && room.game ? textsFor(game, room.game) : {},
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function settingsFrom(current: RoomSettings, raw: Record<string, unknown>): RoomSettings {
  const next = { ...current };
  if (raw.rounds !== undefined) {
    if (!(ROUND_OPTIONS as readonly number[]).includes(raw.rounds as number)) throw new RoomError("BAD_INPUT", "rounds");
    next.rounds = raw.rounds as number;
  }
  if (raw.spice !== undefined) {
    if (raw.spice !== 1 && raw.spice !== 2 && raw.spice !== 3) throw new RoomError("BAD_INPUT", "spice");
    next.spice = raw.spice;
  }
  for (const key of ["adultMode", "finalAwards", "stealDuels"] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== "boolean") throw new RoomError("BAD_INPUT", key);
      next[key] = raw[key] as boolean;
    }
  }
  return next;
}

/**
 * One action of one member. The member is whoever holds the token: no
 * action carries a player id of its own, so nobody can act for somebody
 * else.
 */
export function actInRoom(store: RoomStore, code: unknown, token: unknown, action: Record<string, unknown>, now: number): void {
  const room = roomOf(store, code);
  const member = memberOf(room, token);
  const type = action.type;
  if (type === "configure") {
    requireHost(room, member);
    if (room.game) throw new RoomError("ALREADY_STARTED");
    room.settings = settingsFrom(room.settings, action);
    return;
  }
  if (type === "avatar") {
    const avatar = action.avatar;
    if (typeof avatar !== "string" || !(AVATARS as readonly string[]).includes(avatar)) throw new RoomError("BAD_INPUT", "avatar");
    if (room.members.some((m) => m.id !== member.id && m.avatar === avatar)) throw new RoomError("NAME_TAKEN", "that avatar is taken");
    member.avatar = avatar;
    return;
  }
  if (type === "noAlcohol") {
    member.noAlcohol = action.value === true;
    if (room.game && room.game.status === "PLAYING") room.game = setNoAlcohol(room.game, member.id, member.noAlcohol);
    return;
  }
  if (type === "removeSelfie") {
    // whoever is in the picture may take it back at any time, also after the game it was for
    room.photos.delete(member.id);
    const open = room.game?.challenge;
    if (room.game && open?.mechanic === "WRITE_VOTE" && open.selfies.includes(member.id)) room.game = removeSelfie(room.game, member.id, open.round, now);
    return;
  }
  if (type === "start") {
    requireHost(room, member);
    if (room.game && room.game.status === "PLAYING") throw new RoomError("ALREADY_STARTED");
    if (room.members.length < MIN_PLAYERS) throw new RoomError("BAD_INPUT", "at least two players");
    room.photos.clear();
    room.game = createGame(
      // the rehearsal opens with the three selfie games and then the drawing one, so they are sure to be seen
      { playerIds: room.members.map((m) => m.id), openingChallenges: ["P-20", "P-21", "P-22", "P-19"], ...room.settings, noAlcohol: room.members.filter((m) => m.noAlcohol).map((m) => m.id) },
      now
    );
    return;
  }
  const game = room.game;
  if (!game) throw new RoomError("BAD_INPUT", "the game has not started");
  const me = member.id;
  const n = (key: string): number => action[key] as number;
  switch (type) {
    case "present":
      room.game = markPresent(game, me);
      return;
    case "roll":
      room.game = roll(game, me, n("turnSeq"), now);
      return;
    case "route":
      room.game = chooseRoute(game, me, n("turnSeq"), n("fork"), n("route"), now);
      return;
    case "truthOrDare":
      room.game = chooseTruthOrDare(game, me, n("turnSeq"), action.kind as "TRUTH" | "DARE", now);
      return;
    case "finish":
      room.game = finishTruthOrDare(game, me, n("turnSeq"), action.outcome as "DONE" | "PASS", now, undefined, { substitute: action.substitute === true });
      return;
    case "vote":
      room.game = voteTruthOrDare(game, me, n("turnSeq"), action.fulfilled as boolean, now);
      return;
    case "opponent":
      room.game = chooseDuelOpponent(game, me, n("turnSeq"), action.opponentId as string, now);
      return;
    case "duelReady":
      room.game = readyDuel(game, me, n("turnSeq"), now);
      return;
    case "duelAnswer":
      room.game = answerDuel(game, me, n("turnSeq"), n("question"), n("value"), now);
      return;
    case "stop":
      room.game = stopRoulette(game, me, n("turnSeq"), now);
      return;
    case "option":
      room.game = chooseOption(game, me, n("turnSeq"), action.option as 0 | 1, now);
      return;
    case "shot":
      room.game = takeShot(game, me, n("turnSeq"), action.targetId as string | null, now);
      return;
    case "selfie": {
      const image = cleanPhoto(action.image);
      // the engine says whether a selfie is wanted now, before the picture is kept
      room.game = submitSelfie(game, me, n("round"), now);
      room.photos.set(me, { image, version: now });
      return;
    }
    case "entry":
      room.game = submitEntry(game, me, n("round"), action.text as string, now);
      return;
    case "entryVote":
      room.game = voteEntry(game, me, n("round"), n("entryId"), now);
      return;
    case "pick":
      room.game = pickOption(game, me, n("round"), n("value"), now);
      return;
    case "startClock":
      room.game = startClock(game, me, n("round"), now);
      return;
    case "tap":
      room.game = tapClock(game, me, n("round"), n("elapsedMs"), now);
      return;
    case "quizAnswer":
      room.game = answerQuiz(game, me, n("round"), n("question"), action.value as number | boolean, now);
      return;
    // --- what only the host may do (TD-6, RC-5, AI-6, AD-6) ---
    case "skip":
      requireHost(room, member);
      room.game = skipWait(game, n("turnSeq"), now);
      return;
    case "startChallenge":
      requireHost(room, member);
      room.game = startChallenge(game, n("round"), now);
      return;
    case "replaceCard":
      requireHost(room, member);
      room.game = replaceTruthOrDareCard(game, n("turnSeq"), n("replaced"), now);
      return;
    case "hideEntry":
      requireHost(room, member);
      room.game = hideEntry(game, n("round"), n("entryId"), now);
      return;
    case "replaceDecree":
      requireHost(room, member);
      room.game = replaceDecree(game, n("round"), n("replaced"), now);
      return;
    case "adultOff":
      requireHost(room, member);
      room.settings.adultMode = false;
      room.game = turnAdultModeOff(game);
      return;
    default:
      throw new RoomError("BAD_INPUT", "unknown action");
  }
}

/** Maps what went wrong to an HTTP status and a code a page can show. */
export function errorResponse(error: unknown): { status: number; code: string } {
  if (error instanceof RoomError) {
    const status = { NOT_FOUND: 404, UNAUTHORIZED: 401, FORBIDDEN: 403, BAD_INPUT: 400, ROOM_FULL: 409, ALREADY_STARTED: 409, NAME_TAKEN: 409 }[error.code];
    return { status, code: error.code };
  }
  if (error instanceof Level33Error) return { status: 409, code: error.code };
  return { status: 500, code: "INTERNAL" };
}
