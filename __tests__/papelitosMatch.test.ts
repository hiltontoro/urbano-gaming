import { describe, expect, it } from "vitest";

import {
  addPlayer,
  assignTeamsManual,
  assignTeamsRandom,
  cancelMatch,
  closeReview,
  createMatch,
  forgetSlips,
  isReferee,
  markFoul,
  markGuessed,
  remainingSlipIds,
  removePlayer,
  resolveConfig,
  scoreboard,
  skipPlayer,
  startMatch,
  startTurn,
  submitSlips,
  tick,
  transferMatchHost,
  undoLastGuess,
  updateConfig,
  winningTeamIndexes,
} from "../lib/papelitos/match";
import { PapelitosError } from "../lib/papelitos/types";
import type { Deps, Match } from "../lib/papelitos/types";

const T0 = 1_800_000_000_000;

function makeDeps(rngValues: number[] = [0]): Deps {
  let i = 0;
  let n = 0;
  return {
    rng: () => rngValues[i++ % rngValues.length],
    newId: () => `id-${(n += 1)}`,
  };
}

function expectCode(fn: () => unknown, code: string): void {
  let thrown: unknown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, `expected ${code}`).toBeInstanceOf(PapelitosError);
  expect((thrown as PapelitosError).code).toBe(code);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value as object).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

interface BuildOptions {
  players?: number;
  slips?: number;
  hostPlays?: boolean;
  teams?: string[][];
  rng?: number[];
  turnSeconds?: number;
  start?: boolean;
  capacity?: number;
}

/** Players p1..pN; the host is p1, or a separate "host" referee. */
function build(options: BuildOptions = {}): Match {
  const playerCount = options.players ?? 6;
  const slipsPerPlayer = options.slips ?? 3;
  const hostPlays = options.hostPlays ?? true;
  const deps = makeDeps(options.rng ?? [0]);
  const hostId = hostPlays ? "p1" : "host";
  let m = createMatch({
    id: "match-1",
    roomId: "room-1",
    host: { memberId: hostId, displayName: "Host" },
    hostPlays,
    config: {
      slipsPerPlayer,
      turnSeconds: options.turnSeconds,
      capacity: options.capacity,
    },
    now: T0,
  });
  for (let i = 1; i <= playerCount; i += 1) {
    m = addPlayer(m, { memberId: `p${i}`, displayName: `Player ${i}` });
  }
  const ids = Array.from({ length: playerCount }, (_, i) => `p${i + 1}`);
  const half = Math.ceil(ids.length / 2);
  m = assignTeamsManual(m, hostId, {
    teams: (options.teams ?? [ids.slice(0, half), ids.slice(half)]).map((memberIds) => ({ memberIds })),
  });
  for (let i = 1; i <= playerCount; i += 1) {
    m = submitSlips(
      m,
      `p${i}`,
      Array.from({ length: slipsPerPlayer }, (_, k) => `Slip p${i}-${k + 1}`)
    );
  }
  if (options.start === false) return m;
  return startMatch(m, hostId, T0, deps);
}

function isRunning(m: Match): boolean {
  return m.turn!.phase === "RUNNING";
}

function guess(m: Match, now: number, deps: Deps): Match {
  return markGuessed(m, m.turn!.playerId, m.turn!.currentSlipId!, now, deps);
}

/**
 * Plays whole turns: start, `guessesFor(team)` guesses, let the timer
 * expire if still running, then Done. Optionally freezes every state to
 * prove no transition mutates its input.
 */
function playToEnd(
  start: Match,
  guessesFor: (teamIndex: number) => number,
  deps: Deps,
  freeze = false
): Match {
  let m = start;
  let now = T0 + 1000;
  let guard = 0;
  const keep = (next: Match): Match => (freeze ? deepFreeze(next) : next);
  m = keep(m);
  while (m.status === "PLAYING") {
    guard += 1;
    if (guard > 500) throw new Error("the match did not finish");
    const turn = m.turn!;
    m = keep(startTurn(m, turn.playerId, turn.seq, now, deps));
    const wanted = guessesFor(turn.teamIndex);
    for (let i = 0; i < wanted && m.turn!.phase === "RUNNING"; i += 1) {
      now += 500;
      m = keep(markGuessed(m, turn.playerId, m.turn!.currentSlipId!, now, deps));
    }
    if (m.turn!.phase === "RUNNING") {
      now = m.turn!.endsAt! + 10;
      m = keep(tick(m, now));
    }
    now += 1;
    m = keep(closeReview(m, turn.playerId, turn.seq, now));
    now += 1000;
  }
  return m;
}

describe("configuration (MC-1, section 4)", () => {
  it("applies the documented defaults", () => {
    expect(resolveConfig()).toEqual({ capacity: 20, slipsPerPlayer: 5, topic: null, turnSeconds: 60 });
  });

  it("accepts both ends of every range", () => {
    expect(resolveConfig({ capacity: 4, slipsPerPlayer: 1, turnSeconds: 30 })).toMatchObject({
      capacity: 4,
      slipsPerPlayer: 1,
      turnSeconds: 30,
    });
    expect(resolveConfig({ capacity: 20, slipsPerPlayer: 10, turnSeconds: 120 })).toMatchObject({
      capacity: 20,
      slipsPerPlayer: 10,
      turnSeconds: 120,
    });
  });

  it("rejects values just outside every range and non-integers", () => {
    for (const bad of [
      { capacity: 3 },
      { capacity: 21 },
      { capacity: 4.5 },
      { slipsPerPlayer: 0 },
      { slipsPerPlayer: 11 },
      { turnSeconds: 29 },
      { turnSeconds: 121 },
      { turnSeconds: Number.NaN },
    ]) {
      expectCode(() => resolveConfig(bad), "INVALID_CONFIG");
    }
  });

  it("the host plays by default, or only referees", () => {
    const playing = build({ start: false });
    expect(isReferee(playing)).toBe(false);
    expect(playing.players.map((p) => p.memberId)).toContain("p1");

    const referee = build({ hostPlays: false, start: false });
    expect(isReferee(referee)).toBe(true);
    expect(referee.players.map((p) => p.memberId)).not.toContain("host");
  });

  it("capacity counts players, never a referee host", () => {
    let m = createMatch({
      id: "m",
      roomId: "r",
      host: { memberId: "host", displayName: "Host" },
      hostPlays: false,
      config: { capacity: 4 },
      now: T0,
    });
    for (let i = 1; i <= 4; i += 1) m = addPlayer(m, { memberId: `p${i}`, displayName: `P${i}` });
    expect(m.players).toHaveLength(4);
    expectCode(() => addPlayer(m, { memberId: "p5", displayName: "P5" }), "MATCH_FULL");
  });

  it("supports a full table of 20", () => {
    const m = build({ players: 20, slips: 1, teams: [
      ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"],
      ["p11", "p12", "p13", "p14", "p15", "p16", "p17", "p18", "p19", "p20"],
    ] });
    expect(m.players).toHaveLength(20);
    expect(m.slips).toHaveLength(20);
  });

  it("changing the slip count discards slips already written; capacity cannot drop below the players", () => {
    const m = build({ start: false });
    expect(Object.keys(m.submissions)).toHaveLength(6);
    const changed = updateConfig(m, "p1", { slipsPerPlayer: 4 });
    expect(changed.submissions).toEqual({});
    expect(changed.config.slipsPerPlayer).toBe(4);
    expect(updateConfig(m, "p1", { turnSeconds: 90 }).submissions).toEqual(m.submissions);
    expectCode(() => updateConfig(m, "p1", { capacity: 5 }), "INVALID_CONFIG");
    expectCode(() => updateConfig(m, "p2", { turnSeconds: 90 }), "NOT_HOST");
  });
});

describe("players and slips (SL-1, SL-2, MC-2)", () => {
  it("adding the same member twice changes nothing; any roster change clears the teams", () => {
    const m = build({ start: false });
    expect(m.teams).toHaveLength(2);
    expect(addPlayer(m, { memberId: "p2", displayName: "Player 2" }).teams).toHaveLength(2);
    const grown = addPlayer(m, { memberId: "p7", displayName: "Late" });
    expect(grown.teams).toEqual([]);
    const shrunk = removePlayer(m, "p1", "p6");
    expect(shrunk.teams).toEqual([]);
    expect(shrunk.submissions["p6"]).toBeUndefined();
  });

  it("the host removes anyone, a player removes only themself", () => {
    const m = build({ start: false });
    expect(removePlayer(m, "p1", "p3").players.map((p) => p.memberId)).not.toContain("p3");
    expect(removePlayer(m, "p3", "p3").players.map((p) => p.memberId)).not.toContain("p3");
    expectCode(() => removePlayer(m, "p2", "p3"), "NOT_HOST");
    expectCode(() => removePlayer(m, "p1", "ghost"), "NOT_A_PLAYER");
  });

  it("requires exactly the configured number of valid slips, from a player", () => {
    const m = build({ start: false });
    expectCode(() => submitSlips(m, "p1", ["a", "b"]), "WRONG_SLIP_COUNT");
    expectCode(() => submitSlips(m, "p1", ["a", "b", "c", "d"]), "WRONG_SLIP_COUNT");
    expectCode(() => submitSlips(m, "p1", ["a", "", "c"]), "INVALID_SLIP");
    expectCode(() => submitSlips(m, "p1", "not a list"), "WRONG_SLIP_COUNT");
    expectCode(() => submitSlips(m, "ghost", ["a", "b", "c"]), "NOT_A_PLAYER");
  });

  it("rejects a player repeating a slip, ignoring case, accents and spaces", () => {
    const m = build({ start: false });
    expectCode(() => submitSlips(m, "p1", ["Café", "cafe ", "other"]), "DUPLICATE_OWN_SLIP");
  });

  it("lets a player rewrite their slips until the match starts", () => {
    const m = build({ start: false });
    const again = submitSlips(m, "p1", ["new 1", "new 2", "new 3"]);
    expect(again.submissions["p1"]).toEqual(["new 1", "new 2", "new 3"]);
  });
});

describe("teams (TM-1 to TM-5)", () => {
  function unassigned(playerCount: number): Match {
    const m = build({ players: playerCount, start: false });
    return { ...m, teams: [] };
  }

  it("random teams keep sizes within one of each other and at least two", () => {
    for (const [players, teamCount] of [
      [4, 2],
      [7, 2],
      [7, 3],
      [10, 5],
      [20, 10],
      [13, 4],
    ] as const) {
      const m = assignTeamsRandom(unassigned(players), "p1", { teamCount }, makeDeps([0.3, 0.7, 0.1, 0.9]));
      const sizes = m.teams.map((t) => t.memberIds.length);
      expect(m.teams).toHaveLength(teamCount);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(2);
      expect(m.teams.flatMap((t) => t.memberIds).sort()).toEqual(m.players.map((p) => p.memberId).sort());
    }
  });

  it("random teams use the injected randomness", () => {
    const a = assignTeamsRandom(unassigned(8), "p1", { teamCount: 2 }, makeDeps([0]));
    const b = assignTeamsRandom(unassigned(8), "p1", { teamCount: 2 }, makeDeps([0.99]));
    expect(a.teams.map((t) => t.memberIds)).not.toEqual(b.teams.map((t) => t.memberIds));
  });

  it("rejects fewer than two teams or more teams than half the players", () => {
    expectCode(() => assignTeamsRandom(unassigned(7), "p1", { teamCount: 1 }), "INVALID_TEAMS");
    expectCode(() => assignTeamsRandom(unassigned(7), "p1", { teamCount: 4 }), "INVALID_TEAMS");
    expectCode(() => assignTeamsRandom(unassigned(7), "p1", { teamCount: 2.5 }), "INVALID_TEAMS");
    expectCode(() => assignTeamsRandom(unassigned(4), "p1", { teamCount: 3 }), "INVALID_TEAMS");
  });

  it("random teams need four players", () => {
    const three = removePlayer(unassigned(4), "p1", "p4");
    expectCode(() => assignTeamsRandom(three, "p1", { teamCount: 2 }), "NOT_ENOUGH_PLAYERS");
  });

  it("manual teams may be uneven: 3, 4 and 5", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `p${i + 1}`);
    const m = assignTeamsManual(unassigned(12), "p1", {
      teams: [
        { name: "  Rojos ", memberIds: ids.slice(0, 3) },
        { memberIds: ids.slice(3, 7) },
        { name: null, memberIds: ids.slice(7) },
      ],
    });
    expect(m.teams.map((t) => t.memberIds.length)).toEqual([3, 4, 5]);
    expect(m.teams.map((t) => t.name)).toEqual(["Rojos", null, null]);
  });

  it("manual teams keep the order the host chose", () => {
    const m = assignTeamsManual(unassigned(4), "p1", {
      teams: [{ memberIds: ["p2", "p1"] }, { memberIds: ["p4", "p3"] }],
    });
    expect(m.teams[0].memberIds).toEqual(["p2", "p1"]);
  });

  it("rejects manual teams that leave someone out, repeat someone, include a stranger or have one player", () => {
    const base = unassigned(6);
    expectCode(() => assignTeamsManual(base, "p1", { teams: [{ memberIds: ["p1", "p2"] }, { memberIds: ["p3", "p4"] }] }), "INVALID_TEAMS");
    expectCode(() => assignTeamsManual(base, "p1", { teams: [{ memberIds: ["p1", "p2", "p3"] }, { memberIds: ["p3", "p4", "p5", "p6"] }] }), "INVALID_TEAMS");
    expectCode(() => assignTeamsManual(base, "p1", { teams: [{ memberIds: ["p1", "p2", "p3"] }, { memberIds: ["p4", "p5", "ghost"] }] }), "INVALID_TEAMS");
    expectCode(() => assignTeamsManual(base, "p1", { teams: [{ memberIds: ["p1"] }, { memberIds: ["p2", "p3", "p4", "p5", "p6"] }] }), "INVALID_TEAMS");
    expectCode(() => assignTeamsManual(base, "p1", { teams: [{ memberIds: ["p1", "p2", "p3", "p4", "p5", "p6"] }] }), "INVALID_TEAMS");
  });

  it("only the host forms teams", () => {
    expectCode(() => assignTeamsRandom(unassigned(6), "p2", { teamCount: 2 }), "NOT_HOST");
    expectCode(() => assignTeamsManual(unassigned(4), "p2", { teams: [{ memberIds: ["p1", "p2"] }, { memberIds: ["p3", "p4"] }] }), "NOT_HOST");
  });
});

describe("starting the match (SL-4, SL-5, TM-5)", () => {
  it("only the host can start, and only from setup", () => {
    const m = build({ start: false });
    expectCode(() => startMatch(m, "p2", T0), "NOT_HOST");
    const started = startMatch(m, "p1", T0, makeDeps());
    expectCode(() => startMatch(started, "p1", T0), "NOT_IN_SETUP");
  });

  it("needs four players, teams, and everyone's slips", () => {
    const three = removePlayer(build({ players: 4, start: false }), "p1", "p4");
    expectCode(() => startMatch(three, "p1", T0), "NOT_ENOUGH_PLAYERS");

    const noTeams = { ...build({ start: false }), teams: [] };
    expectCode(() => startMatch(noTeams, "p1", T0), "TEAMS_NOT_SET");

    const m = build({ start: false });
    const missing = { ...m, submissions: { ...m.submissions } };
    delete missing.submissions["p4"];
    expectCode(() => startMatch(missing, "p1", T0), "SLIPS_MISSING");
  });

  it("merges exactly-equal slips from different players and keeps the first text", () => {
    let m = build({ players: 4, slips: 2, start: false });
    m = submitSlips(m, "p1", ["Cristiano Ronaldo", "Avengers"]);
    m = submitSlips(m, "p2", ["cristiano   ronaldo", "Café"]);
    m = submitSlips(m, "p3", ["CAFE", "CR7"]);
    m = submitSlips(m, "p4", ["Say hello to my little friend", "cr7 "]);
    const started = startMatch(m, "p1", T0, makeDeps());
    const texts = started.slips.map((s) => s.text);
    // The jar's order says nothing (SL-5), so only what is in it is compared.
    expect([...texts].sort()).toEqual(["Cristiano Ronaldo", "Avengers", "Café", "CR7", "Say hello to my little friend"].sort());
    expect(started.slips.map((s) => s.id).sort()).toEqual(["id-1", "id-2", "id-3", "id-4", "id-5"]);
  });

  it("keeps similar slips separate: CR7 and Cristiano Ronaldo are two", () => {
    let m = build({ players: 4, slips: 1, start: false });
    m = submitSlips(m, "p1", ["CR7"]);
    m = submitSlips(m, "p2", ["Cristiano Ronaldo"]);
    expect(startMatch(m, "p1", T0, makeDeps()).slips).toHaveLength(4);
  });

  it("forgets who wrote what once the match starts (SL-5)", () => {
    const started = build();
    expect(started.submissions).toEqual({});
    expect(JSON.stringify(started)).not.toContain("authorMemberId");
    expect(started.slips[0]).toEqual({ id: expect.any(String), text: expect.any(String) });
  });

  it("opens round 1 with the full jar, waiting for a random team's first player", () => {
    const first = build({ rng: [0] });
    expect(first.status).toBe("PLAYING");
    expect(first.round).toBe(1);
    expect(first.turn).toMatchObject({ seq: 1, teamIndex: 0, playerId: "p1", phase: "READY", currentSlipId: null });
    expect(remainingSlipIds(first)).toHaveLength(18);

    const second = build({ rng: [0.99] });
    expect(second.turn).toMatchObject({ teamIndex: 1, playerId: "p4" });
  });
});

describe("a turn (RT-4 to RT-6, RT-8)", () => {
  it("nothing is shown and no timer runs until the active player starts", () => {
    const m = build();
    expect(m.turn!.currentSlipId).toBeNull();
    expect(m.turn!.endsAt).toBeNull();
    expectCode(() => startTurn(m, "p2", 1, T0), "NOT_YOUR_TURN");
    expectCode(() => startTurn(m, "p1", 2, T0), "STALE_TURN");
    expectCode(() => markGuessed(m, "p1", "id-1", T0), "WRONG_PHASE");
  });

  it("starts a server-side timer of the configured length and deals one slip from the jar", () => {
    const deps = makeDeps([0.5]);
    const m = startTurn(build({ turnSeconds: 45 }), "p1", 1, T0 + 5000, deps);
    expect(m.turn).toMatchObject({ phase: "RUNNING", startedAt: T0 + 5000, endsAt: T0 + 5000 + 45_000 });
    expect(m.slips.map((s) => s.id)).toContain(m.turn!.currentSlipId);
  });

  it("a repeated Start does not restart the timer", () => {
    const deps = makeDeps();
    const once = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const twice = startTurn(once, "p1", 1, T0 + 30_000, deps);
    expect(twice.turn!.endsAt).toBe(once.turn!.endsAt);
    expect(twice).toEqual(once);
  });

  it("Guessed scores one point for the team, removes the slip and deals another from the jar", () => {
    const deps = makeDeps([0]);
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const first = m.turn!.currentSlipId!;
    m = guess(m, T0 + 2000, deps);
    expect(scoreboard(m)[0].byRound).toEqual([1, 0, 0]);
    expect(remainingSlipIds(m)).toHaveLength(17);
    expect(remainingSlipIds(m)).not.toContain(first);
    expect(m.turn!.currentSlipId).not.toBe(first);
    expect(remainingSlipIds(m)).toContain(m.turn!.currentSlipId);
  });

  it("only the active player can press Guessed, and only for the slip on screen", () => {
    const deps = makeDeps();
    const m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    expectCode(() => markGuessed(m, "p2", m.turn!.currentSlipId!, T0 + 2000), "NOT_YOUR_TURN");
    expectCode(() => markGuessed(m, "p4", m.turn!.currentSlipId!, T0 + 2000), "NOT_YOUR_TURN");
    expectCode(() => markGuessed(m, "p1", "not-a-slip", T0 + 2000), "STALE_SLIP");
  });

  it("a double tap on Guessed counts once", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const slipId = m.turn!.currentSlipId!;
    m = markGuessed(m, "p1", slipId, T0 + 2000, deps);
    const again = markGuessed(m, "p1", slipId, T0 + 2100, deps);
    expect(again).toEqual(m);
    expect(scoreboard(again)[0].total).toBe(1);
  });

  it("there is no pass: a slip stays in the jar when time runs out and the next slip is never offered early", () => {
    const deps = makeDeps();
    const m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const stuck = m.turn!.currentSlipId!;
    const over = tick(m, m.turn!.endsAt! + 1);
    expect(over.turn).toMatchObject({ phase: "REVIEW", endReason: "TIME" });
    expect(remainingSlipIds(over)).toContain(stuck);
    expect(remainingSlipIds(over)).toHaveLength(18);
    expect(scoreboard(over).map((s) => s.total)).toEqual([0, 0]);
  });

  it("the timer expires exactly at endsAt and never moves", () => {
    const deps = makeDeps();
    const m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const endsAt = m.turn!.endsAt!;
    expect(tick(m, endsAt - 1).turn!.phase).toBe("RUNNING");
    const expired = tick(m, endsAt);
    expect(expired.turn).toMatchObject({ phase: "REVIEW", endReason: "TIME", endsAt });
  });

  it("a Guessed that arrives within 2 seconds after the timer still counts, once", () => {
    const deps = makeDeps();
    const m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const endsAt = m.turn!.endsAt!;
    const slip = m.turn!.currentSlipId!;
    const late = markGuessed(m, "p1", slip, endsAt + 2000, deps);
    expect(scoreboard(late)[0].total).toBe(1);
    expect(late.turn).toMatchObject({ phase: "REVIEW", endReason: "TIME", currentSlipId: null });
    expect(markGuessed(late, "p1", slip, endsAt + 2100, deps)).toEqual(late);
  });

  it("a Guessed after the grace window is refused and scores nothing", () => {
    const deps = makeDeps();
    const m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const endsAt = m.turn!.endsAt!;
    expectCode(() => markGuessed(m, "p1", m.turn!.currentSlipId!, endsAt + 2001, deps), "WRONG_PHASE");
    expect(scoreboard(tick(m, endsAt + 2001))[0].total).toBe(0);
  });
});

describe("fouls (RT-7, VI-3)", () => {
  it("score nothing, send the slip back to the same round's jar, and the turn keeps running with another slip", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const slip = m.turn!.currentSlipId!;
    const endsAt = m.turn!.endsAt;
    m = markFoul(m, "p1", slip, T0 + 2000, deps);
    expect(m.turn).toMatchObject({ phase: "RUNNING", endReason: null, endsAt });
    expect(m.turn!.currentSlipId).not.toBe(slip);
    expect(m.turn!.currentSlipId).not.toBeNull();
    expect(remainingSlipIds(m)).toContain(slip);
    expect(remainingSlipIds(m)).toHaveLength(18);
    expect(scoreboard(m).map((s) => s.total)).toEqual([0, 0]);
    expect(m.marks).toEqual([expect.objectContaining({ slipId: slip, kind: "FOULED", undone: false })]);
  });

  it("a fouled slip is never dealt again in the same turn, however many fouls", () => {
    const deps = makeDeps([0.99, 0.1, 0.5, 0.8, 0.3]);
    let m = startTurn(build({ players: 4, slips: 2 }), "p1", 1, T0 + 1000, deps);
    const fouled: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      fouled.push(m.turn!.currentSlipId!);
      m = markFoul(m, "p1", m.turn!.currentSlipId!, T0 + 2000 + i, deps);
      expect(fouled).not.toContain(m.turn!.currentSlipId);
    }
    expect(new Set(fouled).size).toBe(6);
    expect(m.turn!.phase).toBe("RUNNING");
  });

  it("the cost of a foul: the slip stays in the jar and can come up for the other team", () => {
    const deps = makeDeps();
    let m = startTurn(build({ players: 4, slips: 1 }), "p1", 1, T0 + 1000, deps);
    for (let i = 0; i < 3; i += 1) {
      m = guess(m, T0 + 2000 + i, deps);
    }
    const last = m.turn!.currentSlipId!;
    expect(remainingSlipIds(m)).toEqual([last]);
    m = markFoul(m, "p1", last, T0 + 3000, deps);
    // nothing else can be dealt, so the turn ends; the fouled slip is still in the jar
    expect(m.turn).toMatchObject({ phase: "REVIEW", endReason: "FOUL", currentSlipId: null });
    expect(remainingSlipIds(m)).toEqual([last]);
    expect(scoreboard(m)[0].total).toBe(3);
    m = closeReview(m, "p1", 1, T0 + 3100);
    expect(m.round).toBe(1);
    expect(m.turn).toMatchObject({ teamIndex: 1, playerId: "p3" });
    m = startTurn(m, "p3", 2, T0 + 4000, deps);
    expect(m.turn!.currentSlipId).toBe(last); // the other team gets the word that was just spoiled
  });

  it("running out of everything except slips fouled in this turn ends the turn, and undo can reopen it", () => {
    const deps = makeDeps();
    let m = startTurn(build({ players: 4, slips: 1 }), "p1", 1, T0 + 1000, deps);
    const fouled = m.turn!.currentSlipId!;
    m = markFoul(m, "p1", fouled, T0 + 2000, deps);
    for (let i = 0; i < 3; i += 1) {
      m = guess(m, T0 + 3000 + i, deps);
    }
    expect(m.turn).toMatchObject({ phase: "REVIEW", endReason: "FOUL" });
    expect(remainingSlipIds(m)).toEqual([fouled]);
    expect(scoreboard(m)[0].total).toBe(3);

    const lastGuessed = m.marks[m.marks.length - 1].slipId;
    const resumed = undoLastGuess(m, "p1", T0 + 4000);
    expect(resumed.turn).toMatchObject({ phase: "RUNNING", endReason: null, currentSlipId: lastGuessed });
    expect(scoreboard(resumed)[0].total).toBe(2);
  });

  it("a fouled slip can be guessed later in the same round and the round only ends when every slip is guessed", () => {
    const deps = makeDeps();
    let m = build({ players: 4, slips: 1 });
    m = startTurn(m, "p1", 1, T0 + 1000, deps);
    const fouled = m.turn!.currentSlipId!;
    m = markFoul(m, "p1", fouled, T0 + 2000, deps);
    m = tick(m, m.turn!.endsAt! + 1);
    m = closeReview(m, "p1", 1, m.turn!.endsAt! + 2);
    expect(m.round).toBe(1);
    expect(m.turn!.teamIndex).toBe(1);
    let now = T0 + 100_000;
    while (m.round === 1) {
      const turn = m.turn!;
      m = startTurn(m, turn.playerId, turn.seq, now, deps);
      while (isRunning(m)) {
        now += 100;
        m = guess(m, now, deps);
      }
      m = closeReview(m, turn.playerId, turn.seq, now + 1);
      now += 1000;
    }
    expect(scoreboard(m).reduce((sum, s) => sum + s.byRound[0], 0)).toBe(4);
    expect(m.round).toBe(2);
  });

  it("a foul called twice (retry) does not act twice", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const slip = m.turn!.currentSlipId!;
    m = markFoul(m, "p1", slip, T0 + 2000, deps);
    expect(markFoul(m, "p1", slip, T0 + 2100, deps)).toEqual(m);
    expect(m.marks.filter((k) => k.kind === "FOULED")).toHaveLength(1);
  });

  it("the phone holder and a referee host may call it; a playing host or anyone else may not", () => {
    const deps = makeDeps();
    const referee = startTurn(build({ hostPlays: false }), "p1", 1, T0 + 1000, deps);
    const called = markFoul(referee, "host", referee.turn!.currentSlipId!, T0 + 2000, deps);
    expect(called.marks).toEqual([expect.objectContaining({ kind: "FOULED" })]);
    expect(called.turn!.phase).toBe("RUNNING");
    expectCode(() => markFoul(referee, "p2", referee.turn!.currentSlipId!, T0 + 2000), "NOT_YOUR_TURN");
    expectCode(() => markFoul(referee, "p4", referee.turn!.currentSlipId!, T0 + 2000), "NOT_YOUR_TURN");

    // host p1 plays; team 1 (p4 first) has the turn
    const playing = startTurn(build({ rng: [0.99] }), "p4", 1, T0 + 1000, makeDeps([0.99]));
    expectCode(() => markFoul(playing, "p1", playing.turn!.currentSlipId!, T0 + 2000), "NOT_YOUR_TURN");
  });

  it("cannot be called on a stale slip or after time is up", () => {
    const deps = makeDeps();
    const m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    expectCode(() => markFoul(m, "p1", "not-a-slip", T0 + 2000), "STALE_SLIP");
    expectCode(() => markFoul(m, "p1", m.turn!.currentSlipId!, m.turn!.endsAt! + 1), "WRONG_PHASE");
    expectCode(() => markFoul(build(), "p1", "id-1", T0 + 2000), "WRONG_PHASE");
  });

  it("a foul is the last press, so earlier guesses can no longer be undone", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    m = guess(m, T0 + 2000, deps);
    m = markFoul(m, "p1", m.turn!.currentSlipId!, T0 + 2100, deps);
    expectCode(() => undoLastGuess(m, "p1", T0 + 2200), "NOTHING_TO_UNDO");
  });

  it("a foul right after an undo uses the slip that had already been dealt", () => {
    const deps = makeDeps([0.99, 0.99, 0]);
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    m = guess(m, T0 + 2000, deps);
    const dealt = m.turn!.currentSlipId!;
    m = undoLastGuess(m, "p1", T0 + 2500);
    m = markFoul(m, "p1", m.turn!.currentSlipId!, T0 + 3000, deps);
    expect(m.turn!.currentSlipId).toBe(dealt);
  });
});

describe("undo (RT-10, RT-11)", () => {
  it("returns the last guessed slip to the jar and shows it again", () => {
    const deps = makeDeps([0]);
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const first = m.turn!.currentSlipId!;
    m = guess(m, T0 + 2000, deps);
    m = undoLastGuess(m, "p1", T0 + 2500);
    expect(m.turn!.currentSlipId).toBe(first);
    expect(scoreboard(m)[0].total).toBe(0);
    expect(remainingSlipIds(m)).toContain(first);
  });

  it("cannot be used to skip: guessing again brings back the slip that was already dealt", () => {
    // Draws: start deal and first re-deal take the last slip in the jar; any later draw
    // takes the first one, which is what a broken undo would hand out instead.
    const deps = makeDeps([0.99, 0.99, 0]);
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    m = guess(m, T0 + 2000, deps);
    const dealtAfter = m.turn!.currentSlipId!;
    m = undoLastGuess(m, "p1", T0 + 2500);
    m = guess(m, T0 + 3000, deps);
    expect(m.turn!.currentSlipId).toBe(dealtAfter);
  });

  it("allows one undo per Guessed press, and never a second in a row", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    m = guess(m, T0 + 2000, deps);
    m = guess(m, T0 + 2100, deps);
    m = undoLastGuess(m, "p1", T0 + 2200);
    expectCode(() => undoLastGuess(m, "p1", T0 + 2300), "NOTHING_TO_UNDO");
    m = guess(m, T0 + 2400, deps);
    expect(undoLastGuess(m, "p1", T0 + 2500).marks.filter((k) => k.undone)).toHaveLength(2);
  });

  it("has nothing to undo before any guess, and a foul cannot be undone", () => {
    const deps = makeDeps();
    const fresh = startTurn(build(), "p1", 1, T0 + 1000, deps);
    expectCode(() => undoLastGuess(fresh, "p1", T0 + 1500), "NOTHING_TO_UNDO");
    expectCode(() => undoLastGuess(build(), "p1", T0 + 1500), "NOTHING_TO_UNDO");
    const fouled = markFoul(guess(fresh, T0 + 2000, deps), "p1", guess(fresh, T0 + 2000, deps).turn!.currentSlipId!, T0 + 2100);
    expectCode(() => undoLastGuess(fouled, "p1", T0 + 2200), "NOTHING_TO_UNDO");
  });

  it("is only for the phone holder", () => {
    const deps = makeDeps();
    const m = guess(startTurn(build(), "p1", 1, T0 + 1000, deps), T0 + 2000, deps);
    expectCode(() => undoLastGuess(m, "p2", T0 + 2100), "NOT_YOUR_TURN");
    expectCode(() => undoLastGuess(m, "p4", T0 + 2100), "NOT_YOUR_TURN");
  });

  it("works on the end-of-turn summary: the point is removed and the slip is back in the jar", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    const slip = m.turn!.currentSlipId!;
    m = markGuessed(m, "p1", slip, T0 + 2000, deps);
    m = tick(m, m.turn!.endsAt! + 1);
    expect(m.turn!.phase).toBe("REVIEW");
    m = undoLastGuess(m, "p1", m.turn!.endsAt! + 2);
    expect(scoreboard(m)[0].total).toBe(0);
    expect(remainingSlipIds(m)).toContain(slip);
    expect(m.turn!.phase).toBe("REVIEW");
  });

  it("reopens a turn that ended only because the jar emptied, while time remains", () => {
    const deps = makeDeps();
    let m = startTurn(build({ players: 4, slips: 1 }), "p1", 1, T0 + 1000, deps);
    let now = T0 + 2000;
    while (isRunning(m)) {
      m = guess(m, now, deps);
      now += 100;
    }
    expect(m.turn!.endReason).toBe("JAR_EMPTY");
    const lastGuessed = m.marks[m.marks.length - 1].slipId;
    const resumed = undoLastGuess(m, "p1", now);
    expect(resumed.turn).toMatchObject({ phase: "RUNNING", endReason: null, currentSlipId: lastGuessed });
    expect(remainingSlipIds(resumed)).toEqual([lastGuessed]);
    expect(guess(resumed, now + 100, deps).turn).toMatchObject({ phase: "REVIEW", endReason: "JAR_EMPTY" });
  });

  it("does not reopen a jar-empty turn once its time is over; the round then simply continues", () => {
    const deps = makeDeps();
    let m = startTurn(build({ players: 4, slips: 1 }), "p1", 1, T0 + 1000, deps);
    let now = T0 + 2000;
    while (isRunning(m)) {
      m = guess(m, now, deps);
      now += 100;
    }
    const late = m.turn!.endsAt! + 10;
    m = undoLastGuess(m, "p1", late);
    expect(m.turn!.phase).toBe("REVIEW");
    m = closeReview(m, "p1", 1, late + 1);
    expect(m.round).toBe(1);
    expect(m.turn!.teamIndex).toBe(1);
    expect(remainingSlipIds(m)).toHaveLength(1);
  });
});

describe("closing a turn and rotation (RT-3, RT-9, RT-12)", () => {
  it("Done passes the turn to the next team and never before the summary", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    expectCode(() => closeReview(m, "p1", 1, T0 + 2000), "WRONG_PHASE");
    m = tick(m, m.turn!.endsAt! + 1);
    m = closeReview(m, "p1", 1, m.turn!.endsAt! + 2);
    expect(m.turn).toMatchObject({ seq: 2, teamIndex: 1, playerId: "p4", phase: "READY" });
  });

  it("the host can close the summary for an absent player; other players cannot", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    m = tick(m, m.turn!.endsAt! + 1);
    expectCode(() => closeReview(m, "p2", 1, m.turn!.endsAt! + 2), "NOT_YOUR_TURN");
    expect(closeReview(m, "p1", 1, m.turn!.endsAt! + 2).turn!.seq).toBe(2); // p1 is also the host here
    const referee = startTurn(build({ hostPlays: false }), "p1", 1, T0 + 1000, deps);
    const over = tick(referee, referee.turn!.endsAt! + 1);
    expect(closeReview(over, "host", 1, over.turn!.endsAt! + 2).turn!.seq).toBe(2);
  });

  it("Done is idempotent and a future Done is refused", () => {
    const deps = makeDeps();
    let m = startTurn(build(), "p1", 1, T0 + 1000, deps);
    m = tick(m, m.turn!.endsAt! + 1);
    const closed = closeReview(m, "p1", 1, m.turn!.endsAt! + 2);
    expect(closeReview(closed, "p1", 1, m.turn!.endsAt! + 3)).toEqual(closed);
    expectCode(() => closeReview(closed, "p4", 5, m.turn!.endsAt! + 3), "STALE_TURN");
  });

  it("alternates between uneven teams of 3, 4 and 5 and rotates inside each team", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `p${i + 1}`);
    const deps = makeDeps([0]);
    let m = build({ players: 12, slips: 1, teams: [ids.slice(0, 3), ids.slice(3, 7), ids.slice(7)] });
    const seen: Array<[number, string]> = [];
    let now = T0 + 1000;
    for (let i = 0; i < 12; i += 1) {
      const turn = m.turn!;
      seen.push([turn.teamIndex, turn.playerId]);
      m = startTurn(m, turn.playerId, turn.seq, now, deps);
      m = tick(m, m.turn!.endsAt! + 1);
      m = closeReview(m, turn.playerId, turn.seq, m.turn!.endsAt! + 2);
      now = m.turn!.seq * 100_000 + T0;
    }
    expect(seen).toEqual([
      [0, "p1"], [1, "p4"], [2, "p8"],
      [0, "p2"], [1, "p5"], [2, "p9"],
      [0, "p3"], [1, "p6"], [2, "p10"],
      [0, "p1"], [1, "p7"], [2, "p11"],
    ]);
  });

  it("a round ends only when its jar is empty; rotation continues into the next round with the next team", () => {
    const deps = makeDeps([0]);
    let m = build({ players: 4, slips: 1 }); // 4 slips, teams [p1,p2] [p3,p4]
    let now = T0 + 1000;
    m = startTurn(m, "p1", 1, now, deps);
    while (isRunning(m)) {
      now += 100;
      m = guess(m, now, deps);
    }
    expect(m.turn).toMatchObject({ phase: "REVIEW", endReason: "JAR_EMPTY" });
    expect(m.turn!.endsAt! - now).toBeGreaterThan(0); // ended early, time was left (RT-9)
    expect(m.round).toBe(1);
    m = closeReview(m, "p1", 1, now + 1);
    expect(m.round).toBe(2);
    expect(m.turn).toMatchObject({ seq: 2, round: 2, teamIndex: 1, playerId: "p3", phase: "READY" });
    expect(remainingSlipIds(m)).toHaveLength(4);
    expect(scoreboard(m)[0].byRound).toEqual([4, 0, 0]);

    now += 1000;
    m = startTurn(m, "p3", 2, now, deps);
    while (isRunning(m)) {
      now += 100;
      m = guess(m, now, deps);
    }
    m = closeReview(m, "p3", 2, now + 1);
    expect(m.round).toBe(3);
    expect(m.turn).toMatchObject({ seq: 3, round: 3, teamIndex: 0, playerId: "p2" });
  });
});

describe("skipping an absent player (RT-13)", () => {
  it("moves to the next player of the same team before the turn starts", () => {
    const m = build();
    const skipped = skipPlayer(m, "p1", 1, T0 + 1000);
    expect(skipped.turn).toMatchObject({ seq: 2, teamIndex: 0, playerId: "p2", phase: "READY" });
    expect(skipPlayer(skipped, "p1", 1, T0 + 1100)).toEqual(skipped); // replay
    expectCode(() => skipPlayer(m, "p2", 1, T0 + 1000), "NOT_HOST");
    expectCode(() => skipPlayer(m, "p1", 3, T0 + 1000), "STALE_TURN");
  });

  it("is refused once the turn has started", () => {
    const started = startTurn(build(), "p1", 1, T0 + 1000, makeDeps());
    expectCode(() => skipPlayer(started, "p1", 1, T0 + 1100), "CANNOT_SKIP");
  });

  it("the skipped player does not get the turn back right away", () => {
    let m = skipPlayer(build(), "p1", 1, T0 + 1000);
    m = startTurn(m, "p2", 2, T0 + 2000, makeDeps());
    m = tick(m, m.turn!.endsAt! + 1);
    m = closeReview(m, "p1", 2, m.turn!.endsAt! + 2);
    m = startTurn(m, "p4", 3, T0 + 200_000, makeDeps());
    m = tick(m, m.turn!.endsAt! + 1);
    m = closeReview(m, "p1", 3, m.turn!.endsAt! + 2);
    expect(m.turn!.playerId).toBe("p3");
  });
});

describe("a whole match (SC-1 to SC-3)", () => {
  it("plays three rounds, sums them, and wipes the slips", () => {
    const deps = makeDeps([0.2, 0.6, 0.9, 0.4]);
    const finished = playToEnd(build({ rng: [0.2] }), (team) => (team === 0 ? 3 : 2), deps);
    expect(finished.status).toBe("FINISHED");
    expect(finished.turn).toBeNull();
    expect(finished.slips).toEqual([]);
    expect(finished.finishedAt).not.toBeNull();
    const scores = scoreboard(finished);
    for (let round = 0; round < 3; round += 1) {
      expect(scores[0].byRound[round] + scores[1].byRound[round]).toBe(18);
    }
    expect(scores.map((s) => s.total).reduce((a, b) => a + b, 0)).toBe(54);
    expect(scores[0].total).toBe(scores[0].byRound[0] + scores[0].byRound[1] + scores[0].byRound[2]);
    expect(winningTeamIndexes(finished)).toEqual(scores[0].total > scores[1].total ? [0] : scores[1].total > scores[0].total ? [1] : [0, 1]);
  });

  it("gives the win to the team with the most points", () => {
    const deps = makeDeps([0]);
    // Team 0 always guesses faster, so it collects more.
    const finished = playToEnd(build({ rng: [0] }), (team) => (team === 0 ? 3 : 1), deps);
    const scores = scoreboard(finished);
    expect(scores[0].total).toBeGreaterThan(scores[1].total);
    expect(winningTeamIndexes(finished)).toEqual([0]);
  });

  it("shares the win on a tie", () => {
    // 4 players, 1 slip each: team 0 takes round 1 and 3, team 1 takes round 2... forced by turn order
    const deps = makeDeps([0]);
    let m = build({ players: 4, slips: 1, rng: [0] });
    let now = T0 + 1000;
    const playOut = (): void => {
      const turn = m.turn!;
      m = startTurn(m, turn.playerId, turn.seq, now, deps);
      while (isRunning(m)) {
        now += 100;
        m = guess(m, now, deps);
      }
      m = closeReview(m, turn.playerId, turn.seq, now + 1);
      now += 1000;
    };
    playOut(); // round 1: team 0 takes all 4
    playOut(); // round 2: team 1 takes all 4
    // round 3: team 0 takes 2 then time ends, team 1 takes the remaining 2
    let turn = m.turn!;
    m = startTurn(m, turn.playerId, turn.seq, now, deps);
    for (let i = 0; i < 2; i += 1) {
      now += 100;
      m = guess(m, now, deps);
    }
    m = tick(m, m.turn!.endsAt! + 1);
    now = m.turn!.endsAt! + 2;
    m = closeReview(m, turn.playerId, turn.seq, now);
    turn = m.turn!;
    m = startTurn(m, turn.playerId, turn.seq, now + 1000, deps);
    while (isRunning(m)) {
      now += 100;
      m = guess(m, now + 1000, deps);
    }
    m = closeReview(m, turn.playerId, turn.seq, now + 2000);
    expect(m.status).toBe("FINISHED");
    expect(scoreboard(m).map((s) => s.total)).toEqual([6, 6]);
    expect(winningTeamIndexes(m)).toEqual([0, 1]);
  });

  it("Done after the final turn is idempotent", () => {
    const deps = makeDeps([0]);
    const finished = playToEnd(build({ players: 4, slips: 1 }), () => 3, deps);
    expect(closeReview(finished, "p1", 99, T0)).toEqual(finished);
    expectCode(() => startTurn(finished, "p1", 1, T0), "NOT_PLAYING");
  });

  it("a fouled and undone game still balances: every slip is guessed exactly once per round", () => {
    const deps = makeDeps([0.7, 0.2, 0.5]);
    let m = build({ players: 6, slips: 2 });
    let now = T0 + 1000;
    let guard = 0;
    while (m.status === "PLAYING") {
      guard += 1;
      expect(guard).toBeLessThan(600);
      const turn = m.turn!;
      m = startTurn(m, turn.playerId, turn.seq, now, deps);
      now += 200;
      m = guess(m, now, deps);
      if (m.turn!.phase === "RUNNING" && guard % 3 === 0) {
        m = undoLastGuess(m, turn.playerId, now + 10);
        m = guess(m, now + 20, deps);
      }
      if (m.turn!.phase === "RUNNING" && guard % 2 === 0) {
        m = markFoul(m, turn.playerId, m.turn!.currentSlipId!, now + 30);
      }
      if (m.turn!.phase === "RUNNING") {
        m = tick(m, m.turn!.endsAt! + 1);
      }
      now = Math.max(now + 1000, m.turn!.endsAt! + 2);
      m = closeReview(m, turn.playerId, turn.seq, now);
    }
    const guessed = new Map<string, number>();
    for (const mark of m.marks) {
      if (mark.kind === "GUESSED" && !mark.undone) {
        guessed.set(`${mark.round}:${mark.slipId}`, (guessed.get(`${mark.round}:${mark.slipId}`) ?? 0) + 1);
      }
    }
    expect([...guessed.values()].every((n) => n === 1)).toBe(true);
    expect(guessed.size).toBe(36);
    expect(scoreboard(m).reduce((sum, s) => sum + s.total, 0)).toBe(36);
  });
});

describe("cancelling and handing over the host (RT-14, PR-4)", () => {
  it("only the host cancels; texts are deleted; cancelling twice is harmless", () => {
    const setup = build({ start: false });
    const cancelledSetup = cancelMatch(setup, "p1", T0 + 1);
    expect(cancelledSetup).toMatchObject({ status: "CANCELLED", submissions: {}, slips: [] });

    const playing = startTurn(build(), "p1", 1, T0 + 1000, makeDeps());
    expectCode(() => cancelMatch(playing, "p2", T0 + 2000), "NOT_HOST");
    const cancelled = cancelMatch(playing, "p1", T0 + 2000);
    expect(cancelled).toMatchObject({ status: "CANCELLED", turn: null, slips: [] });
    expect(cancelMatch(cancelled, "p1", T0 + 3000)).toEqual(cancelled);
    expectCode(() => startTurn(cancelled, "p1", 1, T0), "NOT_PLAYING");
  });

  it("a finished match cannot be cancelled", () => {
    const finished = playToEnd(build({ players: 4, slips: 1 }), () => 3, makeDeps([0]));
    expectCode(() => cancelMatch(finished, "p1", T0), "NOT_PLAYING");
  });

  it("the host role can be handed over, and the new host holds the host powers", () => {
    const m = transferMatchHost(build(), "p1", "p2");
    expect(m.hostMemberId).toBe("p2");
    expectCode(() => skipPlayer(m, "p1", 1, T0 + 1000), "NOT_HOST");
    expect(skipPlayer(m, "p2", 1, T0 + 1000).turn!.seq).toBe(2);
    expectCode(() => transferMatchHost(m, "p1", "p3"), "NOT_HOST");
  });
});

describe("purity", () => {
  it("never mutates the match it is given and always produces plain JSON", () => {
    const frozen = playToEnd(build({ rng: [0.3] }), (team) => (team === 0 ? 2 : 3), makeDeps([0.8, 0.1, 0.5]), true);
    expect(frozen.status).toBe("FINISHED");
    expect(JSON.parse(JSON.stringify(frozen))).toEqual(frozen);
  });

  it("the freezing check really does detect a mutation", () => {
    const frozen = deepFreeze({ nested: { count: 1 } });
    expect(() => {
      frozen.nested.count = 2;
    }).toThrow();
  });
});

describe("requests that name nothing, or the wrong kind of thing", () => {
  const notSlipIds = [null, undefined, "", 7, {}] as unknown as string[];
  const notTurnSeqs = [null, undefined, "1", "abc", 1.5, Number.NaN] as unknown as number[];

  it("cannot score a phantom point after the last slip of an expired turn was already counted", () => {
    const deps = makeDeps();
    let m = build();
    const player = m.turn!.playerId;
    m = startTurn(m, player, m.turn!.seq, T0, deps);
    const slip = m.turn!.currentSlipId!;
    const late = m.turn!.endsAt! + 500; // inside the grace window
    m = markGuessed(m, player, slip, late, deps);
    const points = scoreboard(m).reduce((sum, t) => sum + t.total, 0);
    expect(points).toBe(1);
    for (const bad of notSlipIds) {
      expectCode(() => markGuessed(m, player, bad, late + 100, deps), "STALE_SLIP");
      expectCode(() => markFoul(m, player, bad, late + 100, deps), "STALE_SLIP");
    }
  });

  it("never treats a missing or non-numeric turn number as the current turn", () => {
    const deps = makeDeps();
    let m = build();
    for (const bad of notTurnSeqs) {
      expectCode(() => skipPlayer(m, m.hostMemberId, bad, T0), "STALE_TURN");
      expectCode(() => startTurn(m, m.turn!.playerId, bad, T0, deps), "STALE_TURN");
    }
    m = startTurn(m, m.turn!.playerId, m.turn!.seq, T0, deps);
    m = tick(m, m.turn!.endsAt!);
    for (const bad of notTurnSeqs) {
      expectCode(() => closeReview(m, m.turn!.playerId, bad, T0 + 120_000), "STALE_TURN");
    }
  });

  it("refuses a manual team that is not a team", () => {
    const m = build({ start: false });
    for (const bad of [null, 3, "team", {}, { memberIds: "p1,p2" }]) {
      expectCode(
        () => assignTeamsManual(m, m.hostMemberId, { teams: [bad, bad] as never }),
        "INVALID_TEAMS"
      );
    }
  });
});

describe("forgetting what a moved seat had written (PR-6, VI-2)", () => {
  it("erases only that player's slips, keeps them in the match and in their team", () => {
    const m = build({ start: false });
    expect(Object.keys(m.submissions)).toContain("p2");
    const next = forgetSlips(deepFreeze(m), "p2");
    expect(next.submissions.p2).toBeUndefined();
    expect(next.submissions.p3).toEqual(m.submissions.p3);
    expect(next.players).toEqual(m.players);
    expect(next.teams).toEqual(m.teams);
  });

  it("changes nothing for someone who wrote nothing, and only works before the start", () => {
    const m = build({ start: false });
    expect(forgetSlips(m, "nobody")).toEqual(m);
    expectCode(() => forgetSlips(build(), "p2"), "NOT_IN_SETUP");
  });
});

describe("found by the pre-publication review", () => {
  it("does not keep the slips in the order people wrote them (SL-5)", () => {
    const ready = build({ players: 4, slips: 3, start: false });
    const written = ready.players.flatMap((p) => ready.submissions[p.memberId]);
    const live = startMatch(ready, ready.hostMemberId, T0, makeDeps([0]));
    const stored = live.slips.map((s) => s.text);
    expect([...stored].sort()).toEqual([...written].sort());
    expect(stored).not.toEqual(written);
  });
});
