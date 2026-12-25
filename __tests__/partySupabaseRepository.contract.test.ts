import { randomUUID } from "node:crypto";

import { loadEnv } from "vite";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";

import { createImpostorMatch } from "../lib/impostor/match";
import { SupabasePartyRepository } from "../lib/party/db/supabasePartyRepository";
import { SupabaseRoomRepository } from "../lib/rooms/db/supabaseRoomRepository";
import { hashMemberToken, newMemberToken } from "../lib/party/memberToken";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { describePartyRepositoryContract } from "./helpers/partyRepositoryContract";
import { uniqueName } from "./helpers/uniqueName";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseAnonKey = env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseServiceRoleKey || !supabaseAnonKey) {
  throw new Error(
    "SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required for contract tests."
  );
}

const admin = createClient(supabaseUrl, supabaseServiceRoleKey);
// Never persists a session: a shared client that signed someone in would stop being "anon"
// for every later test (the boundary tests below must be real anon, then real authenticated).
const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const anonClient = createClient(supabaseUrl, supabaseAnonKey, clientOptions);
const repo = new SupabasePartyRepository(supabaseUrl, supabaseServiceRoleKey);
const rooms = new SupabaseRoomRepository(supabaseUrl, supabaseServiceRoleKey);

const createdRoomCodes: string[] = [];
const createdSessionIds: string[] = [];
const createdAuthUserIds: string[] = [];

function codeFor(prefix: string): string {
  return (prefix + randomUUID().replace(/-/g, "").toUpperCase()).slice(0, 9);
}

afterAll(async () => {
  // Deleting a Party Room removes its members, its matches and its registry row
  // (on delete cascade) — the cleanup also proves that.
  if (createdRoomCodes.length > 0) {
    await admin.from("party_rooms").delete().in("room_code", createdRoomCodes);
  }
  if (createdSessionIds.length > 0) {
    await admin.from("rooms").delete().in("session_id", createdSessionIds);
    await admin.from("session_events").delete().in("session_id", createdSessionIds);
    await admin.from("sessions").delete().in("session_id", createdSessionIds);
  }
  for (const id of createdAuthUserIds) {
    await admin.auth.admin.deleteUser(id);
  }
});

// The shared suite creates its rooms through the repository; to clean them up
// afterwards every code it asks for is remembered through a recording wrapper.
const recordingRepo = new Proxy(repo, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver);
    if (prop === "createRoom" && typeof value === "function") {
      return async (input: { roomCode: string }) => {
        createdRoomCodes.push(input.roomCode);
        return (value as (i: unknown) => Promise<unknown>).call(target, input);
      };
    }
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
  },
}) as SupabasePartyRepository;

async function issueSessionCode(code: string): Promise<string> {
  const sessionId = randomUUID();
  const now = new Date().toISOString();
  const { error } = await admin.rpc("create_session_atomically", {
    p_session_id: sessionId,
    p_room_code: code,
    p_host_token: `party-contract-${randomUUID()}`,
    p_state: "LOBBY_OPEN",
    p_state_version: 1,
    p_pause_reason: null,
    p_created_at: now,
    p_updated_at: now,
    p_event_type: "SESSION_CREATED",
    p_event_payload: {},
    p_predecessor_session_id: null,
  });
  if (error) throw error;
  createdSessionIds.push(sessionId);
  return sessionId;
}

async function createAccount(): Promise<string> {
  const email = `party-contract-${randomUUID()}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("could not create the test auth user");
  createdAuthUserIds.push(data.user.id);
  const member = await admin
    .from("gaming_members")
    .insert({ auth_user_id: data.user.id, display_name: uniqueName("Synthetic") })
    .select("gaming_member_id")
    .single();
  if (member.error) throw member.error;
  return member.data.gaming_member_id as string;
}

describePartyRepositoryContract("Supabase", () => ({
  repo: recordingRepo,
  async registryLookup(code) {
    const row = await rooms.findByRoomCode(code);
    return row ? { runtimeType: row.runtimeType, runtimeId: row.runtimeId } : null;
  },
  async occupyCode(code) {
    await issueSessionCode(code);
  },
  newAccountId: createAccount,
  async expireSeatRecovery(memberId) {
    const { error } = await admin
      .from("party_members")
      .update({ recovery_expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq("party_member_id", memberId);
    if (error) throw error;
  },
}));

// ---------------------------------------------------------------------------
// What only the database can promise: the backstops under the TypeScript rules,
// the server-only boundary, the scheduled purge and the cascade.
// ---------------------------------------------------------------------------

function seatInput(name: string) {
  const token = newMemberToken();
  return { memberId: randomUUID(), displayName: name, tokenHash: hashMemberToken(token) };
}

async function directRoom(name = "Hosta") {
  const host = seatInput(name);
  const roomId = randomUUID();
  const roomCode = codeFor("D");
  createdRoomCodes.push(roomCode);
  await repo.createRoom({
    roomId,
    roomCode,
    memberId: host.memberId,
    displayName: name,
    accountId: null,
    tokenHash: host.tokenHash,
  });
  return { roomId, roomCode, host };
}

function rawMatchState(matchId: string, roomId: string, hostId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: matchId,
    roomId,
    status: "SETUP",
    hostMemberId: hostId,
    config: { capacity: 20, slipsPerPlayer: 5, topic: null, turnSeconds: 60 },
    players: [],
    submissions: {},
    teams: [],
    slips: [],
    round: null,
    turn: null,
    marks: [],
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

async function insertMatchRow(roomId: string, hostId: string, status: string, state: Record<string, unknown>, id = randomUUID()) {
  return admin
    .from("papelitos_matches")
    .insert({ match_id: id, party_room_id: roomId, status, state: { ...rawMatchState(id, roomId, hostId), ...state, status } });
}

describe("Party Room storage backstops (check constraints under the TypeScript rules)", () => {
  it("refuses a finished or cancelled match that still holds slip text or authorship (SL-6)", async () => {
    const { roomId, host } = await directRoom();
    const slip = [{ id: "s1", text: "Secreto", ownerless: true }];
    for (const status of ["FINISHED", "CANCELLED"]) {
      const withJar = await insertMatchRow(roomId, host.memberId, status, { slips: slip });
      expect(withJar.error?.code, `${status} with a jar`).toBe("23514");
      const withAuthorship = await insertMatchRow(roomId, host.memberId, status, {
        submissions: { [host.memberId]: ["Secreto"] },
      });
      expect(withAuthorship.error?.code, `${status} with authorship`).toBe("23514");
    }
    const clean = await insertMatchRow(roomId, host.memberId, "FINISHED", {});
    expect(clean.error).toBeNull();
  });

  it("refuses a match in setup that already has a jar, and a match being played that still has authorship (SL-5)", async () => {
    const { roomId, host } = await directRoom();
    const jarInSetup = await insertMatchRow(roomId, host.memberId, "SETUP", { slips: [{ id: "s1", text: "x" }] });
    expect(jarInSetup.error?.code).toBe("23514");
    const authorshipWhilePlaying = await insertMatchRow(roomId, host.memberId, "PLAYING", {
      submissions: { [host.memberId]: ["x"] },
    });
    expect(authorshipWhilePlaying.error?.code).toBe("23514");
  });

  it("refuses a state that disagrees with its own row: status, id or room", async () => {
    const { roomId, host } = await directRoom();
    const other = await directRoom();
    const id = randomUUID();
    const wrongStatus = await admin
      .from("papelitos_matches")
      .insert({ match_id: id, party_room_id: roomId, status: "SETUP", state: rawMatchState(id, roomId, host.memberId, { status: "PLAYING" }) });
    expect(wrongStatus.error?.code).toBe("23514");
    const wrongId = await admin
      .from("papelitos_matches")
      .insert({ match_id: id, party_room_id: roomId, status: "SETUP", state: rawMatchState(randomUUID(), roomId, host.memberId) });
    expect(wrongId.error?.code).toBe("23514");
    const wrongRoom = await admin
      .from("papelitos_matches")
      .insert({ match_id: id, party_room_id: roomId, status: "SETUP", state: rawMatchState(id, other.roomId, host.memberId) });
    expect(wrongRoom.error?.code).toBe("23514");
    const notAnObject = await admin
      .from("papelitos_matches")
      .insert({ match_id: id, party_room_id: roomId, status: "SETUP", state: ["SETUP"] });
    expect(notAnObject.error?.code).toBe("23514");
  });

  it("allows at most one match in setup or playing per room, even for a direct insert", async () => {
    const { roomId, host } = await directRoom();
    expect((await insertMatchRow(roomId, host.memberId, "SETUP", {})).error).toBeNull();
    const second = await insertMatchRow(roomId, host.memberId, "SETUP", {});
    expect(second.error?.code).toBe("23505");
    expect(second.error?.message).toContain("papelitos_matches_one_active_per_room");
    // Ended matches are history and can pile up.
    expect((await insertMatchRow(roomId, host.memberId, "FINISHED", {})).error).toBeNull();
    expect((await insertMatchRow(roomId, host.memberId, "CANCELLED", {})).error).toBeNull();
  });

  it("keeps names, seats and tokens unique where it matters, and the name short", async () => {
    const { roomId, host } = await directRoom("Hosta");
    const base = { party_room_id: roomId, token_hash: hashMemberToken(newMemberToken()) };
    const tooLong = await admin
      .from("party_members")
      .insert({ ...base, display_name: "x".repeat(41), display_name_key: "x".repeat(41) });
    expect(tooLong.error?.code).toBe("23514");
    const empty = await admin.from("party_members").insert({ ...base, display_name: "", display_name_key: "" });
    expect(empty.error?.code).toBe("23514");
    const sameKey = await admin
      .from("party_members")
      .insert({ ...base, display_name: "HOSTA", display_name_key: "hosta" });
    expect(sameKey.error?.code).toBe("23505");
    const sameToken = await admin.from("party_members").insert({
      party_room_id: roomId,
      display_name: "Otra",
      display_name_key: "otra",
      token_hash: host.tokenHash,
    });
    expect(sameToken.error?.code).toBe("23505");
    const accountId = await createAccount();
    const seatOne = await admin.from("party_members").insert({
      party_room_id: roomId,
      display_name: "Cuenta uno",
      display_name_key: "cuenta uno",
      token_hash: hashMemberToken(newMemberToken()),
      gaming_member_id: accountId,
    });
    expect(seatOne.error).toBeNull();
    const seatTwo = await admin.from("party_members").insert({
      party_room_id: roomId,
      display_name: "Cuenta dos",
      display_name_key: "cuenta dos",
      token_hash: hashMemberToken(newMemberToken()),
      gaming_member_id: accountId,
    });
    expect(seatTwo.error?.code).toBe("23505");
    expect(seatTwo.error?.message).toContain("party_members_active_account_unique");
    const shortToken = await admin
      .from("party_members")
      .insert({ party_room_id: roomId, display_name: "Corta", display_name_key: "corta", token_hash: "abc" });
    expect(shortToken.error?.code).toBe("23514");
  });

  it("keeps a seat code whole and unrepeatable: hash and expiry together, long enough, never shared", async () => {
    const { roomId } = await directRoom();
    const member = (name: string, extra: Record<string, unknown>) =>
      admin.from("party_members").insert({
        party_room_id: roomId,
        display_name: name,
        display_name_key: name.toLowerCase(),
        token_hash: hashMemberToken(newMemberToken()),
        ...extra,
      });
    const hash = hashMemberToken(newMemberToken());
    const when = new Date(Date.now() + 60_000).toISOString();
    expect((await member("Sin vencimiento", { recovery_hash: hash })).error?.code).toBe("23514");
    expect((await member("Sin codigo", { recovery_expires_at: when })).error?.code).toBe("23514");
    expect((await member("Corto", { recovery_hash: "abc", recovery_expires_at: when })).error?.code).toBe("23514");
    expect((await member("Uno", { recovery_hash: hash, recovery_expires_at: when })).error).toBeNull();
    const twin = await member("Dos", { recovery_hash: hash, recovery_expires_at: when });
    expect(twin.error?.code).toBe("23505");
  });

  it("keeps one registry row per room, of exactly one runtime type", async () => {
    const { roomId, roomCode } = await directRoom();
    const sessionId = await issueSessionCode(codeFor("S"));

    const both = await admin
      .from("rooms")
      .insert({ room_code: codeFor("B"), session_id: sessionId, party_room_id: roomId });
    expect(both.error?.code).toBe("23514");
    const none = await admin.from("rooms").insert({ room_code: codeFor("N") });
    expect(none.error?.code).toBe("23514");
    const sameCode = await admin.from("rooms").insert({ room_code: roomCode, party_room_id: roomId });
    expect(sameCode.error?.code).toBe("23505");
  });

  it("removes members, matches and the registry row when a Party Room is deleted", async () => {
    const { roomId, roomCode, host } = await directRoom();
    await insertMatchRow(roomId, host.memberId, "FINISHED", {});
    expect(await rooms.findByRoomCode(roomCode)).not.toBeNull();
    // The room points at its host; the deferred foreign key lets both go together.
    const removed = await admin.from("party_rooms").delete().eq("party_room_id", roomId);
    expect(removed.error).toBeNull();
    expect(await rooms.findByRoomCode(roomCode)).toBeNull();
    const members = await admin.from("party_members").select("party_member_id").eq("party_room_id", roomId);
    expect(members.data).toEqual([]);
    const matches = await admin.from("papelitos_matches").select("match_id").eq("party_room_id", roomId);
    expect(matches.data).toEqual([]);
  });

  it("stores accents, emoji and quotes exactly as written", async () => {
    const { roomId, host } = await directRoom();
    const texts = ["Señor Ñandú 🎉", 'Dijo "hola" y se fue', "Áéíóú — ¿qué?", "日本語", "line\\with\\slashes"];
    const id = randomUUID();
    const state = rawMatchState(id, roomId, host.memberId, { submissions: { [host.memberId]: texts } });
    const stored = await repo.createMatch(state as never);
    expect((stored.match.submissions as Record<string, string[]>)[host.memberId]).toEqual(texts);
    const read = await repo.getMatch(id);
    expect((read!.match.submissions as Record<string, string[]>)[host.memberId]).toEqual(texts);
  });
});

describe("Party Room scheduled purge of abandoned matches (SL-6)", () => {
  it("cancels and wipes a match nobody touched for a day, and leaves fresh and finished ones alone", async () => {
    const { roomId, host } = await directRoom();
    const created = await repo.createMatch(rawMatchState(randomUUID(), roomId, host.memberId) as never);
    // A game in progress, with real slip text in the jar.
    const playingState = {
      ...created.match,
      status: "PLAYING",
      slips: [{ id: "s1", text: "Palabra secreta" }],
      round: 1,
      startedAt: Date.now(),
    };
    const playing = await repo.saveMatch(created.match.id, 1, playingState as never);
    expect(JSON.stringify(playing.match)).toContain("Palabra secreta");

    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    expect((await admin.from("papelitos_matches").update({ updated_at: old }).eq("match_id", created.match.id)).error).toBeNull();

    const other = await directRoom();
    const fresh = await repo.createMatch(rawMatchState(randomUUID(), other.roomId, other.host.memberId) as never);
    const finishedId = randomUUID();
    expect((await insertMatchRow(other.roomId, other.host.memberId, "FINISHED", {}, finishedId)).error).toBeNull();
    expect((await admin.from("papelitos_matches").update({ updated_at: old }).eq("match_id", finishedId)).error).toBeNull();

    const purged = await admin.rpc("purge_abandoned_papelitos_matches", { p_idle: "24 hours" });
    expect(purged.error).toBeNull();
    expect(purged.data as number).toBeGreaterThanOrEqual(1);

    const after = await repo.getMatch(created.match.id);
    expect(after!.match.status).toBe("CANCELLED");
    expect(after!.match.slips).toEqual([]);
    expect(after!.match.submissions).toEqual({});
    expect(after!.match.turn).toBeNull();
    expect(typeof after!.match.finishedAt).toBe("number");
    expect(after!.version).toBe(playing.version + 1);
    expect(JSON.stringify(after!.match)).not.toContain("Palabra secreta");
    const row = await admin.from("papelitos_matches").select("status").eq("match_id", created.match.id).single();
    expect(row.data!.status).toBe("CANCELLED");

    expect((await repo.getMatch(fresh.match.id))!.match.status).toBe("SETUP");
    expect((await repo.getMatch(finishedId))!.match.status).toBe("FINISHED");
    expect((await repo.getMatch(finishedId))!.version).toBe(1);

    // Running it again does not touch what it already cancelled.
    await admin.rpc("purge_abandoned_papelitos_matches", { p_idle: "24 hours" });
    expect((await repo.getMatch(created.match.id))!.version).toBe(after!.version);

    // The room can start a new match straight away, and that replaces the cancelled one (PR-8).
    const next = await repo.createMatch(rawMatchState(randomUUID(), roomId, host.memberId) as never);
    expect(next.version).toBe(1);
    expect(await repo.getMatch(created.match.id)).toBeNull();
  });
});

describe("Party Room scheduled purge of idle rooms (PR-8: nothing is kept)", () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

  /** Makes every timestamp of a room look `n` days old, as if nobody had touched it since. */
  async function ageRoom(roomId: string, n: number) {
    const when = daysAgo(n);
    expect((await admin.from("party_rooms").update({ created_at: when }).eq("party_room_id", roomId)).error).toBeNull();
    expect((await admin.from("party_members").update({ joined_at: when }).eq("party_room_id", roomId)).error).toBeNull();
    expect((await admin.from("papelitos_matches").update({ updated_at: when }).eq("party_room_id", roomId)).error).toBeNull();
  }

  it("ends and erases a room nobody touched for a day, keeping only its code, and leaves active rooms alone", async () => {
    // A room with people and a finished match, all of it old.
    const old = await directRoom();
    const guest = seatInput("Invitado");
    await repo.joinRoom({
      roomCode: old.roomCode,
      memberId: guest.memberId,
      displayName: "Invitado",
      accountId: null,
      tokenHash: guest.tokenHash,
    });
    const oldMatch = randomUUID();
    expect((await insertMatchRow(old.roomId, old.host.memberId, "FINISHED", {}, oldMatch)).error).toBeNull();
    await ageRoom(old.roomId, 2);

    // Old, but somebody just played: the match was touched a minute ago.
    const played = await directRoom("Jugada");
    await ageRoom(played.roomId, 2);
    const playedMatch = await repo.createMatch(rawMatchState(randomUUID(), played.roomId, played.host.memberId) as never);
    expect(playedMatch.version).toBe(1);

    // Old, but somebody just joined.
    const joined = await directRoom("Unida");
    await ageRoom(joined.roomId, 2);
    const late = seatInput("Recién llegado");
    await repo.joinRoom({
      roomCode: joined.roomCode,
      memberId: late.memberId,
      displayName: "Recién llegado",
      accountId: null,
      tokenHash: late.tokenHash,
    });

    // Brand new.
    const fresh = await directRoom("Fresca");

    const purged = await admin.rpc("purge_idle_party_rooms", { p_idle: "24 hours" });
    expect(purged.error).toBeNull();
    expect(purged.data).toBe(1);

    const gone = await repo.getRoom(old.roomId);
    expect(gone!.status).toBe("CLOSED");
    expect(gone!.members).toEqual([]);
    expect(gone!.hostMemberId).toBeNull();
    expect(gone!.activeMatch).toBeNull();
    expect(await repo.getMatch(oldMatch)).toBeNull();
    expect(await repo.findMemberByTokenHash(old.host.tokenHash)).toBeNull();
    expect(await repo.findMemberByTokenHash(guest.tokenHash)).toBeNull();
    // The code stays issued, so it is never handed out again.
    expect((await rooms.findByRoomCode(old.roomCode))!.runtimeType).toBe("PARTY_ROOM");
    const closedRow = await admin
      .from("party_rooms")
      .select("status, closed_at, host_member_id")
      .eq("party_room_id", old.roomId)
      .single();
    expect(closedRow.data!.status).toBe("CLOSED");
    expect(closedRow.data!.closed_at).not.toBeNull();
    expect(closedRow.data!.host_member_id).toBeNull();

    for (const alive of [played, joined, fresh]) {
      expect((await repo.getRoom(alive.roomId))!.status, alive.roomCode).toBe("OPEN");
    }
    expect((await repo.getMatch(playedMatch.match.id))!.match.status).toBe("SETUP");
    expect(await repo.findMemberByTokenHash(late.tokenHash)).not.toBeNull();

    // Running it again changes nothing: a closed room is not ended twice.
    const again = await admin.rpc("purge_idle_party_rooms", { p_idle: "24 hours" });
    expect(again.data).toBe(0);
  });
});

describe("Impostor matches in the idle-room purge (PR-8)", () => {
  it("counts an Impostor command as activity, and erases the match with a room left idle", async () => {
    const ageRoom = async (roomId: string, days: number) => {
      const when = new Date(Date.now() - days * 86_400_000).toISOString();
      expect((await admin.from("party_rooms").update({ created_at: when }).eq("party_room_id", roomId)).error).toBeNull();
      expect((await admin.from("party_members").update({ joined_at: when }).eq("party_room_id", roomId)).error).toBeNull();
    };
    const table = async () => {
      const room = await directRoom("Impostor");
      const players = [{ memberId: room.host.memberId, displayName: "Impostor" }];
      for (const name of ["Ana", "Beto"]) {
        const seat = seatInput(name);
        await repo.joinRoom({
          roomCode: room.roomCode,
          memberId: seat.memberId,
          displayName: name,
          accountId: null,
          tokenHash: seat.tokenHash,
        });
        players.push({ memberId: seat.memberId, displayName: name });
      }
      const match = createImpostorMatch({ id: randomUUID(), roomId: room.roomId, players, now: Date.now() });
      await repo.createImpostorMatch(match, room.host.memberId);
      await ageRoom(room.roomId, 2);
      return { ...room, match };
    };
    const played = await table();
    const idle = await table();
    const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
    expect((await admin.from("party_game_matches").update({ updated_at: old }).eq("match_id", idle.match.id)).error).toBeNull();

    const purged = await admin.rpc("purge_idle_party_rooms", { p_idle: "24 hours" });
    expect(purged.error).toBeNull();
    expect((await repo.getRoom(idle.roomId))!.status).toBe("CLOSED");
    expect(await repo.getLatestImpostorMatch(idle.roomId)).toBeNull();
    expect((await repo.getRoom(played.roomId))!.status).toBe("OPEN");
    expect((await repo.getLatestImpostorMatch(played.roomId))!.match.status).toBe("PLAYING");
  });
});

describe("Party Room cleanup does not extend a room's life (PR-8)", () => {
  it("cancelling an abandoned match leaves the match's last-touched time as it was", async () => {
    const { roomId, host } = await directRoom();
    const created = await repo.createMatch(rawMatchState(randomUUID(), roomId, host.memberId) as never);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    expect((await admin.from("papelitos_matches").update({ updated_at: old }).eq("match_id", created.match.id)).error).toBeNull();

    expect((await admin.rpc("purge_abandoned_papelitos_matches", { p_idle: "24 hours" })).error).toBeNull();

    const row = await admin.from("papelitos_matches").select("status, updated_at").eq("match_id", created.match.id).single();
    expect(row.data!.status).toBe("CANCELLED");
    expect(Date.parse(row.data!.updated_at as string)).toBe(Date.parse(old));
  });
});

describe("Party Room server-only boundary: tables and functions are closed to anon and authenticated", () => {
  async function authenticatedClient() {
    const email = `party-privilege-${randomUUID()}@example.com`;
    const { data: created, error: createErr } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (createErr || !created.user) throw createErr ?? new Error("Failed to create test auth user.");
    createdAuthUserIds.push(created.user.id);
    const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (linkErr) throw linkErr;
    const signIn = createClient(supabaseUrl as string, supabaseAnonKey as string, clientOptions);
    const { data: verified, error: verifyErr } = await signIn.auth.verifyOtp({
      token_hash: link.properties.hashed_token,
      type: "magiclink",
    });
    if (verifyErr || !verified.session) throw verifyErr ?? new Error("Failed to establish an authenticated session.");
    return createClient(supabaseUrl as string, supabaseAnonKey as string, {
      ...clientOptions,
      global: { headers: { Authorization: `Bearer ${verified.session.access_token}` } },
    });
  }

  const PARTY_RPC_ARGS: Record<string, Record<string, unknown>> = {
    create_party_room_atomically: {
      p_party_room_id: randomUUID(),
      p_room_code: "PROBE0001",
      p_member_id: randomUUID(),
      p_display_name: "probe",
      p_display_name_key: "probe",
      p_token_hash: "0".repeat(64),
      p_gaming_member_id: null,
    },
    join_party_room_atomically: {
      p_room_code: "PROBE0001",
      p_member_id: randomUUID(),
      p_display_name: "probe",
      p_display_name_key: "probe",
      p_token_hash: "1".repeat(64),
      p_gaming_member_id: null,
    },
    remove_party_member_atomically: {
      p_party_room_id: randomUUID(),
      p_actor_member_id: randomUUID(),
      p_member_id: randomUUID(),
    },
    transfer_party_host_atomically: {
      p_party_room_id: randomUUID(),
      p_actor_member_id: randomUUID(),
      p_new_host_member_id: randomUUID(),
    },
    close_party_room_atomically: { p_party_room_id: randomUUID(), p_actor_member_id: randomUUID() },
    create_papelitos_match_atomically: { p_match_id: randomUUID(), p_party_room_id: randomUUID(), p_state: {} },
    save_papelitos_match_atomically: { p_match_id: randomUUID(), p_expected_version: 1, p_state: {} },
    purge_abandoned_papelitos_matches: { p_idle: "24 hours" },
    purge_idle_party_rooms: { p_idle: "24 hours" },
    issue_party_seat_recovery_atomically: {
      p_party_room_id: randomUUID(),
      p_actor_member_id: randomUUID(),
      p_member_id: randomUUID(),
      p_recovery_hash: "2".repeat(64),
    },
    claim_party_seat_atomically: { p_recovery_hash: "3".repeat(64), p_token_hash: "4".repeat(64) },
    create_party_game_match_atomically: {
      p_match_id: randomUUID(),
      p_party_room_id: randomUUID(),
      p_actor_member_id: randomUUID(),
      p_game: "IMPOSTOR",
      p_state: {},
    },
    save_party_game_match_atomically: { p_match_id: randomUUID(), p_expected_version: 1, p_state: {} },
  };

  // table -> a column every row has, to build a filter that exists on that table
  const TABLES: Record<string, string> = {
    party_rooms: "party_room_id",
    party_members: "party_member_id",
    papelitos_matches: "match_id",
    party_game_matches: "match_id",
  };

  it("lists exactly the thirteen functions the two party migrations define", () => {
    expect(Object.keys(PARTY_RPC_ARGS).sort()).toEqual(
      [
        "claim_party_seat_atomically",
        "issue_party_seat_recovery_atomically",
        "close_party_room_atomically",
        "create_papelitos_match_atomically",
        "create_party_room_atomically",
        "join_party_room_atomically",
        "purge_abandoned_papelitos_matches",
        "purge_idle_party_rooms",
        "remove_party_member_atomically",
        "save_papelitos_match_atomically",
        "transfer_party_host_atomically",
        "create_party_game_match_atomically",
        "save_party_game_match_atomically",
      ].sort()
    );
  });

  describe.each(Object.keys(PARTY_RPC_ARGS))("function %s", (fn) => {
    it("is refused to anon with a strict permission error (42501), never reaching its body", async () => {
      const { error } = await anonClient.rpc(fn, PARTY_RPC_ARGS[fn]);
      expect(error).not.toBeNull();
      expect(error!.code).toBe("42501");
    });

    it("is refused to a genuinely authenticated JWT with the same 42501", async () => {
      const authed = await authenticatedClient();
      const { error } = await authed.rpc(fn, PARTY_RPC_ARGS[fn]);
      expect(error).not.toBeNull();
      expect(error!.code).toBe("42501");
    });
  });

  describe.each(Object.keys(TABLES))("table %s", (table) => {
    it("cannot be read, written or deleted by anon", async () => {
      const read = await anonClient.from(table).select("*").limit(1);
      expect(read.error?.code).toBe("42501");
      const write = await anonClient.from(table).insert({});
      expect(write.error?.code).toBe("42501");
      const update = await anonClient.from(table).update({}).not(TABLES[table], "is", null);
      expect(update.error?.code).toBe("42501");
      const del = await anonClient.from(table).delete().not(TABLES[table], "is", null);
      expect(del.error?.code).toBe("42501");
    });

    it("cannot be read, written or deleted by an authenticated user", async () => {
      const authed = await authenticatedClient();
      const read = await authed.from(table).select("*").limit(1);
      expect(read.error?.code).toBe("42501");
      const write = await authed.from(table).insert({});
      expect(write.error?.code).toBe("42501");
      const del = await authed.from(table).delete().not(TABLES[table], "is", null);
      expect(del.error?.code).toBe("42501");
    });
  });

  it("leaves the server path intact: service_role reads the tables and runs the functions", async () => {
    for (const table of Object.keys(TABLES)) {
      const read = await admin.from(table).select("*").limit(1);
      expect(read.error, table).toBeNull();
    }
    const purge = await admin.rpc("purge_abandoned_papelitos_matches", { p_idle: "100 years" });
    expect(purge.error).toBeNull();
    expect(purge.data).toBe(0);
    const idle = await admin.rpc("purge_idle_party_rooms", { p_idle: "100 years" });
    expect(idle.error).toBeNull();
    expect(idle.data).toBe(0);
  });
});
