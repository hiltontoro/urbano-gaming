import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { USERNAME_CHANGE_DAYS, usernameChange } from "@/lib/gaming/profile/usernameChange";

const h = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn(), row: vi.fn(), asked: [] as unknown[][] }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: h.getUser },
    rpc: h.rpc,
    from: (table: string) => ({ select: (columns: string) => ({ eq: (column: string, value: string) => ({ maybeSingle: async () => { h.asked.push([table, columns, column, value]); return h.row(); } }) }) }),
  }),
}));
import { GET, PATCH } from "@/app/api/gaming/member/profile/route";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-28T12:00:00Z");
const member = (display_name: string, display_name_key: string | null, changed: number | null) =>
  ({ display_name, display_name_key, display_name_changed_at: changed === null ? null : new Date(changed).toISOString() });

describe("how long a username stays", () => {
  it("can be changed at once when it never was: the first change is free", () => {
    expect(usernameChange(member("juanp", "juanp", null), NOW)).toEqual({ availableAt: null, counts: true });
  });
  it("waits 30 days after a change that counted, and not a day more", () => {
    expect(USERNAME_CHANGE_DAYS).toBe(30);
    const changed = NOW - 10 * DAY;
    expect(usernameChange(member("juanp", "juanp", changed), NOW)).toEqual({ availableAt: new Date(changed + 30 * DAY).toISOString(), counts: true });
    expect(usernameChange(member("juanp", "juanp", NOW - 30 * DAY), NOW).availableAt).toBeNull();
    expect(usernameChange(member("juanp", "juanp", NOW - 31 * DAY), NOW).availableAt).toBeNull();
  });
  it.each([
    ["Juan Pérez", "juan perez"], // written another way than today's rules allow
    ["José", "jose"],
    ["juanp", null], // repeated from before names were unique
    ["admin", "admin"], // well written, but refused by the word lists
    ["urbano_gaming", "urbano_gaming"],
  ])("never holds anybody to «%s» (key %s)", (name, key) => {
    expect(usernameChange(member(name, key, NOW - DAY), NOW)).toEqual({ availableAt: null, counts: false });
  });
});

describe("the database and the page agree", () => {
  const sql = readFileSync("supabase/migrations/20261231213000_member_username_change_limit.sql", "utf8");
  it("counts a change from the same pattern the pages accept", () => {
    const typescript = readFileSync("lib/gaming/nameRules.ts", "utf8").match(/^const USERNAME = \/(.+)\/;$/m)![1];
    expect(sql.match(/old\.display_name ~ '([^']+)'/)![1]).toBe(typescript);
  });
  it("uses the same number of days for the wait and for the reservation", () => {
    expect(sql).toContain(`old.display_name_changed_at > now() - interval '${USERNAME_CHANGE_DAYS} days'`);
    expect(sql).toContain(`values (left_key, old.gaming_member_id, now() + interval '${USERNAME_CHANGE_DAYS} days')`);
  });
  it("has the function the route uses for a refused name: _v3's arguments and answer, passed on in order, and a mark the trigger reads", () => {
    const v3 = readFileSync("supabase/migrations/20261223160000_member_profile_food_order.sql", "utf8");
    const declared = (text: string, name: string) => text.match(new RegExp(`create function public\\.${name}\\(([^)]*)\\)\\s*returns table\\(([^)]*)\\)`))!.slice(1);
    const own = declared(sql, "update_gaming_member_profile_preferences_required");
    expect(own).toEqual(declared(v3, "update_gaming_member_profile_preferences_v3"));
    const passed = sql.match(/from public\.update_gaming_member_profile_preferences_v3\(([^)]*)\)/)![1].split(",").map((p) => p.trim());
    expect(passed).toEqual(own[0].split(",").map((p) => p.trim().split(" ")[0]));
    expect(sql).toContain("set_config('urbano.required_rename', 'on', true)");
    expect(sql).toContain("current_setting('urbano.required_rename', true) is distinct from 'on'");
    expect(readFileSync("app/api/gaming/member/profile/route.ts", "utf8")).toContain("'update_gaming_member_profile_preferences_required'");
  });
});

const body = { displayName: "nuevo.nombre", phone: null, sex: null, birthDate: null, favoriteTeams: [], favoriteFoods: [], otherFood: null,
  orderConfirmed: false, musicGenres: [], gameCategories: [], favoriteGames: null, revision: 0 };
const request = (method: "GET" | "PATCH", schema = "3") => new Request("http://local/api/gaming/member/profile",
  { method, headers: { Authorization: "Bearer synthetic", "X-Profile-Schema": schema }, ...(method === "PATCH" ? { body: JSON.stringify(schema === "3" ? body : withoutRanking) } : {}) });
const { favoriteFoods: _foods, otherFood: _other, orderConfirmed: _order, ...ranked } = body;
const withoutRanking = { ...ranked, favoriteFood: null };
const saved = { data: [{ display_name: "nuevo.nombre", favorite_teams: [], favorite_foods: [], revision: 1 }], error: null };

describe("the profile route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.asked.length = 0;
    process.env.SUPABASE_URL = "https://synthetic.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic";
    h.getUser.mockResolvedValue({ data: { user: { id: "own-synthetic", is_anonymous: false } }, error: null });
    h.rpc.mockResolvedValue(saved);
    h.row.mockReturnValue({ data: member("juanp", "juanp", Date.now() - DAY), error: null });
  });

  it("says from when the own username can be changed again", async () => {
    const profile = (await (await GET(request("GET"))).json()).profile;
    expect(profile.usernameChange.counts).toBe(true);
    expect(Date.parse(profile.usernameChange.availableAt)).toBeGreaterThan(Date.now() + 28 * DAY);
    expect(h.asked).toEqual([["gaming_members", "display_name,display_name_key,display_name_changed_at", "auth_user_id", "own-synthetic"]]);
  });

  it.each([
    ["the columns are not there yet", () => ({ data: null, error: { code: "42703", message: "column does not exist" } })],
    ["the read fails", () => { throw new Error("network"); }],
    ["there is no row", () => ({ data: null, error: null })],
  ])("says nothing about it, and still answers, when %s", async (_label, row) => {
    h.row.mockImplementation(row);
    for (const response of [await GET(request("GET")), await PATCH(request("PATCH"))]) {
      expect(response.status).toBe(200);
      expect((await response.json()).profile).not.toHaveProperty("usernameChange");
    }
  });

  const savedThrough = () => h.rpc.mock.calls.filter(([, args]) => "p_display_name" in args).map(([name]) => name);
  it.each([
    ["admin", "3", "update_gaming_member_profile_preferences_required"], // refused by the word lists: neither held back nor counted
    ["Juan Pérez", "3", "update_gaming_member_profile_preferences_required"],
    ["juanp", "3", "update_gaming_member_profile_preferences_v3"], // an ordinary change, under the 30 days
    ["admin", "2", "update_gaming_member_profile_preferences_v2"], // only _v3 has the other way in
  ])("saves a change away from «%s» (shape %s) through %s", async (stored, schema, rpc) => {
    h.row.mockReturnValue({ data: member(stored, stored, null), error: null });
    expect((await PATCH(request("PATCH", schema))).status).toBe(200);
    expect(savedThrough()).toEqual([rpc]);
  });

  it.each([["a timeout", { code: "57014" }], ["no connection", { code: "", message: "TypeError: fetch failed" }]])(
    "saves nothing when the name being left cannot be read: %s", async (_label, error) => {
      h.row.mockReturnValue({ data: null, error });
      expect((await PATCH(request("PATCH"))).status).toBe(503);
      expect(savedThrough()).toEqual([]);
    });

  it("saves the ordinary way when the columns are not there yet (the migration is not applied)", async () => {
    h.row.mockReturnValue({ data: null, error: { code: "42703", message: "column does not exist" } });
    await PATCH(request("PATCH"));
    expect(savedThrough()).toEqual(["update_gaming_member_profile_preferences_v3"]);
  });

  it("answers a change that came too soon with its own code", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: "23514", message: "DISPLAY_NAME_TOO_SOON" } });
    const response = await PATCH(request("PATCH"));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "A username can be changed once every 30 days.", code: "DISPLAY_NAME_TOO_SOON" });
  });

  it("answers a name somebody left not long ago as taken", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: "23505", message: "DISPLAY_NAME_TAKEN" } });
    const response = await PATCH(request("PATCH"));
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("DISPLAY_NAME_TAKEN");
  });

  it("answers a save with the state after it", async () => {
    let written = false;
    h.rpc.mockImplementation(async () => { written = true; return saved; });
    h.row.mockImplementation(() => ({ data: member("nuevo.nombre", "nuevo.nombre", written ? Date.now() : null), error: null }));
    const profile = (await (await PATCH(request("PATCH"))).json()).profile;
    expect(profile.usernameChange.availableAt).not.toBeNull();
  });
});
