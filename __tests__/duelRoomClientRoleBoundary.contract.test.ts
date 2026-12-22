import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { loadEnv } from "vite";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

/**
 * The host-less duel is server-only: the browser-public key, signed in or not,
 * can neither touch its tables nor execute its functions
 * (20261211120000). The server role keeps both. The hosted Duel has its own
 * boundary in duelClientRoleBoundary.contract.test.ts.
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
  const email = `duel-room-boundary-${randomUUID()}@example.test`;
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
  duel_questions: "question_id",
  duel_rooms: "duel_room_id",
  duel_room_players: "duel_room_id",
  duel_room_matches: "duel_room_id",
  duel_room_rounds: "duel_room_id",
  duel_room_answers: "round_id",
  duel_question_reports: "report_id",
};

const id = randomUUID();
const now = new Date().toISOString();
// Arguments only need to reach the function: every client call must be refused before its body runs.
// For the server role they name nothing that exists, so no call leaves anything behind.
const RPCS: Record<string, Record<string, unknown>> = {
  duel_category_is_offered: { p_category: "zz_no_existe" },
  duel_lock_live_room: { p_duel_room_id: id },
  duel_math_fixture: {},
  duel_math_sudden_death: {},
  duel_open_round: { p_duel_room_id: id, p_match_id: id, p_category: "zz_no_existe", p_number: 1, p_opens_at: now },
  duel_advance_room: { p_duel_room_id: id, p_now: now },
  duel_start_match: { p_duel_room_id: id, p_now: now },
  create_duel_room_atomically: {
    p_duel_room_id: id, p_room_code: "ZZ", p_category: "zz_no_existe", p_display_name: "x",
    p_display_name_key: "x", p_token_hash: "x".repeat(64), p_question_count: 5,
  },
  join_duel_room_atomically: {
    p_room_code: "ZZZZZZ-NO", p_display_name: "x", p_display_name_key: "x", p_token_hash: "x".repeat(64),
  },
  confirm_duel_player_atomically: { p_duel_room_id: id, p_side: "HOME" },
  submit_duel_room_answer_atomically: { p_duel_room_id: id, p_side: "HOME", p_round_id: id, p_answer: 0 },
  request_duel_rematch_atomically: { p_duel_room_id: id, p_side: "HOME", p_match_number: 1, p_category: null },
  report_duel_question_atomically: { p_duel_room_id: id, p_side: "HOME", p_round_id: id },
  read_duel_room_atomically: { p_duel_room_id: id },
  preview_duel_room: { p_room_code: "ZZZZZZ-NO" },
  count_duel_questions_by_category: {},
  // A century: the server's own call below must not close anybody's room.
  purge_idle_duel_rooms: { p_idle: "100 years" },
};

const migration = readFileSync(
  resolve(__dirname, "../supabase/migrations/20261222120000_duel_rooms_without_host.sql"),
  "utf8"
);
const declared = (pattern: RegExp) => [...migration.matchAll(pattern)].map((m) => m[1]).sort();

describe("host-less duel server-only boundary", () => {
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
