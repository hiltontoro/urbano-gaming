import { describe, expect, it, vi } from "vitest";

import type { MatchView } from "../lib/papelitos/projection";
import { PapelitosError } from "../lib/papelitos/types";
import { InMemoryPartyRepository } from "../lib/party/db/inMemoryPartyRepository";
import { MatchVersionConflictError } from "../lib/party/db/partyRepository";
import { PartyRoomError } from "../lib/party/partyRoom";
import { MAX_MATCH_SAVE_ATTEMPTS } from "../lib/party/service/matchRetry";
import { PapelitosService } from "../lib/party/service/papelitosService";
import { PartyService, PartyServiceError, type PartyEntry } from "../lib/party/service/partyService";
import { InMemoryRoomStore } from "../lib/rooms/db/inMemoryRoomRepository";

const T0 = 1_800_000_000_000;

function setup() {
  const clock = { now: T0 };
  const repo = new InMemoryPartyRepository(new InMemoryRoomStore(), () => clock.now);
  const pause = async () => {};
  let codes = 0;
  const party = new PartyService({ repo, pause, newRoomCode: () => `PAPE${(codes += 1) + 10}` });
  const game = new PapelitosService({ party, repo, pause, now: () => clock.now });
  return { clock, repo, party, game };
}

async function expectRoomError(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e) => e instanceof PartyRoomError && e.code === code);
}
async function expectGameError(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e) => e instanceof PapelitosError && e.code === code);
}

/** A room with its host and `others` guests, and a match open that everyone joined. */
async function table(others = 3, options: { hostPlays?: boolean; slips?: number } = {}) {
  const ctx = setup();
  const host = await ctx.party.createRoom({ displayName: "Hosta" });
  const guests: PartyEntry[] = [];
  for (let i = 1; i <= others; i += 1) {
    guests.push(await ctx.party.joinRoom({ roomCode: host.view.code, displayName: `Jugador ${i}` }));
  }
  const created = await ctx.game.create(host.token, {
    hostPlays: options.hostPlays,
    config: { slipsPerPlayer: options.slips ?? 2 },
  });
  for (const g of guests) await ctx.game.join(g.token, created.matchId);
  const players = (options.hostPlays ?? true) ? [host, ...guests] : guests;
  return { ...ctx, host, guests, players, matchId: created.matchId };
}

async function writeEveryone(t: Awaited<ReturnType<typeof table>>) {
  for (const [i, p] of t.players.entries()) {
    await t.game.submitSlips(p.token, t.matchId, [`Secreto ${i}a`, `Secreto ${i}b`]);
  }
}

async function started(others = 3, options: { hostPlays?: boolean } = {}) {
  const t = await table(others, options);
  await writeEveryone(t);
  await t.game.randomTeams(t.host.token, t.matchId, 2);
  await t.game.start(t.host.token, t.matchId);
  const byMember = new Map([t.host, ...t.guests].map((p) => [p.memberId, p]));
  const view = (await t.game.read(t.host.token))!;
  const active = byMember.get(view.turn!.playerId)!;
  const someoneElse = [...byMember.values()].find((p) => p !== active && p !== t.host)!;
  return { ...t, byMember, active, someoneElse };
}

describe("PapelitosService: opening and setting up a match", () => {
  it("is opened by the host only, one at a time, and shows nothing before that", async () => {
    const { party, game } = setup();
    const host = await party.createRoom({ displayName: "Hosta" });
    const ana = await party.joinRoom({ roomCode: host.view.code, displayName: "Ana" });
    expect(await game.read(ana.token)).toBeNull();
    await expectRoomError(game.create(ana.token, {}), "NOT_HOST");
    await expectGameError(game.create(host.token, { hostPlays: "no" }), "INVALID_CONFIG");
    await expectGameError(game.create(host.token, { config: "fast" }), "INVALID_CONFIG");
    await expectGameError(game.create(host.token, { config: { turnSeconds: 5 } }), "INVALID_CONFIG");
    const match = await game.create(host.token, {});
    expect(match.status).toBe("SETUP");
    expect(match.players.map((p) => p.displayName)).toEqual(["Hosta"]);
    expect((await party.getRoom(ana.token)).match).toEqual({ game: "PAPELITOS", status: "SETUP" });
    await expectRoomError(game.create(host.token, {}), "MATCH_ACTIVE");
  });

  it("takes each person's name from the room, never from the request, and joining twice changes nothing", async () => {
    const t = await table(2);
    const again = await t.game.join(t.guests[0].token, t.matchId);
    expect(again.players.map((p) => p.displayName)).toEqual(["Hosta", "Jugador 1", "Jugador 2"]);
    expect((await t.repo.getLatestMatch((await t.repo.getRoomByCode(t.host.view.code))!.id))!.version).toBe(3);
  });

  it("lets a player leave, and only the host take someone else out", async () => {
    const t = await table(3);
    await expectGameError(t.game.removePlayer(t.guests[0].token, t.matchId, t.guests[1].memberId), "NOT_HOST");
    const left = await t.game.removePlayer(t.guests[0].token, t.matchId);
    expect(left.players.map((p) => p.memberId)).not.toContain(t.guests[0].memberId);
    expect(left.viewer.isPlayer).toBe(false);
    const out = await t.game.removePlayer(t.host.token, t.matchId, t.guests[1].memberId);
    expect(out.players).toHaveLength(2);
  });

  it("lets the host referee, change the settings and form teams by hand; nobody else can", async () => {
    const t = await table(4, { hostPlays: false });
    const guest = t.guests[0];
    await expectGameError(t.game.configure(guest.token, t.matchId, { turnSeconds: 90 }), "NOT_HOST");
    await expectGameError(t.game.randomTeams(guest.token, t.matchId, 2), "NOT_HOST");
    await expectGameError(t.game.start(guest.token, t.matchId), "NOT_HOST");
    await expectGameError(t.game.cancel(guest.token, t.matchId), "NOT_HOST");
    const configured = await t.game.configure(t.host.token, t.matchId, { turnSeconds: 90, topic: "Cine" });
    expect(configured.config).toEqual({ capacity: 20, slipsPerPlayer: 2, turnSeconds: 90 });
    expect(configured.topic).toBe("Cine");
    expect(configured.viewer).toMatchObject({ isHost: true, isPlayer: false, isReferee: true });
    const ids = t.guests.map((g) => g.memberId);
    await expectGameError(t.game.manualTeams(t.host.token, t.matchId, null), "INVALID_TEAMS");
    const teams = await t.game.manualTeams(t.host.token, t.matchId, [
      { name: "Rojos", memberIds: ids.slice(0, 2) },
      { memberIds: ids.slice(2) },
    ]);
    expect(teams.teams.map((x) => x.name)).toEqual(["Rojos", null]);
  });

  it("shows each person only their own slips and the host only who has finished (VI-2)", async () => {
    const t = await table(3);
    const mine = await t.game.submitSlips(t.guests[0].token, t.matchId, ["Mi secreto", "Otro secreto"]);
    expect(mine.mySlips).toEqual(["Mi secreto", "Otro secreto"]);
    for (const other of [t.host, t.guests[1]]) {
      const seen = (await t.game.read(other.token))!;
      expect(JSON.stringify(seen)).not.toContain("secreto");
      expect(seen.players.find((p) => p.memberId === t.guests[0].memberId)!.slipsReady).toBe(true);
    }
  });

  it("refuses to act for someone outside the room, or on another match", async () => {
    const t = await table(3);
    const elsewhere = await t.party.createRoom({ displayName: "Extraña" });
    // The token decides the room: a stranger with this match id finds nothing.
    await expectRoomError(t.game.join(elsewhere.token, t.matchId), "MATCH_NOT_FOUND");
    for (const wrong of [undefined, null, "", "00000000-0000-0000-0000-000000000000", 7]) {
      await expectRoomError(t.game.start(t.host.token, wrong), "MATCH_NOT_FOUND");
    }
    await expect(t.game.read("no-token")).rejects.toBeInstanceOf(PartyServiceError);
  });
});

describe("PapelitosService: playing", () => {
  it("gives the slip to the active player only, and lets only them act on it", async () => {
    const t = await started();
    const turnSeq = 1;
    await expectGameError(t.game.startTurn(t.someoneElse.token, t.matchId, turnSeq), "NOT_YOUR_TURN");
    const mine = await t.game.startTurn(t.active.token, t.matchId, turnSeq);
    expect(mine.turn!.currentSlip!.text).toContain("Secreto");
    expect(mine.turn!.endsAt).toBe(T0 + 60_000);
    const theirs = (await t.game.read(t.someoneElse.token))!;
    expect(theirs.turn!.currentSlip).toBeNull();
    expect(JSON.stringify(theirs)).not.toContain("Secreto");
    await expectGameError(
      t.game.guessed(t.someoneElse.token, t.matchId, mine.turn!.currentSlip!.id),
      "NOT_YOUR_TURN"
    );
  });

  it("counts a repeated tap once, undoes it, and keeps the score through the end of the turn", async () => {
    const t = await started();
    let view = await t.game.startTurn(t.active.token, t.matchId, 1);
    const first = view.turn!.currentSlip!.id;
    view = await t.game.guessed(t.active.token, t.matchId, first);
    const again = await t.game.guessed(t.active.token, t.matchId, first);
    expect(again.scores.reduce((s, x) => s + x.total, 0)).toBe(1);
    view = await t.game.undo(t.active.token, t.matchId);
    expect(view.turn!.currentSlip!.id).toBe(first);
    expect(view.scores.reduce((s, x) => s + x.total, 0)).toBe(0);
    view = await t.game.foul(t.active.token, t.matchId, first);
    expect(view.turn!.currentSlip!.id).not.toBe(first);
    view = await t.game.guessed(t.active.token, t.matchId, view.turn!.currentSlip!.id);
    t.clock.now = T0 + 61_000;
    expect((await t.game.read(t.host.token))!.turn!.phase).toBe("REVIEW");
    const next = await t.game.done(t.active.token, t.matchId, 1);
    expect(next.turn).toMatchObject({ seq: 2, phase: "READY" });
    expect(next.scores.reduce((s, x) => s + x.total, 0)).toBe(1);
    // A delayed repeat of "done" does not close the next turn.
    expect((await t.game.done(t.active.token, t.matchId, 1)).turn!.seq).toBe(2);
  });

  it("does not turn an empty request into a point or into the current turn", async () => {
    const t = await started();
    await t.game.startTurn(t.active.token, t.matchId, 1);
    for (const bad of [undefined, null, ""]) {
      await expectGameError(t.game.guessed(t.active.token, t.matchId, bad), "STALE_SLIP");
      await expectGameError(t.game.done(t.host.token, t.matchId, bad), "STALE_TURN");
      await expectGameError(t.game.skip(t.host.token, t.matchId, bad), "STALE_TURN");
    }
  });

  it("judges a press by when it arrived, even if saving it had to be retried", async () => {
    const t = await started();
    let view = await t.game.startTurn(t.active.token, t.matchId, 1);
    const slip = view.turn!.currentSlip!.id;
    t.clock.now = view.turn!.endsAt! + 1500; // inside the two seconds of grace
    const save = vi.spyOn(t.repo, "saveMatch").mockImplementationOnce(async () => {
      t.clock.now += 60_000; // the retry happens much later
      throw new MatchVersionConflictError();
    });
    view = await t.game.guessed(t.active.token, t.matchId, slip);
    expect(view.scores.reduce((s, x) => s + x.total, 0)).toBe(1);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("saves nothing for a read and nothing for a command that changes nothing", async () => {
    const t = await started();
    await t.game.startTurn(t.active.token, t.matchId, 1);
    const save = vi.spyOn(t.repo, "saveMatch");
    await t.game.read(t.active.token);
    await t.game.startTurn(t.active.token, t.matchId, 1); // a repeated Start
    expect(save).not.toHaveBeenCalled();
  });

  it("gives up with a clear conflict if it never wins the save", async () => {
    const t = await table(3);
    const save = vi.spyOn(t.repo, "saveMatch").mockRejectedValue(new MatchVersionConflictError());
    await expect(t.game.configure(t.host.token, t.matchId, { turnSeconds: 90 })).rejects.toBeInstanceOf(
      MatchVersionConflictError
    );
    expect(save).toHaveBeenCalledTimes(MAX_MATCH_SAVE_ATTEMPTS);
  });

  it("never lets a late tap from the last game act on the next one", async () => {
    const t = await started();
    await t.game.cancel(t.host.token, t.matchId);
    const next = await t.game.create(t.host.token, {});
    expect(next.matchId).not.toBe(t.matchId);
    await expectRoomError(t.game.join(t.guests[0].token, t.matchId), "MATCH_NOT_FOUND");
    await expectRoomError(t.game.cancel(t.host.token, t.matchId), "MATCH_NOT_FOUND");
    expect((await t.game.read(t.host.token))!.status).toBe("SETUP");
  });

  it("follows the host role: the new host runs the match, the old one cannot", async () => {
    const t = await started();
    await t.party.transferHost(t.host.token, t.guests[0].memberId);
    await expectGameError(t.game.cancel(t.host.token, t.matchId), "NOT_HOST");
    expect((await t.game.cancel(t.guests[0].token, t.matchId)).status).toBe("CANCELLED");
  });
});

describe("PapelitosService: a full table of 20 acting at once", () => {
  it("gets everyone in and everyone's slips saved, then plays to the end with nothing secret kept", async () => {
    const ctx = setup();
    const host = await ctx.party.createRoom({ displayName: "Hosta" });
    const guests: PartyEntry[] = [];
    for (let i = 1; i <= 19; i += 1) {
      guests.push(await ctx.party.joinRoom({ roomCode: host.view.code, displayName: `Jugador ${i}` }));
    }
    const { matchId } = await ctx.game.create(host.token, { config: { slipsPerPlayer: 1 } });
    const everyone = [host, ...guests];
    await Promise.all(guests.map((g) => ctx.game.join(g.token, matchId)));
    await Promise.all(everyone.map((p, i) => ctx.game.submitSlips(p.token, matchId, [`Secreto ${i}`])));
    let view: MatchView = (await ctx.game.read(host.token))!;
    expect(view.players).toHaveLength(20);
    expect(view.players.every((p) => p.slipsReady)).toBe(true);

    await ctx.game.randomTeams(host.token, matchId, 4);
    view = await ctx.game.start(host.token, matchId);
    const byMember = new Map(everyone.map((p) => [p.memberId, p]));
    let guard = 0;
    while (view.status === "PLAYING") {
      if ((guard += 1) > 100) throw new Error("did not finish");
      const turn = view.turn!;
      const active = byMember.get(turn.playerId)!;
      view = await ctx.game.startTurn(active.token, matchId, turn.seq);
      while (view.turn!.phase === "RUNNING") {
        view = await ctx.game.guessed(active.token, matchId, view.turn!.currentSlip!.id);
      }
      view = await ctx.game.done(active.token, matchId, turn.seq);
    }
    expect(view.status).toBe("FINISHED");
    expect(view.scores.reduce((s, x) => s + x.total, 0)).toBe(60);
    expect(view.result!.winners.length).toBeGreaterThan(0);
    const room = (await ctx.repo.getRoomByCode(host.view.code))!;
    expect(JSON.stringify(await ctx.repo.getLatestMatch(room.id))).not.toContain("Secreto");
  });
});

describe("found by the pre-publication review", () => {
  it("times a press when it arrives, not after looking up who pressed (RT-8)", async () => {
    const t = await started();
    let view = await t.game.startTurn(t.active.token, t.matchId, 1);
    const slip = view.turn!.currentSlip!.id;
    t.clock.now = view.turn!.endsAt! + 1800; // inside the two seconds
    const real = t.party.authenticate.bind(t.party);
    vi.spyOn(t.party, "authenticate").mockImplementationOnce(async (token) => {
      const who = await real(token);
      t.clock.now += 400; // a slow lookup carries the clock past the two seconds
      return who;
    });
    view = await t.game.guessed(t.active.token, t.matchId, slip);
    expect(view.scores.reduce((sum, x) => sum + x.total, 0)).toBe(1);
  });
});
