// Real-database contract for FIFA tournaments (20261231140000). Mutates the database it is given: run only against a disposable one.
import { randomUUID } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { loadEnv } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { SupabaseGamingRepository } from "../lib/gaming/db/supabaseGamingRepository";
import { decideFifaRequest, leaveFifaTournament, saveFifaGamertag, createFifaTournament, setFifaDeadline, drawFifaTournament, recordFifaResult, readFifaPhoto, registerForFifaTournament, submitFifaReport, viewFifaTournament } from "../lib/gaming/fifa/commands";
import { SupabaseFifaPhotoStore, SupabaseFifaRepository } from "../lib/gaming/fifa/supabaseRepository";
import { requireLocalSupabase } from "./helpers/requireLocalSupabase";

const env = loadEnv("development", process.cwd(), "");
const supabaseUrl = env.SUPABASE_URL;
requireLocalSupabase(supabaseUrl);
const url = supabaseUrl;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = env.SUPABASE_ANON_KEY;
if (!key || !anonKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY and SUPABASE_ANON_KEY are required.");
const db = createClient(url, key, { auth: { persistSession: false } });
const repo = new SupabaseFifaRepository(url, key);
const members = new SupabaseGamingRepository(url, key);
const host = randomUUID();
const users: string[] = [];

async function newMember(n: number) {
  const { data, error } = await db.auth.admin.createUser({ email: `fifa-${randomUUID()}@example.com`, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("could not create a test auth user");
  users.push(data.user.id);
  const displayName = `Fifa ${n} ${randomUUID().slice(0, 6)}`;
  const record = await members.createGamingMember(data.user.id, displayName);
  await saveFifaGamertag(repo, record.gamingMemberId, { platform: "PS5", gamertag: `Tag${n}` });
  return { gamingMemberId: record.gamingMemberId, displayName };
}

afterAll(async () => {
  await db.from("fifa_tournaments").delete().eq("host_auth_user_id", host);
  for (const id of users) await db.auth.admin.deleteUser(id);
});

describe("fifa tournament on the real database", () => {
  it("signs up to the limit, draws, plays with penalties and names the champion", async () => {
    const { code } = await createFifaTournament(repo, host, { name: "Contract", playerLimit: 3, entryMode: "DIRECT" });
    const members = [await newMember(1), await newMember(2), await newMember(3)];
    for (const member of members) await registerForFifaTournament(repo, code, member);
    await expect(registerForFifaTournament(repo, code, await newMember(4))).rejects.toThrow("full");
    expect((await repo.listByMember(members[0].gamingMemberId)).map((t) => t.code)).toContain(code);
    expect((await repo.listOpen()).map((t) => t.code)).toContain(code);
    await drawFifaTournament(repo, code, host);
    await expect(registerForFifaTournament(repo, code, await newMember(5))).rejects.toThrow("closed");

    const viewer = { authUserId: host, gamingMemberId: null };
    for (;;) {
      const view = await viewFifaTournament(repo, code, viewer);
      if (view.status === "FINISHED") {
        expect(members.map((m) => m.displayName)).toContain(view.winnerName);
        break;
      }
      const next = view.rounds!.flat().find((m) => m.canRecord && !m.score)!;
      await recordFifaResult(repo, code, host, { round: next.round, match: next.match, goalsA: 1, goalsB: 1, penaltiesA: 5, penaltiesB: 4 });
    }
  });

  it("refuses an old version, and a level score without penalties", async () => {
    const { code, tournamentId } = await createFifaTournament(repo, host, { name: "Contract 2", playerLimit: 2, entryMode: "DIRECT" });
    for (const member of [await newMember(6), await newMember(7)]) await registerForFifaTournament(repo, code, member);
    await drawFifaTournament(repo, code, host);
    const { version } = (await repo.getByCode(code))!;
    const result = { round: 1, match: 1, goalsA: 1, goalsB: 0, penaltiesA: null, penaltiesB: null };
    expect(await repo.saveResult({ tournamentId, version: version - 1, result })).toBe(false);
    await expect(repo.saveResult({ tournamentId, version, result: { ...result, goalsB: 1 } })).rejects.toThrow("save_fifa_result failed");
  });

  it("stores the photos privately and confirms two equal reports", async () => {
    const photos = new SupabaseFifaPhotoStore(url, key);
    const { code } = await createFifaTournament(repo, host, { name: "Contract 3", playerLimit: 2, entryMode: "DIRECT" });
    const people = [await newMember(8), await newMember(9)];
    for (const member of people) await registerForFifaTournament(repo, code, member);
    await drawFifaTournament(repo, code, host);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const score = { round: 1, match: 1, goalsA: 2, goalsB: 1 };
    expect((await submitFifaReport(repo, photos, code, people[0].gamingMemberId, score, jpeg)).confirmed).toBe(false);
    expect((await submitFifaReport(repo, photos, code, people[1].gamingMemberId, score, jpeg)).confirmed).toBe(true);
    const viewer = { authUserId: host, gamingMemberId: null };
    expect((await viewFifaTournament(repo, code, viewer)).status).toBe("FINISHED");
    expect(await readFifaPhoto(repo, photos, code, viewer, { round: 1, match: 1, side: "A" })).toEqual(jpeg);

    const { tournamentId } = (await repo.getByCode(code))!;
    const [report] = await repo.listReports(tournamentId);
    const anon = createClient(url, anonKey, { auth: { persistSession: false } });
    expect((await anon.from("fifa_report_photos").select("*")).error).not.toBeNull();
    expect((await anon.rpc("read_fifa_photo", { p_path: report.photoPath })).error).not.toBeNull();
    expect((await anon.from("fifa_tournament_reports").select("*")).error).not.toBeNull();
    for (const r of await repo.listReports(tournamentId)) await photos.remove(r.photoPath);
  });

  it("waits for the organizer when the tournament asks for approval", async () => {
    const { code, tournamentId } = await createFifaTournament(repo, host, { name: "Contract 4", playerLimit: 2 });
    const people = [await newMember(10), await newMember(11), await newMember(12)];
    for (const member of people) expect(await registerForFifaTournament(repo, code, member)).toBe("PENDING");
    expect(await repo.listEntries(tournamentId)).toEqual([]);
    expect((await repo.listRequestsByMember(people[0].gamingMemberId)).map((r) => r.status)).toEqual(["PENDING"]);
    const [first, second, third] = await repo.listRequests(tournamentId);
    await decideFifaRequest(repo, code, host, { requestId: third.requestId, accept: false });
    expect(await registerForFifaTournament(repo, code, people[2])).toBe("REJECTED");
    for (const r of [first, second]) await decideFifaRequest(repo, code, host, { requestId: r.requestId, accept: true });
    await expect(decideFifaRequest(repo, code, host, { requestId: third.requestId, accept: true })).rejects.toThrow("full");
    await leaveFifaTournament(repo, code, people[0].gamingMemberId);
    await decideFifaRequest(repo, code, host, { requestId: third.requestId, accept: true });
    expect((await repo.listEntries(tournamentId)).length).toBe(2);
    const anon = createClient(url, anonKey, { auth: { persistSession: false } });
    expect((await anon.from("fifa_tournament_requests").select("*")).error).not.toBeNull();
    expect((await anon.rpc("decide_fifa_request", { p_tournament_id: tournamentId, p_request_id: third.requestId, p_accept: true })).error).not.toBeNull();
  });

  it("keeps one date per round", async () => {
    const { code, tournamentId } = await createFifaTournament(repo, host, { name: "Contract 5", playerLimit: 2, entryMode: "DIRECT" });
    for (const member of [await newMember(13), await newMember(14)]) await registerForFifaTournament(repo, code, member);
    await drawFifaTournament(repo, code, host);
    for (const dueOn of ["2027-01-08", "2027-01-09"]) await setFifaDeadline(repo, code, host, { round: 1, dueOn });
    expect(await repo.listDeadlines(tournamentId)).toEqual([{ round: 1, dueOn: "2027-01-09" }]);
    await setFifaDeadline(repo, code, host, { round: 1, dueOn: null });
    expect(await repo.listDeadlines(tournamentId)).toEqual([]);
    const anon = createClient(url, anonKey, { auth: { persistSession: false } });
    expect((await anon.from("fifa_round_deadlines").select("*")).error).not.toBeNull();
  });

  it("keeps client roles out", async () => {
    const anon = createClient(url, anonKey, { auth: { persistSession: false } });
    expect((await anon.from("fifa_tournaments").select("*")).error).not.toBeNull();
    expect((await anon.rpc("draw_fifa_tournament", { p_tournament_id: randomUUID(), p_version: 0, p_member_ids: [] })).error).not.toBeNull();
  });
});
