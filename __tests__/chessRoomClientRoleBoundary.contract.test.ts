import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { loadEnv } from "vite";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

/**
 * Chess is server-only: the browser-public key, signed in or not, can
 * neither touch its tables (which hold the players' seats) nor execute its
 * functions (20261228120000). The server role keeps both.
 */
const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = env.SUPABASE_ANON_KEY;
if (!supabaseUrl || !serviceKey || !anonKey) {
  throw new Error("SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required for contract tests.");
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
const server = createClient(supabaseUrl, serviceKey, noSession);
// Never signs in: a client that does keeps sending that user's token from then on.
const anon = createClient(supabaseUrl, anonKey, noSession);
let authed: SupabaseClient;
let authUserId: string | undefined;

beforeAll(async () => {
  const email = `chess-boundary-${randomUUID()}@example.test`;
  const password = `Pw-${randomUUID()}`;
  const created = await server.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw created.error ?? new Error("could not create the test user");
  authUserId = created.data.user.id;
  const signedIn = await createClient(supabaseUrl, anonKey, noSession).auth.signInWithPassword({ email, password });
  if (signedIn.error || !signedIn.data.session) throw signedIn.error ?? new Error("sign-in failed");
  authed = createClient(supabaseUrl, anonKey, {
    ...noSession,
    global: { headers: { Authorization: `Bearer ${signedIn.data.session.access_token}` } },
  });
});

afterAll(async () => {
  if (authUserId) await server.auth.admin.deleteUser(authUserId);
});

const ROLES = ["anon", "authenticated"] as const;
const clientFor = (role: (typeof ROLES)[number]) => (role === "anon" ? anon : authed);

/** Each table with a uuid column of its own, to name in the requests. */
const TABLES: Record<string, string> = {
  chess_rooms: "chess_room_id",
  chess_room_players: "chess_room_id",
  chess_room_matches: "chess_room_id",
};

const id = randomUUID();
const now = new Date().toISOString();
// Arguments only need to reach the function: every client call must be refused before its body runs.
// For the server role they name nothing that exists, so no call leaves anything behind.
const RPCS: Record<string, Record<string, unknown>> = {
  chess_lock_live_room: { p_chess_room_id: id },
  chess_time_left: { p_ms: 1000, p_since: now, p_now: now },
  chess_end_match: { p_chess_room_id: id, p_match_id: id, p_winner: null, p_reason: "AGREEMENT", p_now: now },
  chess_advance_room: { p_chess_room_id: id, p_now: now },
  chess_open_match: { p_chess_room_id: id, p_white: "HOME", p_now: now },
  chess_running_match: { p_chess_room_id: id, p_side: "HOME", p_match_number: 1 },
  create_chess_room_atomically: {
    p_chess_room_id: id, p_room_code: "ZZ", p_minutes: 10, p_display_name: "", p_display_name_key: "", p_token_hash: "x",
  },
  join_chess_room_atomically: {
    p_room_code: "ZZZZZZ-NO", p_display_name: "x", p_display_name_key: "x", p_token_hash: "x".repeat(64),
  },
  play_chess_move_atomically: {
    p_chess_room_id: id, p_side: "HOME", p_match_number: 1, p_ply: 0, p_uci: "e2e4", p_fen: "x", p_key: "x",
    p_irreversible: true, p_winner: null, p_end_reason: null, p_home_can_mate: true, p_away_can_mate: true,
  },
  resign_chess_match_atomically: { p_chess_room_id: id, p_side: "HOME", p_match_number: 1 },
  answer_chess_draw_atomically: { p_chess_room_id: id, p_side: "HOME", p_match_number: 1, p_action: "OFFER" },
  request_chess_rematch_atomically: { p_chess_room_id: id, p_side: "HOME", p_match_number: 1 },
  read_chess_room_atomically: { p_chess_room_id: id },
  preview_chess_room: { p_room_code: "ZZZZZZ-NO" },
  // A century: the server's own call below must not close anybody's room.
  purge_idle_chess_rooms: { p_idle: "100 years" },
};

const migration = readFileSync(
  resolve(__dirname, "../supabase/migrations/20261228120000_chess_rooms.sql"),
  "utf8"
);
const declared = (pattern: RegExp) => [...migration.matchAll(pattern)].map((m) => m[1]).sort();

describe("chess server-only boundary", () => {
  it("covers every table and function the migration creates", () => {
    expect(declared(/^create table public\.(\w+)/gm)).toEqual(Object.keys(TABLES).sort());
    expect(declared(/^create function public\.(\w+)/gm)).toEqual(Object.keys(RPCS).sort());
  });

  it("the anon client really is anonymous", async () => {
    expect(Boolean((await anon.auth.getSession()).data.session)).toBe(false);
  });

  describe.each(ROLES)("as %s", (role) => {
    describe.each(Object.keys(TABLES))("table %s", (table) => {
      const column = TABLES[table];
      const row = (): Record<string, string> => ({ [column]: randomUUID() });
      // What a client could actually send. The API demands a filter on UPDATE and
      // DELETE, and filtering needs SELECT, so those two prove the request is
      // refused, not that their own privilege is absent: the migration's
      // postcondition is what checks every privilege one by one.
      const operations = {
        SELECT: () => clientFor(role).from(table).select("*").limit(1),
        INSERT: () => clientFor(role).from(table).insert(row()),
        UPDATE: () => clientFor(role).from(table).update(row()).eq(column, randomUUID()),
        DELETE: () => clientFor(role).from(table).delete().eq(column, randomUUID()),
      };
      it.each(Object.keys(operations) as (keyof typeof operations)[])("refuses %s for lack of privilege", async (op) => {
        const { data, error } = await operations[op]();
        expect(error, `${role} ${op} ${table}: must be refused`).not.toBeNull();
        expect(error!.code, `${role} ${op} ${table}: ${error!.message}`).toBe("42501");
        // The table privilege itself is gone, not merely row security with a grant left in place.
        expect(error!.message).toContain("permission denied for table");
        expect(data ?? null).toBeNull();
      });
    });

    it.each(Object.keys(RPCS))("refuses to execute %s", async (name) => {
      const { data, error } = await clientFor(role).rpc(name, RPCS[name]);
      expect(error, `${role} ${name}: must be refused`).not.toBeNull();
      expect(error!.code, `${role} ${name}: ${error!.message}`).toBe("42501");
      // Refused at this function's own door. These run as the caller, so one left
      // open would still fail further in, on the next thing it touches.
      expect(error!.message).toContain(`permission denied for function ${name}`);
      expect(data ?? null).toBeNull();
    });
  });

  describe("the server role keeps its path", () => {
    it.each(Object.keys(TABLES))("reads %s", async (table) => {
      const { error } = await server.from(table).select(TABLES[table]).limit(1);
      expect(error).toBeNull();
    });

    it.each(Object.keys(RPCS))("may execute %s", async (name) => {
      // It either answers or raises its own refusal: either way it ran.
      const { error } = await server.rpc(name, RPCS[name]);
      if (error) {
        expect(error.code, `${name}: ${error.message}`).not.toBe("42501");
        expect(error.code.startsWith("PGRST"), `${name}: ${error.message}`).toBe(false);
      }
    });
  });
});
