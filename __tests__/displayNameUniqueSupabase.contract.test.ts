/**
 * One display name, one account — as the database enforces it (migration 20261224120000). Real Postgres, Auth and PostgREST.
 * It needs a local Supabase with the migrations applied and deletes every user it creates.
 */
import { randomUUID } from "node:crypto";

import { loadEnv } from "vite";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";

import { SupabaseGamingRepository } from "../lib/gaming/db/supabaseGamingRepository";
import { isDisplayNameTaken } from "../lib/gaming/displayName";
import { EmptyGamingDisplayNameError, GamingDisplayNameTakenError } from "../lib/gaming/types";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";
import { uniqueName } from "./helpers/uniqueName";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for contract tests.");

const repo = new SupabaseGamingRepository(supabaseUrl, serviceKey);
const admin = createClient(supabaseUrl, serviceKey);
const createdUsers: string[] = [];

async function user(): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({ email: `name-contract-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("auth user");
  createdUsers.push(data.user.id);
  return data.user.id;
}
const free = async (name: string) => {
  const { data, error } = await admin.rpc("is_gaming_display_name_available", { p_display_name: name });
  if (error) throw error;
  return data as boolean;
};
const saveProfile = (authUserId: string, name: string) => admin.rpc("update_gaming_member_profile_preferences_v2", {
  p_auth_user_id: authUserId, p_display_name: name, p_phone: null, p_favorite_teams: [], p_favorite_food: null, p_sex: null,
  p_birth_date: null, p_music_genres: [], p_game_categories: [], p_favorite_games: null, p_revision: 0 });

afterAll(async () => { for (const id of createdUsers) await admin.auth.admin.deleteUser(id); }, 60_000);

describe("a display name belongs to one account (database)", () => {
  const tag = randomUUID().slice(0, 8);
  const name = `José Pérez ${tag}`;
  let holder = "";

  it("refuses the same name written another way, unseen characters included", async () => {
    holder = await user();
    await repo.createGamingMember(holder, name);
    for (const other of [`jose perez ${tag}`, `  JOSÉ   PÉREZ ${tag} `, `Jose\u00ad Perez\u200e ${tag}`, `Jos\u00e9\u3164 P\u00e9rez ${tag}\u{e0041}`]) {
      await expect(repo.createGamingMember(await user(), other.trim()), JSON.stringify(other)).rejects.toBeInstanceOf(GamingDisplayNameTakenError);
      expect(await free(other), JSON.stringify(other)).toBe(false);
    }
    expect(await free(uniqueName("Nadie"))).toBe(true);
  });

  it("keeps ñ apart from n", async () => {
    await repo.createGamingMember(await user(), `Ñoño ${tag}`);
    expect((await repo.createGamingMember(await user(), `Nono ${tag}`)).displayName).toBe(`Nono ${tag}`);
  });

  it("refuses a name with nothing in it to see, and one that turns the text around", async () => {
    await expect(repo.createGamingMember(await user(), "\u200e\u00ad\u3164")).rejects.toBeInstanceOf(EmptyGamingDisplayNameError);
    await expect(repo.createGamingMember(await user(), `\u202E${tag}anul`)).rejects.toBeInstanceOf(EmptyGamingDisplayNameError); // the app takes it out first
    const renamed = await saveProfile(holder, `\u2067${name}`);
    expect(renamed.error).toMatchObject({ code: "23514", message: "DISPLAY_NAME_INVALID" });
  });

  it("lets one of two accounts that ask at once have the name", async () => {
    const [a, b] = [await user(), await user()];
    const wanted = uniqueName("Carrera");
    const results = await Promise.allSettled([repo.createGamingMember(a, wanted), repo.createGamingMember(b, wanted.toUpperCase())]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(GamingDisplayNameTakenError);
  });

  it("refuses a rename to a taken name and lets the holder change its capitals", async () => {
    const other = await user();
    await repo.createGamingMember(other, uniqueName("Otra"));
    const taken = await saveProfile(other, `jose perez ${tag}`);
    expect(isDisplayNameTaken(taken.error)).toBe(true);
    expect((await saveProfile(holder, `JOSE PEREZ ${tag}`)).error).toBeNull();
    expect((await repo.resolveGamingMemberByAuthUserId(holder))?.displayName).toBe(`JOSE PEREZ ${tag}`);
  });

  it("answers the same member when the same account asks again", async () => {
    const first = await repo.resolveGamingMemberByAuthUserId(holder);
    expect((await repo.createGamingMember(holder, "Otro nombre")).gamingMemberId).toBe(first!.gamingMemberId);
  });
});
