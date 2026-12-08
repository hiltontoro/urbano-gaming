import { randomUUID } from "node:crypto";

import { loadEnv } from "vite";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

/**
 * Duel server-only boundary: the browser-public key, signed in or not, can
 * neither touch the four Duel tables nor execute the Duel functions
 * (20261208052000). The server role keeps both. Pulse's own boundary lives in
 * pulseSupabaseRepository.contract.test.ts, and the closed Math Duel view in
 * mathDuelSupabaseRepository.contract.test.ts.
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
  const email = `duel-boundary-${randomUUID()}@example.test`;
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

const TABLES = ["duels", "duel_responses", "duel_math_challenges", "duel_math_responses"] as const;

const id = randomUUID();
// Arguments only need to reach the function: every call must be refused before its body runs.
// The four-argument submit_math_duel_answer_atomically overload cannot be selected through
// PostgREST (it is ambiguous with the five-argument one), so only the latter is called here.
const RPCS: Record<string, Record<string, unknown>> = {
  start_duel_atomically: {
    p_session_id: id, p_host_token: "x", p_competitor_a_participant_id: id, p_competitor_b_participant_id: id,
    p_prompt_text: "x", p_options: ["a", "b"], p_correct_option_index: 0,
  },
  submit_duel_response_atomically: { p_duel_id: id, p_participant_token: "x", p_selected_option_index: 0 },
  resolve_duel_atomically: { p_duel_id: id, p_host_token: "x" },
  resolve_duel_exceptionally_atomically: { p_duel_id: id, p_host_token: "x", p_resolution: "VOID", p_reason: "x" },
  start_math_duel_atomically: {
    p_session_id: id, p_host_token: "x", p_competitor_a_participant_id: id, p_competitor_b_participant_id: id, p_challenges: [],
  },
  submit_math_duel_answer_atomically: {
    p_duel_id: id, p_participant_token: "x", p_challenge_ordinal: 1, p_submitted_answer: 1, p_next_challenge: null,
  },
};

describe("Duel server-only boundary", () => {
  it("the anon client really is anonymous", async () => {
    expect(Boolean((await anon.auth.getSession()).data.session)).toBe(false);
  });

  describe.each(ROLES)("as %s", (role) => {
    describe.each(TABLES)("table %s", (table) => {
      // Each request names a column and a filter, so it exercises its own operation.
      const operations = {
        SELECT: () => clientFor(role).from(table).select("*").limit(1),
        INSERT: () => clientFor(role).from(table).insert({ duel_id: randomUUID() }),
        UPDATE: () => clientFor(role).from(table).update({ duel_id: randomUUID() }).eq("duel_id", randomUUID()),
        DELETE: () => clientFor(role).from(table).delete().eq("duel_id", randomUUID()),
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
      expect(error!.message).toContain("permission denied for function");
      expect(data ?? null).toBeNull();
    });
  });

  describe("the server role keeps its path", () => {
    it.each(TABLES)("reads %s", async (table) => {
      const { error } = await server.from(table).select("duel_id").limit(1);
      expect(error).toBeNull();
    });

    it.each(Object.keys(RPCS))("may execute %s", async (name) => {
      // The ids exist nowhere, so the function answers with its own refusal: it ran.
      const { error } = await server.rpc(name, RPCS[name]);
      expect(error, `${name}: expected the function's own refusal`).not.toBeNull();
      expect(error!.code, `${name}: ${error!.message}`).not.toBe("42501");
      expect(error!.code.startsWith("PGRST"), `${name}: ${error!.message}`).toBe(false);
    });
  });
});
