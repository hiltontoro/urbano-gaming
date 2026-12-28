/**
 * Multi-table tournaments against a REAL local Postgres (migration 20261231120000). Run only on a loopback database.
 * Pinned: the sign-up limit holds when everybody signs up at once, the draw happens once, the rounds advance to a winner through
 * the database's own functions, a claim given back leaves the tournament as it was, and client roles reach none of it.
 */
import { randomUUID } from "crypto";

import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import { loadEnv } from "vite";

import { SupabaseGamingRepository } from "../lib/gaming/db/supabaseGamingRepository";
import { SupabasePokerRepository } from "../lib/gaming/poker/db/supabasePokerRepository";
import { SupabasePokerTournamentRepository } from "../lib/gaming/poker/tournaments/supabaseRepository";
import {
  advancePokerTournament,
  createPokerTournament,
  drawPokerTournamentTables,
  leavePokerTournament,
  registerForPokerTournament,
  viewPokerTournament,
} from "../lib/gaming/poker/tournaments/commands";
import { closeTable } from "../lib/gaming/poker/closeTable";
import { joinTable } from "../lib/gaming/poker/joinTable";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = env.SUPABASE_ANON_KEY;
if (!serviceKey || !anonKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required.");

const repos = {
  tournaments: new SupabasePokerTournamentRepository(supabaseUrl, serviceKey),
  poker: new SupabasePokerRepository(supabaseUrl, serviceKey),
};
const members = new SupabaseGamingRepository(supabaseUrl, serviceKey);
const service = createClient(supabaseUrl, serviceKey);
const anon = createClient(supabaseUrl, anonKey);
const HOST = randomUUID();
const authUserIds: string[] = [];

afterAll(async () => {
  await service.from("poker_tournaments").delete().eq("host_auth_user_id", HOST);
  for (const id of authUserIds) await service.auth.admin.deleteUser(id);
});

async function newMember() {
  const { data, error } = await service.auth.admin.createUser({ email: `poker-multi-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("could not create a test auth user");
  authUserIds.push(data.user.id);
  const displayName = `P ${randomUUID().slice(0, 8)}`;
  const record = await members.createGamingMember(data.user.id, displayName);
  return { gamingMemberId: record.gamingMemberId, displayName };
}
type Member = Awaited<ReturnType<typeof newMember>>;
const opened = (playerLimit: number) =>
  createPokerTournament(repos.tournaments, HOST, { name: "Contrato", playerLimit, roundMinutes: 10, finalLevelMinutes: 20 });
const look = (code: string, gamingMemberId: string | null = null) =>
  viewPokerTournament(repos, code, { authUserId: HOST, gamingMemberId });

describe("multi-table tournament on the database", () => {
  it("holds the limit when everybody signs up at once, and lets a name leave", async () => {
    const { code } = await opened(3);
    const people: Member[] = [];
    for (let i = 0; i < 5; i++) people.push(await newMember());
    const results = await Promise.allSettled(people.map((p) => registerForPokerTournament(repos.tournaments, code, p)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of results) if (r.status === "rejected") expect(String(r.reason)).toContain("full");
    const inside = people[results.findIndex((r) => r.status === "fulfilled")];
    await registerForPokerTournament(repos.tournaments, code, inside); // again: nothing changes
    await leavePokerTournament(repos.tournaments, code, inside.gamingMemberId);
    expect((await look(code)).registeredCount).toBe(2);
  });

  it("gives a failed draw back", async () => {
    const { code } = await opened(4);
    await expect(drawPokerTournamentTables(repos, code, HOST)).rejects.toThrow("At least 2");
    expect((await look(code)).status).toBe("REGISTRATION");
  });

  it("draws once and advances 7 players to a winner", async () => {
    const { code } = await opened(7);
    const people: Member[] = [];
    for (let i = 0; i < 7; i++) {
      people.push(await newMember());
      await registerForPokerTournament(repos.tournaments, code, people[i]);
    }
    const both = await Promise.allSettled([drawPokerTournamentTables(repos, code, HOST), drawPokerTournamentTables(repos, code, HOST)]);
    expect(both.some((r) => r.status === "fulfilled")).toBe(true);
    expect((await look(code)).organizer!.tables).toHaveLength(2);
    await expect(registerForPokerTournament(repos.tournaments, code, await newMember())).rejects.toThrow("closed");

    for (const round of [1, 2]) {
      const view = await look(code);
      expect([view.status, view.round]).toEqual(["SEATED", round]);
      for (const table of view.organizer!.tables) {
        for (const person of people.filter((p) => table.players.includes(p.displayName))) {
          await joinTable(repos.poker, table.roomCode, undefined, undefined, undefined, async () => ({ status: "member", ...person }));
        }
        await closeTable(repos.poker, table.pokerTableId);
      }
      await Promise.all([advancePokerTournament(repos, code), advancePokerTournament(repos, code)]);
    }
    const end = await look(code);
    expect(end.status).toBe("FINISHED");
    expect(people.map((p) => p.displayName)).toContain(end.winnerName);
    const out = await Promise.all(people.map((p) => look(code, p.gamingMemberId)));
    expect(out.filter((v) => v.eliminatedRound === null)).toHaveLength(1);
  }, 60_000);

  it("is out of reach of client roles", async () => {
    for (const table of ["poker_tournaments", "poker_tournament_entries", "poker_tournament_tables"]) {
      const { data, error } = await anon.from(table).select("*");
      expect(error, table).not.toBeNull();
      expect(data).toBeNull();
    }
    const id = randomUUID();
    for (const [name, args] of [
      ["register_poker_tournament", { p_tournament_id: id, p_gaming_member_id: id, p_display_name: "x" }],
      ["unregister_poker_tournament", { p_tournament_id: id, p_gaming_member_id: id }],
      ["release_poker_tournament_seating", { p_tournament_id: id, p_claimed_at: new Date().toISOString() }],
      ["save_poker_tournament_round", { p_tournament_id: id, p_claimed_at: new Date().toISOString(), p_tables: [], p_eliminated: [], p_finished: true, p_winner_name: null }],
    ] as const) {
      const { error } = await anon.rpc(name, args);
      expect(error?.code, name).toBe("42501");
    }
  });
});
