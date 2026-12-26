import { loadEnv } from "vite";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { randomUUID } from "crypto";

import { SupabasePokerRepository } from "../lib/gaming/poker/db/supabasePokerRepository";
import { createTable } from "../lib/gaming/poker/createTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { dealHand } from "../lib/gaming/poker/dealHand";
import { startHand } from "../lib/gaming/poker/startHand";
import { applyPlayerAction } from "../lib/gaming/poker/applyPlayerAction";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { getTableState } from "../lib/gaming/poker/getTableState";
import { buildStandardDeck } from "../lib/gaming/poker/deck";
import { generateRoomCode } from "../lib/session/roomCode";
import { generateHostToken } from "../lib/session/hostToken";
import {
  PokerDisplayNameTakenError,
  PokerTableAccessDeniedError,
  PokerSeatTakenError,
  PokerInvalidSeatError,
  PokerTableFullError,
} from "../lib/gaming/poker/types";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { localSettlementDatabaseUrl } from "./helpers/localSettlementCleanup";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseServiceRoleKey) {
  throw new Error(
    "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for contract tests."
  );
}

const repo = new SupabasePokerRepository(supabaseUrl, supabaseServiceRoleKey);
const cleanupClient = createClient(supabaseUrl, supabaseServiceRoleKey);

const createdTableIds: string[] = [];

afterAll(async () => {
  // Dependency order: poker_hands and poker_seats both reference
  // poker_tables with a plain FK (no cascade) — children first.
  for (const pokerTableId of createdTableIds) {
    await cleanupClient.from("poker_hands").delete().eq("poker_table_id", pokerTableId);
    await cleanupClient.from("poker_seats").delete().eq("poker_table_id", pokerTableId);
    await cleanupClient.from("poker_tables").delete().eq("poker_table_id", pokerTableId);
  }
});

describe("SupabasePokerRepository contract", () => {
  it("full foundation pipeline against real local Postgres: table, seats, deal, privacy, reconnect", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);

    const alex = await joinTable(repo, table.roomCode, "Alex");
    const jordan = await joinTable(repo, table.roomCode, "Jordan");
    const sam = await joinTable(repo, table.roomCode, "Sam");
    expect([alex.seatNumber, jordan.seatNumber, sam.seatNumber]).toEqual([0, 1, 2]);

    await expect(joinTable(repo, table.roomCode, "alex")).rejects.toBeInstanceOf(
      PokerDisplayNameTakenError
    );

    const dealt = await dealHand(repo, table.pokerTableId);
    expect(dealt.alreadyDealt).toBe(false);
    expect(dealt.dealtSeatNumbers).toEqual([1, 2, 0]);

    const dealtAgain = await dealHand(repo, table.pokerTableId);
    expect(dealtAgain.alreadyDealt).toBe(true);
    expect(dealtAgain.pokerHandId).toBe(dealt.pokerHandId);

    const alexState = await getTableState(repo, table.pokerTableId, alex.participantToken);
    const jordanState = await getTableState(repo, table.pokerTableId, jordan.participantToken);
    const samState = await getTableState(repo, table.pokerTableId, sam.participantToken);
    const hostState = await getTableState(repo, table.pokerTableId, table.hostToken);

    expect(alexState.myHoleCards).toHaveLength(2);
    expect(jordanState.myHoleCards).toHaveLength(2);
    expect(samState.myHoleCards).toHaveLength(2);
    expect(hostState.myHoleCards).toBeNull();

    const allCards = [
      ...alexState.myHoleCards!,
      ...jordanState.myHoleCards!,
      ...samState.myHoleCards!,
    ];
    expect(new Set(allCards).size).toBe(6);

    // Direct network-payload privacy inspection against the real
    // repository's actual serialization, not a UI-rendering assumption.
    const alexJson = JSON.stringify(alexState);
    for (const card of [...jordanState.myHoleCards!, ...samState.myHoleCards!]) {
      expect(alexJson).not.toContain(`"${card}"`);
    }
    expect(alexJson).not.toContain("deckOrder");
    const hostJson = JSON.stringify(hostState);
    expect(hostJson).not.toContain("deckOrder");
    for (const card of allCards) {
      expect(hostJson).not.toContain(`"${card}"`);
    }

    // Reconnect: same token, same cards.
    const alexReconnected = await getTableState(repo, table.pokerTableId, alex.participantToken);
    expect(alexReconnected.myHoleCards).toEqual(alexState.myHoleCards);

    // Unknown token rejected.
    await expect(
      getTableState(repo, table.pokerTableId, "not-a-real-token")
    ).rejects.toBeInstanceOf(PokerTableAccessDeniedError);

    // Mid-hand join: seated but no cards yet.
    const casey = await joinTable(repo, table.roomCode, "Casey");
    const caseyState = await getTableState(repo, table.pokerTableId, casey.participantToken);
    expect(caseyState.myHoleCards).toBeNull();
  }, 30000);

  it("concurrent joins against the same table allocate distinct, gapless seat numbers", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);

    const results = await Promise.all(
      ["P1", "P2", "P3", "P4"].map((name) => joinTable(repo, table.roomCode, name))
    );
    const seatNumbers = results.map((r) => r.seatNumber).sort((a, b) => a - b);
    expect(seatNumbers).toEqual([0, 1, 2, 3]);
    expect(new Set(seatNumbers).size).toBe(4);
  }, 30000);

  it("gives the chair that was picked, fills gaps when none is, and stops at six", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);

    expect((await joinTable(repo, table.roomCode, "Ana", 4)).seatNumber).toBe(4);
    expect((await joinTable(repo, table.roomCode, "Beto", 1)).seatNumber).toBe(1);
    await expect(joinTable(repo, table.roomCode, "Caro", 4)).rejects.toBeInstanceOf(PokerSeatTakenError);
    // Past the domain's own check, straight to the function.
    await expect(
      repo.joinTable({
        pokerTableId: table.pokerTableId, displayName: "Caro", normalizedDisplayName: "caro",
        participantToken: generateHostToken(), seatNumber: 6,
      })
    ).rejects.toBeInstanceOf(PokerInvalidSeatError);

    for (const [name, chair] of [["Caro", 0], ["Dani", 2], ["Eli", 3], ["Fede", 5]] as const) {
      expect((await joinTable(repo, table.roomCode, name)).seatNumber).toBe(chair);
    }
    await expect(joinTable(repo, table.roomCode, "Gigi")).rejects.toBeInstanceOf(PokerTableFullError);
  }, 30000);

  it("two concurrent picks of one chair seat exactly one player", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);

    const results = await Promise.allSettled([
      joinTable(repo, table.roomCode, "Ana", 2),
      joinTable(repo, table.roomCode, "Beto", 2),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(PokerSeatTakenError);
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.seatNumber)).toEqual([2]);
  }, 30000);

  it("marks one chair per table as the creator's, only for the host token", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);
    const marked = async () =>
      (await repo.listSeatsForTable(table.pokerTableId)).filter((s) => s.isHost).map((s) => s.seatNumber);

    await joinTable(repo, table.roomCode, "Ana", 0, generateHostToken());
    expect(await marked()).toEqual([]);
    await joinTable(repo, table.roomCode, "Beto", 2, table.hostToken);
    await joinTable(repo, table.roomCode, "Caro", 1, table.hostToken);
    expect(await marked()).toEqual([2]);

    // The index itself, past the function.
    const { error } = await cleanupClient
      .from("poker_seats")
      .update({ is_host: true })
      .eq("poker_table_id", table.pokerTableId)
      .eq("seat_number", 0);
    expect(error?.code).toBe("23505");
  }, 30000);

  it("a late request for a hand already dealt and ended deals nothing", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");
    const fold = (hand: { pokerHandId: string; currentActorSeatNumber: number | null }) =>
      applyPlayerAction(repo, {
        pokerHandId: hand.pokerHandId, seatNumber: hand.currentActorSeatNumber!,
        actionType: "FOLD", amount: null, idempotencyKey: randomUUID(),
      });

    await fold(await startHand(repo, table.pokerTableId));
    const previousHand = await repo.getMostRecentHandForTable(table.pokerTableId);
    const second = await startHand(repo, table.pokerTableId);
    await fold(second);

    const late = await startHand(repo, table.pokerTableId, { previousHand });
    expect([late.pokerHandId, late.alreadyStarted]).toEqual([second.pokerHandId, true]);
    expect((await repo.getMostRecentHandForTable(table.pokerTableId))!.handOrdinal).toBe(2);
  }, 30000);

  it("concurrent double-tapped deal never produces two Hands for the same table", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");

    const [first, second] = await Promise.all([
      dealHand(repo, table.pokerTableId),
      dealHand(repo, table.pokerTableId),
    ]);

    // Exactly one of the two calls performed the real deal; the other
    // observed it as already dealt — never two distinct Hand rows.
    const alreadyDealtCount = [first.alreadyDealt, second.alreadyDealt].filter(Boolean).length;
    expect(alreadyDealtCount).toBe(1);
    expect(first.pokerHandId).toBe(second.pokerHandId);

    const { count } = await cleanupClient
      .from("poker_hands")
      .select("poker_hand_id", { count: "exact", head: true })
      .eq("poker_table_id", table.pokerTableId);
    expect(count).toBe(1);
  }, 30000);

  it("closeTable persists closed_at against real Postgres and is idempotent", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");

    const first = await closeTable(repo, table.pokerTableId);
    expect(first.alreadyClosed).toBe(false);
    expect(first.closedAt).toBeTruthy();

    const { data: row } = await cleanupClient
      .from("poker_tables")
      .select("closed_at")
      .eq("poker_table_id", table.pokerTableId)
      .single();
    expect(row?.closed_at).toBeTruthy();

    const second = await closeTable(repo, table.pokerTableId);
    expect(second.alreadyClosed).toBe(true);
    expect(second.closedAt).toBe(first.closedAt);
  }, 30000);

  it("closing a table with an active (non-COMPLETE) hand closes it and leaves the hand and the chips as they were", async () => {
    // 20261219140000: a table where somebody stopped playing could otherwise never be ended.
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    await joinTable(repo, table.roomCode, "Alex");
    await joinTable(repo, table.roomCode, "Jordan");
    const hand = await startHand(repo, table.pokerTableId);
    const stacksBefore = (await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.stack);

    const closed = await closeTable(repo, table.pokerTableId);
    expect(closed.alreadyClosed).toBe(false);

    const { data: row } = await cleanupClient
      .from("poker_tables")
      .select("closed_at")
      .eq("poker_table_id", table.pokerTableId)
      .single();
    expect(row?.closed_at).toBeTruthy();
    const kept = await repo.getHandById(hand.pokerHandId);
    expect(kept?.street).toBe("PRE_FLOP");
    expect(await repo.getHandResult(hand.pokerHandId)).toBeNull();
    expect((await repo.listSeatsForTable(table.pokerTableId)).map((s) => s.stack)).toEqual(stacksBefore);
    expect(await closeTable(repo, table.pokerTableId)).toMatchObject({ alreadyClosed: true });
  }, 30000);

  it("table/seat/stack history remains fully queryable after close — nothing is deleted", async () => {
    const table = await createTable(repo, { startingStack: 500, smallBlind: 5, bigBlind: 10 });
    createdTableIds.push(table.pokerTableId);
    const alex = await joinTable(repo, table.roomCode, "Alex");
    const jordan = await joinTable(repo, table.roomCode, "Jordan");
    const hand = await startHand(repo, table.pokerTableId);
    await applyPlayerAction(repo, {
      pokerHandId: hand.pokerHandId, seatNumber: hand.currentActorSeatNumber!,
      actionType: "FOLD", amount: null, idempotencyKey: randomUUID(),
    });

    await closeTable(repo, table.pokerTableId);

    const state = await getTableState(repo, table.pokerTableId, table.hostToken);
    expect(state.closedAt).toBeTruthy();
    expect(state.seats.map((s) => s.seatNumber).sort()).toEqual(
      [alex.seatNumber, jordan.seatNumber].sort()
    );
    expect(state.handResult).not.toBeNull();

    const { count: handCount } = await cleanupClient
      .from("poker_hands")
      .select("poker_hand_id", { count: "exact", head: true })
      .eq("poker_table_id", table.pokerTableId);
    expect(handCount).toBe(1);
  }, 30000);

  it("closing an already-registered Room Registry room code leaves the rooms row untouched", async () => {
    const table = await createTable(repo);
    createdTableIds.push(table.pokerTableId);
    const { data: roomBefore } = await cleanupClient
      .from("rooms")
      .select("*")
      .eq("room_code", table.roomCode)
      .maybeSingle();
    expect(roomBefore).not.toBeNull();

    await closeTable(repo, table.pokerTableId);

    const { data: roomAfter } = await cleanupClient
      .from("rooms")
      .select("*")
      .eq("room_code", table.roomCode)
      .maybeSingle();
    expect(roomAfter).toEqual(roomBefore);

    // A second table can never claim the same, now-closed, room code —
    // rooms.room_code has no closed_at awareness at all (see
    // resolveRoom.ts), so this must fail exactly like any other
    // already-issued code, not merely like an already-closed table.
    const { error } = await cleanupClient.rpc("create_poker_table_atomically", {
      p_poker_table_id: randomUUID(),
      p_room_code: table.roomCode,
      p_host_token: randomUUID(),
      p_max_seats: 6,
      p_starting_stack: 1000,
      p_small_blind: 5,
      p_big_blind: 10,
    });
    expect(error).not.toBeNull();
    expect(error?.message).toContain("rooms_room_code_unique");
  }, 30000);
});

// ---------------------------------------------------------------------
// Server-only boundary (migration 20261208215947)
// ---------------------------------------------------------------------

/**
 * The six Poker tables and the seven Poker functions belong to the server.
 * The browser never reaches them: every Poker read and write goes through
 * the application server, which uses the service key.
 *
 * These tests hold that boundary in place with the database's own answers:
 * the catalog (including the privileges no request can exercise safely,
 * such as TRUNCATE), and real requests made with the real public key and
 * with a real signed-in user's token. Each client request is well formed —
 * the object exists and the arguments are valid — so a refusal is about the
 * role and nothing else. The server's own identical call then demonstrates
 * that for the seven functions and for INSERT and SELECT on the six tables;
 * UPDATE and DELETE have no server twin by design, and their per-operation
 * guarantee lives in the catalog test (the refusal of a filtered UPDATE or
 * DELETE would also follow from a missing SELECT alone).
 *
 * The catalog connection and the API address the same database: the first
 * thing the suite does is check that the user the API creates is visible on
 * the direct connection.
 *
 * They only read the catalog and write their own synthetic rows. They never
 * change a privilege, a policy or a definition, and never send TRUNCATE.
 */

const POKER_TABLES = [
  "poker_tables",
  "poker_seats",
  "poker_hands",
  "poker_hand_players",
  "poker_hand_actions",
  "poker_hand_results",
];

const POKER_FUNCTION_SIGNATURES = [
  // 20261222200000 added the optional history flag and the optional member id; 20261226120000 the optional tournament settings
  // (the old calls still work: all three have defaults).
  "create_poker_table_atomically(uuid, text, text, integer, integer, integer, integer, boolean, jsonb)",
  "join_poker_table_atomically(uuid, uuid, text, text, text, timestamp with time zone, integer, boolean, uuid)",
  "deal_poker_hand_atomically(uuid, uuid, integer, integer[], jsonb)",
  "start_poker_hand_atomically(uuid, uuid, integer, integer[], integer, integer, integer, jsonb)",
  "apply_player_action_atomically(uuid, integer, text, integer, text)",
  "settle_showdown_atomically(uuid, jsonb, jsonb, jsonb)",
  "close_poker_table_atomically(uuid)",
];
const POKER_FUNCTION_NAMES = POKER_FUNCTION_SIGNATURES.map((signature) => signature.split("(")[0]);

/**
 * Table operations the server performs, directly or inside the seven
 * functions. A lower bound only: the server may hold more, and these tests
 * take no position on that.
 */
const SERVER_TABLE_OPERATIONS: Record<string, string[]> = {
  poker_tables: ["insert", "select", "update"],
  poker_seats: ["insert", "select", "update"],
  poker_hands: ["insert", "select", "update"],
  poker_hand_players: ["insert", "select", "update"],
  poker_hand_actions: ["insert", "select"],
  poker_hand_results: ["insert", "select"],
};

/**
 * Every role a request through the API can run as, other than the server's:
 * the API's login role and whatever it may become, never passing through
 * service_role. On the supported stacks that is authenticator, anon and
 * authenticated; a role added later is covered without editing this file.
 */
const CLIENT_ROLES_CTE = `
  with recursive reachable(oid) as (
    select r.oid from pg_roles r where r.rolname = 'authenticator'
    union
    select m.roleid from pg_auth_members m join reachable r on m.member = r.oid
     where m.roleid <> (select s.oid from pg_roles s where s.rolname = 'service_role')
  ), client_roles as (
    select r.oid, r.rolname::text as rolname from pg_roles r
     where (r.oid in (select oid from reachable) or r.rolname in ('anon', 'authenticated'))
       and r.rolname <> 'service_role'
  )`;

const LOCAL_DATABASE_REJECTION =
  "Refusing to open a database connection for the Poker boundary tests: the local database URL must name 127.0.0.1 or localhost.";

/**
 * A direct connection to the LOCAL database, for the catalog and for
 * removing this suite's own rows. The URL comes from the shared loopback
 * helper, which has already refused anything but 127.0.0.1 or localhost.
 * The driver would let a "host" query parameter replace the host named in a
 * connection URL, so the URL itself is never handed to it: only its parsed
 * pieces are, and the host is the one that was checked. A query string is
 * ignored. The fixed message never echoes the value (it carries a password).
 */
function localDatabase(): Client {
  const url = new URL(localSettlementDatabaseUrl());
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(LOCAL_DATABASE_REJECTION);
  }
  return new Client({
    host: url.hostname,
    port: url.port ? Number(url.port) : 5432,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres",
    statement_timeout: 30000,
  });
}

/** One catalog query, inside a transaction that cannot write. */
async function readCatalog<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = localDatabase();
  await client.connect();
  try {
    await client.query("begin transaction read only");
    const { rows } = await client.query(sql, params);
    return rows as T[];
  } finally {
    await client.query("rollback").catch(() => undefined);
    await client.end();
  }
}

/** Removes every Poker row of the given tables, children first, and their room registrations. Nothing else. */
async function removePokerRows(pokerTableIds: string[]): Promise<void> {
  if (pokerTableIds.length === 0) return;
  const hands = "(select h.poker_hand_id from public.poker_hands h where h.poker_table_id = any($1::uuid[]))";
  const client = localDatabase();
  await client.connect();
  try {
    await client.query("begin");
    await client.query(`delete from public.poker_hand_results where poker_hand_id in ${hands}`, [pokerTableIds]);
    await client.query(`delete from public.poker_hand_actions where poker_hand_id in ${hands}`, [pokerTableIds]);
    await client.query(`delete from public.poker_hand_players where poker_hand_id in ${hands}`, [pokerTableIds]);
    await client.query("delete from public.poker_hands where poker_table_id = any($1::uuid[])", [pokerTableIds]);
    await client.query("delete from public.poker_seats where poker_table_id = any($1::uuid[])", [pokerTableIds]);
    await client.query("delete from public.rooms where poker_table_id = any($1::uuid[])", [pokerTableIds]);
    await client.query("delete from public.poker_tables where poker_table_id = any($1::uuid[])", [pokerTableIds]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

type ClientRoleName = "anon" | "authenticated";
type ApiResult = { error: { code?: string; message?: string } | null; status: number };

/** How the API reports SQLSTATE 42501: 401 without a signed-in user, 403 with one. */
const REFUSED_HTTP_STATUS: Record<ClientRoleName, number> = { anon: 401, authenticated: 403 };

/**
 * The database itself refused the request for lack of privilege on the
 * object the request addressed. "for function X" means EXECUTE was refused
 * (not a table inside a function that could still be called); "for table X"
 * means a missing table privilege (a row-security refusal carries the same
 * SQLSTATE but a different message). The HTTP status also shows which role
 * the request really ran as.
 */
function expectRefused(label: string, role: ClientRoleName, object: string, result: ApiResult): void {
  expect(result.error, `${label}: must be refused`).not.toBeNull();
  expect({ code: result.error?.code, message: result.error?.message, status: result.status }, label).toEqual({
    code: "42501",
    message: `permission denied for ${object}`,
    status: REFUSED_HTTP_STATUS[role],
  });
}

/** The server's own request went through. Only the code and message are reported on failure, never row data. */
function expectServed(label: string, result: ApiResult): void {
  expect(result.error ? { code: result.error.code, message: result.error.message } : null, label).toBeNull();
}

describe("Poker server-only boundary", () => {
  const boundaryTableIds: string[] = [];
  let boundaryAuthUserId: string | null = null;
  let clientRoles: Array<{ name: ClientRoleName; client: SupabaseClient }> = [];

  beforeAll(async () => {
    const anonKey = env.SUPABASE_ANON_KEY;
    if (!anonKey) {
      throw new Error("SUPABASE_ANON_KEY is required for the Poker boundary contract tests.");
    }
    const options = { auth: { persistSession: false, autoRefreshToken: false } };

    // A real signed-in user: created by the local Auth server, whose token carries role "authenticated".
    const email = `poker-boundary-${randomUUID()}@example.com`;
    const password = `Pw-${randomUUID()}`;
    const created = await cleanupClient.auth.admin.createUser({ email, email_confirm: true, password });
    if (created.error || !created.data.user) {
      throw new Error("Could not create the local test user for the Poker boundary contract tests.");
    }
    boundaryAuthUserId = created.data.user.id;

    // The catalog connection and the API must address the same database: the user the API just created must be
    // visible on the direct connection. Without this, the catalog tests could describe a different database.
    const paired = await readCatalog<{ n: number }>("select count(*)::int as n from auth.users where id = $1::uuid", [
      boundaryAuthUserId,
    ]);
    if (paired[0]?.n !== 1) {
      throw new Error("The Poker boundary tests' direct database connection and SUPABASE_URL do not address the same local database.");
    }

    const signedIn = await createClient(supabaseUrl, anonKey, options).auth.signInWithPassword({ email, password });
    if (signedIn.error || !signedIn.data.session) {
      throw new Error("Could not sign in the local test user for the Poker boundary contract tests.");
    }

    clientRoles = [
      { name: "anon", client: createClient(supabaseUrl, anonKey, options) },
      {
        name: "authenticated",
        client: createClient(supabaseUrl, anonKey, {
          ...options,
          global: { headers: { Authorization: `Bearer ${signedIn.data.session.access_token}` } },
        }),
      },
    ];
  }, 60000);

  afterAll(async () => {
    // Rows first, so a failing Auth call cannot leave them behind; then the user, whose failure is reported (fixed text).
    try {
      await removePokerRows(boundaryTableIds);
    } finally {
      if (boundaryAuthUserId) {
        const removed = await cleanupClient.auth.admin.deleteUser(boundaryAuthUserId);
        if (removed.error) throw new Error("Could not remove the local test user of the Poker boundary contract tests.");
      }
    }
  }, 60000);

  it("catalog: each Poker table has row level security on, no policy, and no privilege of any kind for a client role", async () => {
    const roles = await readCatalog<{ rolname: string }>(`${CLIENT_ROLES_CTE} select rolname from client_roles order by 1`);
    expect(roles.map((role) => role.rolname)).toEqual(expect.arrayContaining(["anon", "authenticated", "authenticator"]));

    const tables = await readCatalog<{
      table_name: string;
      is_ordinary_table: boolean;
      row_security: boolean;
      row_security_forced: boolean;
      policies: number;
      roles_with_a_privilege: string[];
      client_grantees: string[];
      client_column_grants: number;
      server_operations: string[];
    }>(
      `${CLIENT_ROLES_CTE}
       select c.relname::text as table_name,
              c.relkind = 'r' as is_ordinary_table,
              c.relrowsecurity as row_security,
              c.relforcerowsecurity as row_security_forced,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
              -- effective privileges, whatever their source: a direct grant, PUBLIC, or a role the client role belongs to.
              -- TRUNCATE, REFERENCES, TRIGGER and MAINTAIN are checked here because no request may try them safely.
              (select coalesce(array_agg(r.rolname order by r.rolname), '{}'::text[]) from client_roles r
                where has_table_privilege(r.oid, c.oid, 'select,insert,update,delete,truncate,references,trigger')
                   or has_any_column_privilege(r.oid, c.oid, 'select,insert,update,references')
                   or case when current_setting('server_version_num')::int >= 170000
                           then has_table_privilege(r.oid, c.oid, 'maintain') else false end) as roles_with_a_privilege,
              -- and nothing listed for them at all, of any privilege type, on the table or on a column
              (select coalesce(array_agg(distinct case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end), '{}'::text[])
                 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                where a.grantee = 0 or a.grantee in (select oid from client_roles)) as client_grantees,
              (select count(*)::int from pg_attribute t, aclexplode(t.attacl) a
                where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped
                  and (a.grantee = 0 or a.grantee in (select oid from client_roles))) as client_column_grants,
              (select coalesce(array_agg(o.operation order by o.operation), '{}'::text[])
                 from unnest(array['insert', 'select', 'update']) as o(operation)
                where has_table_privilege('service_role', c.oid, o.operation)) as server_operations
         from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relname = any($1::text[])
        order by 1`,
      [POKER_TABLES]
    );

    expect(tables.map((table) => table.table_name)).toEqual([...POKER_TABLES].sort());
    for (const table of tables) {
      const { server_operations: serverOperations, ...boundary } = table;
      expect(boundary).toEqual({
        table_name: table.table_name,
        is_ordinary_table: true,
        row_security: true,
        row_security_forced: false,
        policies: 0,
        roles_with_a_privilege: [],
        client_grantees: [],
        client_column_grants: 0,
      });
      expect(serverOperations, `${table.table_name}: operations the server keeps`).toEqual(
        expect.arrayContaining(SERVER_TABLE_OPERATIONS[table.table_name])
      );
    }
  }, 30000);

  it("catalog: the seven Poker functions exist with exactly these signatures, executable by the server and by no client role", async () => {
    const functions = await readCatalog<{
      signature: string;
      is_plain_function: boolean;
      roles_with_execute: string[];
      client_grantees: string[];
      server_can_execute: boolean;
    }>(
      `${CLIENT_ROLES_CTE}
       select p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as signature,
              p.prokind = 'f' as is_plain_function,
              (select coalesce(array_agg(r.rolname order by r.rolname), '{}'::text[]) from client_roles r
                where has_function_privilege(r.oid, p.oid, 'execute')) as roles_with_execute,
              (select coalesce(array_agg(distinct case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end), '{}'::text[])
                 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where a.grantee = 0 or a.grantee in (select oid from client_roles)) as client_grantees,
              has_function_privilege('service_role', p.oid, 'execute') as server_can_execute
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.proname = any($1::text[])
        order by 1`,
      [POKER_FUNCTION_NAMES]
    );

    // Every signature that carries one of the seven names: an extra overload would be a second, unreviewed way in.
    expect(functions.map((fn) => fn.signature)).toEqual([...POKER_FUNCTION_SIGNATURES].sort());
    for (const fn of functions) {
      expect(fn).toEqual({
        signature: fn.signature,
        is_plain_function: true,
        roles_with_execute: [],
        client_grantees: [],
        server_can_execute: true,
      });
    }
  }, 30000);

  it("catalog: nothing a client role can use leads back to the Poker tables (no view over them, no privileged function that names them)", async () => {
    const views = await readCatalog<{ name: string }>(
      `select distinct v.oid::regclass::text as name
         from pg_depend d
         join pg_rewrite w on w.oid = d.objid
         join pg_class v on v.oid = w.ev_class
        where d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass
          and d.refobjid in (select c.oid from pg_class c
                              where c.relnamespace = 'public'::regnamespace and c.relname = any($1::text[]))
          and v.oid <> d.refobjid
        order by 1`,
      [POKER_TABLES]
    );
    expect(views).toEqual([]);

    // A SECURITY DEFINER function runs with its owner's privileges. This is a deliberately broad tripwire, not a proof:
    // it lists every such function a client role may execute whose definition (name, argument and result names, body,
    // comments included) contains the text "poker_" or one of the two Poker function names that lack it. It therefore
    // also fires on rooms.poker_table_id or on a comment; a hit means "decide before it exists", not "the boundary is
    // broken". It does not see a definer function that reaches the tables through dynamic SQL or an invoker helper, a
    // definer trigger function whose EXECUTE no client role holds, or a function that changes role: those need review.
    const functions = await readCatalog<{ name: string }>(
      `${CLIENT_ROLES_CTE}
       select p.oid::regprocedure::text as name
         from pg_proc p
        where p.prosecdef
          and exists (select 1 from client_roles r where has_function_privilege(r.oid, p.oid, 'execute'))
          and case when p.prokind in ('f', 'p')
                   then pg_get_functiondef(p.oid) ~* '(poker_|apply_player_action_atomically|settle_showdown_atomically)'
                   else false end
        order by 1`
    );
    expect(functions).toEqual([]);
  }, 30000);

  it("anon and authenticated are refused EXECUTE on every Poker function, nothing changes, and the server's identical calls succeed", async () => {
    const deck = buildStandardDeck();
    const seated = async (names: string[]): Promise<string> => {
      const table = await createTable(repo);
      boundaryTableIds.push(table.pokerTableId);
      for (const name of names) await joinTable(repo, table.roomCode, name);
      return table.pokerTableId;
    };
    // Heads-up, seats 0 and 1, dealer 0: dealt [1, 0], small blind 0, big blind 1, first to act before the flop 0.
    const startHeadsUp = async (pokerTableId: string): Promise<string> => {
      const { hand } = await repo.startHand({
        pokerTableId, dealerSeatNumber: 0, dealtSeatNumbers: [1, 0],
        smallBlindSeatNumber: 0, bigBlindSeatNumber: 1, preFlopFirstActorSeatNumber: 0, deckOrder: deck,
      });
      return hand.pokerHandId;
    };

    // One table per function, each left in exactly the state that function needs.
    const tableToJoin = await seated(["Ana"]);
    const tableToStart = await seated(["Ana", "Beto"]);
    const tableToDeal = await seated(["Ana", "Beto"]);
    const tableToClose = await seated(["Ana"]);
    const handToActOn = await startHeadsUp(await seated(["Ana", "Beto"]));
    // A hand played to showdown and not yet settled. The repository's own action call is used, not the domain
    // handler, which would settle the hand itself.
    const handToSettle = await startHeadsUp(await seated(["Ana", "Beto"]));
    let turn = await repo.applyPlayerAction({
      pokerHandId: handToSettle, seatNumber: 0, actionType: "CALL", amount: null, idempotencyKey: randomUUID(),
    });
    for (let actions = 1; !turn.showdownReached; actions++) {
      if (actions > 12 || turn.handOver || turn.currentActorSeatNumber === null) {
        throw new Error("The fixture hand did not reach showdown.");
      }
      turn = await repo.applyPlayerAction({
        pokerHandId: handToSettle, seatNumber: turn.currentActorSeatNumber, actionType: "CHECK", amount: null,
        idempotencyKey: randomUUID(),
      });
    }

    const newTableId = randomUUID();
    boundaryTableIds.push(newTableId);
    const startedHandId = randomUUID();
    const dealtHandId = randomUUID();

    // Arguments that satisfy each function's real signature and rules; `observe` reads, as the server, the one fact
    // the call would change.
    const calls: Array<{ fn: string; args: Record<string, unknown>; observe: () => Promise<unknown> }> = [
      {
        fn: "create_poker_table_atomically",
        args: {
          p_poker_table_id: newTableId, p_room_code: generateRoomCode(), p_host_token: generateHostToken(),
          p_max_seats: 6, p_starting_stack: 1000, p_small_blind: 5, p_big_blind: 10,
        },
        observe: async () => (await repo.getTableById(newTableId)) !== null,
      },
      {
        fn: "join_poker_table_atomically",
        args: {
          p_poker_seat_id: randomUUID(), p_poker_table_id: tableToJoin, p_display_name: "Caro",
          p_normalized_display_name: "caro", p_participant_token: generateHostToken(),
          p_joined_at: new Date().toISOString(),
        },
        observe: async () => (await repo.listSeatsForTable(tableToJoin)).length,
      },
      {
        fn: "start_poker_hand_atomically",
        args: {
          p_poker_hand_id: startedHandId, p_poker_table_id: tableToStart, p_dealer_seat_number: 0,
          p_dealt_seat_numbers: [1, 0], p_small_blind_seat_number: 0, p_big_blind_seat_number: 1,
          p_pre_flop_first_actor_seat_number: 0, p_deck_order: deck,
        },
        observe: async () => (await repo.getHandById(startedHandId)) !== null,
      },
      {
        fn: "deal_poker_hand_atomically",
        args: {
          p_poker_hand_id: dealtHandId, p_poker_table_id: tableToDeal, p_dealer_seat_number: 0,
          p_dealt_seat_numbers: [1, 0], p_deck_order: deck,
        },
        observe: async () => (await repo.getHandById(dealtHandId)) !== null,
      },
      {
        fn: "apply_player_action_atomically",
        args: {
          p_poker_hand_id: handToActOn, p_seat_number: 0, p_action_type: "FOLD", p_amount: null,
          p_idempotency_key: randomUUID(),
        },
        observe: async () => (await repo.listActionsForHand(handToActOn)).length,
      },
      {
        fn: "settle_showdown_atomically",
        // Two players: the board is deck positions 5-7, 9 and 11; seat 1 holds positions 0 and 2, seat 0 holds 1 and 3.
        args: {
          p_poker_hand_id: handToSettle,
          p_board: [deck[5], deck[6], deck[7], deck[9], deck[11]],
          p_pots: [{ amount: 20, eligibleSeatNumbers: [0, 1], payouts: [{ seatNumber: 0, amount: 20 }] }],
          p_showdown_hands: {
            0: { cards: [deck[1], deck[3]], rankName: "contract", descr: "contract" },
            1: { cards: [deck[0], deck[2]], rankName: "contract", descr: "contract" },
          },
        },
        observe: async () => (await repo.getHandResult(handToSettle)) !== null,
      },
      {
        fn: "close_poker_table_atomically",
        args: { p_poker_table_id: tableToClose },
        observe: async () => (await repo.getTableById(tableToClose))?.closedAt ?? null,
      },
    ];
    expect(calls.map((call) => call.fn).sort()).toEqual([...POKER_FUNCTION_NAMES].sort());
    expect(clientRoles.map((role) => role.name)).toEqual(["anon", "authenticated"]);

    for (const call of calls) {
      const before = await call.observe();
      for (const role of clientRoles) {
        expectRefused(
          `${role.name} rpc ${call.fn}`, role.name, `function ${call.fn}`,
          await role.client.rpc(call.fn, call.args)
        );
      }
      expect(await call.observe(), `${call.fn}: the refused calls changed nothing`).toEqual(before);

      expectServed(`service_role rpc ${call.fn}`, await cleanupClient.rpc(call.fn, call.args));
      expect(await call.observe(), `${call.fn}: the server's identical call took effect`).not.toEqual(before);
    }
  }, 120000);

  it("anon and authenticated are refused SELECT, INSERT, UPDATE and DELETE on every Poker table, and nothing is read or written", async () => {
    const pokerTableId = randomUUID();
    boundaryTableIds.push(pokerTableId);
    const pokerHandId = randomUUID();
    const normalizedName = `raw-${randomUUID()}`;

    // One valid synthetic row per table, parents first; `key` is its primary key, `change` a valid update of it.
    const targets: Array<{
      table: string;
      key: Record<string, unknown>;
      row: Record<string, unknown>;
      change: Record<string, unknown>;
    }> = [
      {
        table: "poker_tables",
        key: { poker_table_id: pokerTableId },
        row: {
          poker_table_id: pokerTableId, room_code: generateRoomCode(), host_token: generateHostToken(),
          max_seats: 6, starting_stack: 1000, small_blind: 5, big_blind: 10,
        },
        change: { max_seats: 5 },
      },
      (() => {
        const pokerSeatId = randomUUID();
        return {
          table: "poker_seats",
          key: { poker_seat_id: pokerSeatId },
          row: {
            poker_seat_id: pokerSeatId, poker_table_id: pokerTableId, seat_number: 0, display_name: normalizedName,
            normalized_display_name: normalizedName, participant_token: generateHostToken(), stack: 1000,
          },
          change: { stack: 999999 },
        };
      })(),
      {
        table: "poker_hands",
        key: { poker_hand_id: pokerHandId },
        row: {
          poker_hand_id: pokerHandId, poker_table_id: pokerTableId, hand_ordinal: 1, dealer_seat_number: 0,
          dealt_seat_numbers: [0, 1], deck_order: buildStandardDeck(), street: "COMPLETE",
        },
        change: { current_bet: 1 },
      },
      {
        table: "poker_hand_players",
        key: { poker_hand_id: pokerHandId, seat_number: 0 },
        row: { poker_hand_id: pokerHandId, seat_number: 0 },
        change: { folded: true },
      },
      (() => {
        const pokerHandActionId = randomUUID();
        return {
          table: "poker_hand_actions",
          key: { poker_hand_action_id: pokerHandActionId },
          row: {
            poker_hand_action_id: pokerHandActionId, poker_hand_id: pokerHandId, action_ordinal: 1,
            street: "PRE_FLOP", seat_number: 0, action_type: "FOLD", amount: 0, idempotency_key: randomUUID(),
          },
          change: { amount: 1 },
        };
      })(),
      {
        table: "poker_hand_results",
        key: { poker_hand_id: pokerHandId },
        row: { poker_hand_id: pokerHandId, pots: [] },
        change: { board: ["AS"] },
      },
    ];
    expect(targets.map((target) => target.table)).toEqual(POKER_TABLES);
    expect(clientRoles.map((role) => role.name)).toEqual(["anon", "authenticated"]);

    // What the server sees at a row's key. Compared as text and never printed: the rows hold tokens and a deck.
    const stored = async (target: (typeof targets)[number]): Promise<string> => {
      const { data, error } = await cleanupClient.from(target.table).select("*").match(target.key);
      if (error) throw new Error(`The server could not read ${target.table}.`);
      return JSON.stringify(data);
    };

    // INSERT: refused, nothing stored; then the server stores the identical row, so the request was a valid one.
    for (const target of targets) {
      for (const role of clientRoles) {
        expectRefused(
          `${role.name} insert ${target.table}`, role.name, `table ${target.table}`,
          await role.client.from(target.table).insert(target.row)
        );
      }
      expect((await stored(target)) === "[]", `${target.table}: the refused inserts stored nothing`).toBe(true);
      expectServed(`service_role insert ${target.table}`, await cleanupClient.from(target.table).insert(target.row));
    }

    // SELECT, UPDATE and DELETE, each aimed at the row that now exists: refused, and the row is left as it was.
    for (const target of targets) {
      const before = await stored(target);
      expect(JSON.parse(before), `${target.table}: the server reads the row`).toHaveLength(1);
      for (const role of clientRoles) {
        const from = () => role.client.from(target.table);
        expectRefused(
          `${role.name} select ${target.table}`, role.name, `table ${target.table}`,
          await from().select("*").match(target.key)
        );
        expectRefused(
          `${role.name} update ${target.table}`, role.name, `table ${target.table}`,
          await from().update(target.change).match(target.key)
        );
        expectRefused(
          `${role.name} delete ${target.table}`, role.name, `table ${target.table}`,
          await from().delete().match(target.key)
        );
      }
      expect((await stored(target)) === before, `${target.table}: the row is unchanged and still there`).toBe(true);
    }
  }, 120000);
});
