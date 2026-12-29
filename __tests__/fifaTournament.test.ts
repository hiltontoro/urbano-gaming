import { describe, expect, it } from "vitest";
import { bracketOrder, buildBracket } from "../lib/gaming/fifa/bracket";
import {
  createFifaTournament,
  drawFifaTournament,
  leaveFifaTournament,
  listFifaTournaments,
  readFifaPhoto,
  saveFifaGamertag,
  submitFifaReport,
  recordFifaResult,
  registerForFifaTournament,
  viewFifaTournament,
} from "../lib/gaming/fifa/commands";
import { InMemoryFifaPhotoStore, InMemoryFifaRepository } from "../lib/gaming/fifa/inMemoryRepository";

const HOST = "host-auth";
const member = (n: number) => ({ gamingMemberId: `m${n}`, displayName: `Player ${n}` });
const asHost = { authUserId: HOST, gamingMemberId: null };
const identity = (max: number) => max - 1; // keeps the sign-up order

async function signUp(repo: InMemoryFifaRepository, code: string, n: number) {
  await saveFifaGamertag(repo, `m${n}`, { platform: n % 2 ? "PS5" : "XBOX", gamertag: `Tag${n}` });
  await registerForFifaTournament(repo, code, member(n));
}

async function tournament(players: number, limit = 64) {
  const repo = new InMemoryFifaRepository();
  const { code } = await createFifaTournament(repo, HOST, { name: "Copa", playerLimit: limit });
  for (let n = 1; n <= players; n++) await signUp(repo, code, n);
  return { repo, code };
}

describe("fifa bracket", () => {
  it("keeps the top positions apart", () => {
    expect(bracketOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
  });

  it("has one winner for every field size, with byes only in the first round", () => {
    for (let players = 2; players <= 64; players++) {
      const results: any[] = [];
      let rounds = buildBracket(players, results);
      expect(rounds[0].every((m) => m.a !== null || m.b !== null)).toBe(true);
      let played = 0;
      for (let r = 0; r < rounds.length; r++) {
        for (const m of rounds[r]) {
          if (m.bye) continue;
          results.push({ round: m.round, match: m.match, goalsA: 1, goalsB: 0, penaltiesA: null, penaltiesB: null });
          played++;
        }
        rounds = buildBracket(players, results);
      }
      expect(played).toBe(players - 1);
      expect(rounds[rounds.length - 1][0].winner).not.toBeNull();
    }
  });
});

describe("fifa tournament", () => {
  it("plays 5 players from sign-up to a champion", async () => {
    const { repo, code } = await tournament(5);
    await drawFifaTournament(repo, code, HOST, { pick: identity });

    for (;;) {
      const view = await viewFifaTournament(repo, code, asHost);
      if (view.status === "FINISHED") break;
      const next = view.rounds!.flat().find((m) => m.canRecord && !m.score)!;
      await recordFifaResult(repo, code, HOST, { round: next.round, match: next.match, goalsA: 2, goalsB: 0 });
    }
    const view = await viewFifaTournament(repo, code, asHost);
    expect(view.winnerName).toBe("Player 1");
    expect(view.rounds!.map((r) => r.length)).toEqual([4, 2, 1]);
  });

  it("needs deciding penalties on a level score", async () => {
    const { repo, code } = await tournament(2);
    await drawFifaTournament(repo, code, HOST, { pick: identity });
    const level = { round: 1, match: 1, goalsA: 1, goalsB: 1 };
    await expect(recordFifaResult(repo, code, HOST, level)).rejects.toThrow("whole numbers");
    await expect(recordFifaResult(repo, code, HOST, { ...level, penaltiesA: 3, penaltiesB: 3 })).rejects.toThrow("Penalties cannot end level.");
    await recordFifaResult(repo, code, HOST, { ...level, penaltiesA: 3, penaltiesB: 4 });
    expect((await viewFifaTournament(repo, code, asHost)).winnerName).toBe("Player 2");
  });

  it("lets the organizer correct a score until the next match is played", async () => {
    const { repo, code } = await tournament(4);
    await drawFifaTournament(repo, code, HOST, { pick: identity });
    const semi = { round: 1, match: 1, goalsA: 1, goalsB: 0 };
    await recordFifaResult(repo, code, HOST, semi);
    await recordFifaResult(repo, code, HOST, { ...semi, goalsA: 0, goalsB: 2 });
    await expect(recordFifaResult(repo, code, HOST, { round: 2, match: 1, goalsA: 1, goalsB: 0 })).rejects.toThrow("cannot take a result");
    await recordFifaResult(repo, code, HOST, { round: 1, match: 2, goalsA: 1, goalsB: 0 });
    await recordFifaResult(repo, code, HOST, { round: 2, match: 1, goalsA: 1, goalsB: 0 });
    await expect(recordFifaResult(repo, code, HOST, semi)).rejects.toThrow("cannot take a result");
  });

  it("keeps the organizer's actions to the organizer, and the names to those taking part", async () => {
    const { repo, code } = await tournament(3);
    await expect(drawFifaTournament(repo, code, "someone-else")).rejects.toThrow("Only the organizer");
    const stranger = await viewFifaTournament(repo, code, { authUserId: "x", gamingMemberId: "m99" });
    expect(stranger.players).toBeNull();
    expect(stranger.registeredCount).toBe(3);
    await drawFifaTournament(repo, code, HOST);
    const player = await viewFifaTournament(repo, code, { authUserId: "x", gamingMemberId: "m2" });
    expect(player.rounds!.flat().some((m) => m.mine)).toBe(true);
    expect(player.rounds!.flat().some((m) => m.canRecord)).toBe(false);
  });

  it("closes registration at the draw and holds the limit", async () => {
    const { repo, code } = await tournament(2, 2);
    await expect(signUp(repo, code, 3)).rejects.toThrow("full");
    await registerForFifaTournament(repo, code, member(1)); // already in
    await drawFifaTournament(repo, code, HOST);
    await drawFifaTournament(repo, code, HOST); // no change
    await expect(leaveFifaTournament(repo, code, "m1")).rejects.toThrow("closed");
  });

  it("lists what is open, what this account joined and what it organizes", async () => {
    const { repo, code } = await tournament(1);
    const brief = [{ code, name: "Copa", playerLimit: 64, registeredCount: 1, hostAuthUserId: HOST, drawn: false }];
    expect(await listFifaTournaments(repo, { authUserId: "x", gamingMemberId: "m1" })).toEqual({ organized: [], joined: brief, open: [] });
    expect(await listFifaTournaments(repo, { authUserId: HOST, gamingMemberId: null })).toEqual({ organized: brief, joined: [], open: brief });
  });

  it("refuses a result decided on an old picture", async () => {
    const { repo, code } = await tournament(2);
    await drawFifaTournament(repo, code, HOST);
    const record = (await repo.getByCode(code))!;
    const result = { round: 1, match: 1, goalsA: 1, goalsB: 0, penaltiesA: null, penaltiesB: null };
    expect(await repo.saveResult({ tournamentId: record.tournamentId, version: record.version - 1, result })).toBe(false);
  });
});

describe("fifa result photos", () => {
  const jpeg = new Uint8Array([1, 2, 3]);
  const score = { round: 1, match: 1, goalsA: 2, goalsB: 1 };
  async function final() {
    const { repo, code } = await tournament(2);
    await drawFifaTournament(repo, code, HOST, { pick: identity });
    return { repo, code, photos: new InMemoryFifaPhotoStore() };
  }
  const as = (n: number) => ({ authUserId: `auth-${n}`, gamingMemberId: `m${n}` });

  it("confirms by itself when both players send the same score", async () => {
    const { repo, code, photos } = await final();
    expect(await submitFifaReport(repo, photos, code, "m1", score, jpeg)).toEqual({ confirmed: false });
    expect((await viewFifaTournament(repo, code, asHost)).status).toBe("PLAYING");
    expect(await submitFifaReport(repo, photos, code, "m2", score, jpeg)).toEqual({ confirmed: true });
    expect((await viewFifaTournament(repo, code, asHost)).winnerName).toBe("Player 1");
    await expect(submitFifaReport(repo, photos, code, "m2", score, jpeg)).rejects.toThrow("cannot take a result");
    expect(photos.files.size).toBe(2);
  });

  it("leaves a disagreement to the organizer, and keeps one photo per player", async () => {
    const { repo, code, photos } = await final();
    await submitFifaReport(repo, photos, code, "m1", score, jpeg);
    await submitFifaReport(repo, photos, code, "m2", { ...score, goalsA: 0 }, jpeg);
    await submitFifaReport(repo, photos, code, "m2", { ...score, goalsA: 1, goalsB: 4 }, jpeg);
    expect(photos.files.size).toBe(2);
    const view = await viewFifaTournament(repo, code, asHost);
    expect(view.rounds![0][0]).toMatchObject({ disputed: true, score: null, canRecord: true });
    expect(view.rounds![0][0].reports.map((r) => r.side)).toEqual(["A", "B"]);
    await recordFifaResult(repo, code, HOST, score);
    expect((await viewFifaTournament(repo, code, asHost)).winnerName).toBe("Player 1");
  });

  it("keeps the reports and photos to the organizer and the two players", async () => {
    const { repo, code } = await tournament(4);
    await drawFifaTournament(repo, code, HOST, { pick: identity });
    const photos = new InMemoryFifaPhotoStore();
    const round1 = (await viewFifaTournament(repo, code, asHost)).rounds![0][0];
    const player = Number(round1.a!.split(" ")[1]);
    await submitFifaReport(repo, photos, code, `m${player}`, score, jpeg);

    const others = [1, 2, 3, 4].filter((n) => `Player ${n}` !== round1.a && `Player ${n}` !== round1.b);
    await expect(submitFifaReport(repo, photos, code, `m${others[0]}`, score, jpeg)).rejects.toThrow("Only the players");
    await expect(readFifaPhoto(repo, photos, code, as(others[0]), { round: 1, match: 1, side: "A" })).rejects.toThrow("Only the players");
    expect((await viewFifaTournament(repo, code, as(others[0]))).rounds![0][0].reports).toEqual([]);
    expect(await readFifaPhoto(repo, photos, code, asHost, { round: 1, match: 1, side: "A" })).toEqual(jpeg);
    await expect(readFifaPhoto(repo, photos, code, asHost, { round: 1, match: 1, side: "B" })).rejects.toThrow("no photo");
    expect(photos.files.size).toBe(1);
  });
});

describe("fifa gamertags", () => {
  it("is needed to sign up, and follows the rules of each console", async () => {
    const repo = new InMemoryFifaRepository();
    const { code } = await createFifaTournament(repo, HOST, { name: "Copa", playerLimit: 2 });
    await expect(registerForFifaTournament(repo, code, member(1))).rejects.toThrow("Save your gamertag");
    for (const bad of [{ platform: "PS4", gamertag: "abc" }, { platform: "PS5", gamertag: "1abc" }, { platform: "PS5", gamertag: "a b" }, { platform: "XBOX", gamertag: "<b>" }]) {
      await expect(saveFifaGamertag(repo, "m1", bad)).rejects.toThrow();
    }
    expect(await saveFifaGamertag(repo, "m1", { platform: "XBOX", gamertag: "  El  Niño#1234 " })).toEqual({ platform: "XBOX", gamertag: "El Niño#1234" });
    await registerForFifaTournament(repo, code, member(1));
  });

  it("shows gamertags only to the two players of a match and the organizer", async () => {
    const { repo, code } = await tournament(4);
    await drawFifaTournament(repo, code, HOST, { pick: identity });
    const host = await viewFifaTournament(repo, code, { authUserId: HOST, gamingMemberId: null });
    expect(host.rounds![0][0].consoles!.every(Boolean)).toBe(true);
    const player = await viewFifaTournament(repo, code, { authUserId: "auth-1", gamingMemberId: "m1" });
    expect(player.hasGamertag).toBe(true);
    expect(player.rounds![0].map((m) => m.mine === (m.consoles !== null))).toEqual([true, true]);
  });
});
